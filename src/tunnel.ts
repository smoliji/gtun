import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { resolveCommand } from './config.js';
import type { PluginRegistry } from './plugins/index.js';
import type {
  Action,
  ActionResult,
  LineAnnotation,
  LogLine,
  Plugin,
  ReadyCheck,
  ResolvedCommand,
  TunnelConfig,
  TunnelContext,
  TunnelStatus,
} from './types.js';

export type { LogLine } from './types.js';

const MAX_LOG_LINES = 500;
/** A tunnel with no readyPattern is considered `up` after staying alive this long. */
const UP_DELAY = 1500;
/** Grace period between SIGTERM and SIGKILL when stopping. */
const KILL_TIMEOUT = 4000;

/** A stored log line, carrying the plugin-assigned level and dim prefix. */
export interface StoredLine extends LogLine {
  level?: LineAnnotation['level'];
  dimPrefix?: number;
}

export class Tunnel {
  readonly name: string;
  port: number;
  status: TunnelStatus = 'off';
  readonly log: StoredLine[] = [];
  /** Facts recorded by the plugin's onLine annotations; shown in the header. */
  readonly facts: Record<string, string> = {};

  /** Set when the process exits/errors while connecting or up. */
  lastError?: string;

  readonly plugin?: Plugin;

  private proc?: ChildProcess;
  private upTimer?: NodeJS.Timeout;
  /** True between an intentional stop() and the process actually exiting. */
  private stopping = false;

  constructor(
    private readonly cfg: TunnelConfig,
    private readonly emitter: EventEmitter,
    registry?: PluginRegistry,
  ) {
    this.name = cfg.name;
    this.port = cfg.port;
    this.plugin = cfg.plugin ? registry?.get(cfg.plugin) : undefined;
  }

  start(): void {
    if (this.status === 'connecting' || this.status === 'up') return;

    let resolved: ResolvedCommand;
    try {
      // The plugin's command()/ready pattern run here; a throw must fail this
      // tunnel, not propagate out of the key handler and take down the TUI.
      resolved = resolveCommand(this.cfg, this.port, this.plugin);
    } catch (err) {
      this.fail((err as Error).message);
      return;
    }
    const { file, args, ready } = resolved;
    this.lastError = undefined;
    this.setStatus('connecting');
    this.append('sys', `$ ${file} ${args.join(' ')}`);

    let proc: ChildProcess;
    try {
      proc = spawn(file, args, {
        // Own process group so we can kill children (gcloud spawns helpers).
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...this.cfg.env },
      });
    } catch (err) {
      this.fail(`spawn failed: ${(err as Error).message}`);
      return;
    }
    this.proc = proc;

    proc.stdout?.on('data', (d: Buffer) => this.onData(d, 'out', ready));
    proc.stderr?.on('data', (d: Buffer) => this.onData(d, 'err', ready));

    proc.on('error', (err) => {
      this.clearUpTimer();
      this.fail(err.message);
    });

    proc.on('exit', (code, signal) => {
      this.clearUpTimer();
      this.proc = undefined;
      if (this.stopping) {
        this.stopping = false;
        this.setStatus('off');
        this.append('sys', 'stopped');
        return;
      }
      if (!signal && code === 0) {
        this.append('sys', 'exited with code 0');
        this.setStatus('done');
        return;
      }
      const reason = signal ? `killed by ${signal}` : `exited with code ${code}`;
      this.fail(reason);
    });

