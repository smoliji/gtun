import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { resolveCommand } from './config.js';
import { current, portOf, toSeconds, valuesOf, type Param, type Value } from './params.js';
import { builtinPlugin, type PluginRegistry } from './plugins/index.js';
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
  readonly group: string;
  /** Session copies of the configured params; `value` holds an edit. */
  readonly params: Param[];
  status: TunnelStatus = 'off';
  pid?: number;
  startedAt?: number;
  /** When the tunnel last went up; a countdown runs from here. */
  upAt?: number;
  exitedAt?: number;
  exitCode?: number;
  /** Why the last start was refused, e.g. a held port. Cleared by the next start. */
  refused?: string;
  /** True between an intentional stop() and the process actually exiting. */
  stopping = false;
  /** Set on quit: no start, including a queued restart or force, spawns anything. */
  closed = false;
  readonly log: StoredLine[] = [];
  /** Facts recorded by the plugin's onLine annotations; shown in the header. */
  readonly facts: Record<string, string> = {};

  /** Set when the process exits/errors while connecting or up. */
  lastError?: string;

  readonly plugin?: Plugin;

  private proc?: ChildProcess;
  private upTimer?: NodeJS.Timeout;

  constructor(
    private readonly cfg: TunnelConfig,
    private readonly emitter: EventEmitter,
    registry?: PluginRegistry,
  ) {
    this.name = cfg.name;
    this.group = cfg.group;
    this.params = cfg.params.map((p) => ({ ...p }));
    this.plugin = cfg.plugin ? (registry?.get(cfg.plugin) ?? builtinPlugin(cfg.plugin)) : undefined;
  }

  /** Plugin name, shown next to the tunnel name. */
  get kind(): string | undefined {
    return this.cfg.plugin;
  }

  get actions(): Action[] {
    return this.plugin?.actions ?? [];
  }

  /** Local port the tunnel listens on, when it has a port param. */
  get port(): number | undefined {
    return portOf(this.params);
  }

  get running(): boolean {
    return this.status === 'connecting' || this.status === 'up';
  }

  /** The command the next start runs. */
  get willRun(): string {
    return this.preview(valuesOf(this.params));
  }

  /** Seconds left of a countdown duration param while up. */
  get left(): number | undefined {
    const p = this.params.find((x) => x.type === 'duration' && x.countdown);
    if (!p || this.status !== 'up' || this.upAt === undefined) return undefined;
    return Math.max(0, (toSeconds(current(p)) ?? 0) - Math.floor((Date.now() - this.upAt) / 1000));
  }

  /** The command these values would run; empty when the plugin throws. */
  preview(values: Record<string, Value>): string {
    try {
      return resolveCommand(this.cfg, this.plugin, values).command;
    } catch {
      return '';
    }
  }

  /**
   * Store session values. A running tunnel restarts only when its command changed.
   * Returns whether anything changed.
   */
  apply(values: Record<string, Value>): boolean {
    const before = this.willRun;
    const diff: string[] = [];
    for (const p of this.params) {
      const next = values[p.name];
      if (next === undefined || next === current(p)) continue;
      diff.push(`${p.name} ${String(current(p))}→${String(next)}`);
      p.value = next === p.base ? undefined : next;
    }
    if (!diff.length) return false;
    const restarts = this.running && !this.stopping && this.willRun !== before;
    this.append('sys', `params changed: ${diff.join(', ')}${restarts ? '; restarting' : this.running ? ' (no restart needed)' : ''}`);
    this.emitter.emit('change', this);
    if (restarts) this.restart();
    return true;
  }

  /** Mark a start as refused without spawning anything. */
  refuse(reason: string): void {
    this.refused = reason;
    this.exitedAt = Date.now();
    this.append('sys', `refused: ${reason}`, 'error');
    this.lastError = reason;
    if (this.status === 'error') this.emitter.emit('change', this);
    else this.setStatus('error');
  }

  /** Run fn once the process is gone (right away when nothing runs). */
  whenStopped(fn: () => void): void {
    if (!this.proc) return fn();
    this.once('off', fn);
  }

  start(): void {
    if (this.closed || this.status === 'connecting' || this.status === 'up') return;

    let resolved: ResolvedCommand;
    try {
      // The plugin's command()/ready pattern run here; a throw must fail this
      // tunnel, not propagate out of the key handler and take down the TUI.
      resolved = resolveCommand(this.cfg, this.plugin, valuesOf(this.params));
    } catch (err) {
      this.fail((err as Error).message);
      return;
    }
    const { command, file, args, ready } = resolved;
    this.lastError = undefined;
    this.refused = undefined;
    this.startedAt = Date.now();
    this.upAt = undefined;
    this.exitedAt = undefined;
    this.exitCode = undefined;
    this.setStatus('connecting');
    this.append('sys', `$ ${command}`);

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
    this.pid = proc.pid;

    proc.stdout?.on('data', (d: Buffer) => this.onData(d, 'out', ready));
    proc.stderr?.on('data', (d: Buffer) => this.onData(d, 'err', ready));

    proc.on('error', (err) => {
      this.clearUpTimer();
      this.fail(err.message);
    });

    proc.on('exit', (code, signal) => {
      this.clearUpTimer();
      this.proc = undefined;
      this.exitedAt = Date.now();
      this.exitCode = code ?? undefined;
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
    if (this.stopping) return;
    this.stopping = true;
    this.emitter.emit('change', this);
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
    const params = valuesOf(this.params);
    return { name: this.name, port: this.port, params, config: { ...this.cfg, ...params }, facts: this.facts };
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
    if (status === 'up') this.upAt = Date.now();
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

  get(name: string): Tunnel {
    const t = this.tunnels.find((x) => x.name === name);
    if (!t) throw new Error(`no tunnel named ${name}`);
    return t;
  }

  /**
   * Another tunnel that runs on the port `t` would use with these values. Only
   * one process can listen on a local port, so starting `t` would fail anyway.
   */
  holderOf(t: Tunnel, values: Record<string, Value> = {}): Tunnel | undefined {
    const port = portOf(t.params, values);
    if (port === undefined) return undefined;
    return this.tunnels.find((o) => o !== t && o.running && o.port === port);
  }

  /** Starts the tunnel unless its port is held. Returns the holder when refused. */
  start(name: string): Tunnel | undefined {
    const t = this.get(name);
    if (t.running) return undefined;
    const holder = this.holderOf(t);
    if (holder) {
      t.refuse(`port ${t.port} is already used by ${holder.name}`);
      return holder;
    }
    t.start();
    return undefined;
  }

  /** Stops whoever holds the port, then starts this tunnel once the holder has exited. */
  force(name: string): Tunnel | undefined {
    const t = this.get(name);
    const holder = this.holderOf(t);
    if (!holder) {
      this.start(name);
      return undefined;
    }
    t.note(`force: stopping ${holder.name} to free port ${t.port}`);
    holder.whenStopped(() => this.start(name));
    holder.stop();
    return holder;
  }

  stop(name: string): void {
    this.get(name).stop();
  }

  /** Restarts a running tunnel; starts a stopped one. Returns the holder when its port is taken. */
  restart(name: string): Tunnel | undefined {
    const t = this.get(name);
    if (!t.running) return this.start(name);
    t.restart();
    return undefined;
  }

  /**
   * Applies session values. A tunnel that would move onto a port another tunnel
   * runs on is left as it is and the holder is returned.
   */
  apply(name: string, values: Record<string, Value>): { holder?: Tunnel; changed: boolean } {
    const t = this.get(name);
    const holder = t.port !== portOf(t.params, values) ? this.holderOf(t, values) : undefined;
    if (holder && t.running) {
      t.note(`not applied: port ${portOf(t.params, values)} is used by ${holder.name}`);
      return { holder, changed: false };
    }
    return { holder, changed: t.apply(values) };
  }

  /** Starts every stopped tunnel whose port is free. */
  startAll(): { started: string[]; skipped: string[] } {
    const started: string[] = [];
    const skipped: string[] = [];
    for (const t of this.tunnels) {
      if (t.running || t.status === 'done') continue;
      const holder = this.holderOf(t);
      if (holder) {
        skipped.push(t.name);
        t.note(`skipped: port ${t.port} is used by ${holder.name}`);
        continue;
      }
      t.start();
      started.push(t.name);
    }
    return { started, skipped };
  }

  stopAll(): void {
    for (const t of this.tunnels) t.stop();
  }

  /** Stop everything for good: a restart or force still waiting on an exit starts nothing. */
  shutdown(): void {
    for (const t of this.tunnels) t.closed = true;
    this.stopAll();
  }

  /** True once no tunnel still holds a running process. */
  allStopped(): boolean {
    return this.tunnels.every((t) => !t.running);
  }
}