    // Without a ready check there's no line to wait for: treat "still alive" as up.
    if (!ready) this.armUpTimer();
  }

  /** Flip to `up` after UP_DELAY if still connecting; the still-alive heuristic. */
  private armUpTimer(): void {
    if (this.upTimer) return;
    this.upTimer = setTimeout(() => {
      if (this.status === 'connecting') this.setStatus('up');
    }, UP_DELAY);
  }

  stop(): void {
    const proc = this.proc;
    if (!proc || proc.pid == null) {
      this.setStatus('off');
      return;
    }
    this.stopping = true;
    this.clearUpTimer();
    this.killGroup(proc, 'SIGTERM');
    setTimeout(() => {
      if (this.proc === proc) this.killGroup(proc, 'SIGKILL');
    }, KILL_TIMEOUT);
  }

  restart(): void {
    if (this.proc) {
      this.once('off', () => this.start());
      this.stop();
    } else {
      this.start();
    }
  }

  setPort(port: number): void {
    if (port === this.port) return;
    this.port = port;
    this.emitter.emit('change', this);
    if (this.status === 'connecting' || this.status === 'up') {
      this.append('sys', `port changed to ${port}, restarting`);
      this.restart();
    }
  }

  /** Append an informational sys line (startup notices, plugin warnings). */
  note(text: string): void {
    this.append('sys', text);
  }

  /**
   * Run a plugin action. A string result runs via `sh -c` and is echoed into
   * the log; an ActionResult runs `exec` and/or flashes `notify`; void means
   * the plugin already did its work. Failures surface as a sys line + toast.
   */
  runAction(action: Action): void {
    let result: string | ActionResult | void;
    try {
      result = action.run(this.ctx());
    } catch (err) {
      this.actionFailed((err as Error).message);
      return;
    }
    if (typeof result === 'string') {
      this.append('sys', `$ ${result}`);
      this.exec(result);
      return;
    }
    if (result) {
      if (result.exec) this.exec(result.exec);
      if (result.notify) this.emitter.emit('toast', result.notify);
    }
  }

  private exec(command: string): void {
    let child: ChildProcess;
    try {
      child = spawn('sh', ['-c', command], { stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      this.actionFailed((err as Error).message);
      return;
    }
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => this.actionFailed(err.message));
    child.on('exit', (code) => {
      if (code) this.actionFailed(`command exited with ${code}${stderr ? `: ${stderr.trim()}` : ''}`);
    });
  }

  private actionFailed(reason: string): void {
    this.append('sys', `action error: ${reason}`);
    this.emitter.emit('toast', `action error: ${reason}`);
  }

  private once(status: TunnelStatus, fn: () => void): void {
    const handler = (t: Tunnel) => {
      if (t === this && t.status === status) {
        this.emitter.off('change', handler);
        fn();
      }
    };
    this.emitter.on('change', handler);
  }

  private onData(chunk: Buffer, stream: 'out' | 'err', ready?: ReadyCheck): void {
    for (const text of chunk.toString('utf8').split(/\r?\n/)) {
      if (text.length === 0) continue;
      this.ingest(stream, text);
      this.checkReady(text, ready);
    }
  }

  /** Run the line through the plugin's onLine, then store it per the annotation. */
  private ingest(stream: 'out' | 'err', text: string): void {
    const annotation = this.annotate({ text, stream });
    if (annotation?.set) {
      Object.assign(this.facts, annotation.set);
      this.emitter.emit('change', this);
    }
    if (annotation?.hide) return;
    this.append(stream, annotation?.text ?? text, annotation?.level, annotation?.dimPrefix);
  }

  private annotate(line: LogLine): LineAnnotation | undefined {
    if (!this.plugin?.onLine) return undefined;
    try {
      return this.plugin.onLine(line, this.ctx()) ?? undefined;
    } catch {
      return undefined; // a throw keeps the raw line
    }
  }

  private checkReady(text: string, ready?: ReadyCheck): void {
    if (!ready || this.status !== 'connecting') return;
    try {
      if (ready instanceof RegExp ? ready.test(text) : ready(text, this.ctx())) {
        this.clearUpTimer();
        this.setStatus('up');
      }
    } catch {
      // A throwing predicate degrades to the still-alive timer instead of
      // leaving the tunnel stuck in `connecting` forever.
      this.armUpTimer();
    }
  }

  private ctx(): TunnelContext {
    return { name: this.name, port: this.port, config: this.cfg, facts: this.facts };
  }

  private killGroup(proc: ChildProcess, signal: NodeJS.Signals): void {
    if (proc.pid == null) return;
    try {
      process.kill(-proc.pid, signal);
    } catch {
      try {
        proc.kill(signal);
      } catch {
        /* already dead */
      }
    }
  }

  private fail(reason: string): void {
    this.lastError = reason;
    this.append('sys', `error: ${reason}`);
    this.setStatus('error');
  }

  private append(
    stream: LogLine['stream'],
    text: string,
    level?: LineAnnotation['level'],
    dimPrefix?: number,
  ): void {
    const line: StoredLine = { stream, text };
    if (level) line.level = level;
    if (dimPrefix) line.dimPrefix = dimPrefix;
    this.log.push(line);
    if (this.log.length > MAX_LOG_LINES) this.log.splice(0, this.log.length - MAX_LOG_LINES);
    this.emitter.emit('log', this);
  }

  private setStatus(status: TunnelStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emitter.emit('change', this);
  }

  private clearUpTimer(): void {
    if (this.upTimer) {
      clearTimeout(this.upTimer);
      this.upTimer = undefined;
    }
  }
}

export class TunnelManager extends EventEmitter {
  readonly tunnels: Tunnel[];

  constructor(configs: TunnelConfig[], registry?: PluginRegistry) {
    super();
    this.tunnels = configs.map((c) => new Tunnel(c, this, registry));
  }

  startAll(): void {
    for (const t of this.tunnels) t.start();
  }

  /** Stop everything. Used on quit. */
  stopAll(): void {
    for (const t of this.tunnels) t.stop();
  }

  /** True once no tunnel still holds a running process. */
  allStopped(): boolean {
    return this.tunnels.every(
      (t) => t.status === 'off' || t.status === 'error' || t.status === 'done',
    );
  }
}
