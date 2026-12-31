import { useEffect, useReducer, useRef, useState } from 'react';
import { spawn } from 'node:child_process';
import { Text, useApp, useInput, useStdin, useWindowSize } from 'ink';
import { current, ParamError, parseValue, portOf, primaryParam, toSeconds, valuesOf, type Value } from '../params.js';
import type { PluginLoadError } from '../plugins/index.js';
import type { Tunnel, TunnelManager } from '../tunnel.js';
import { parseMouseEvents, type MouseEvent } from './mouse.js';
import { Screen, hit, inspectorLogRows, paramAt, visibleLog } from './Screen.js';
import type { Theme } from './theme.js';
import type { Edit, Palette, Toast, View } from './view.js';

const PALETTES: Record<'dark' | 'light', Palette> = {
  dark: { muted: '#9198a1', border: '#4d555e', timestamp: '#6e6e6e' },
  light: { muted: '#59636e', border: '#b7bfc7', timestamp: '#8c959f' },
};
const FALLBACK: Palette = { muted: '#8a8a8a', border: '#8a8a8a', timestamp: '#8a8a8a' };


// Keys owned by list navigation/control and the log workspace; a plugin action
// bound to one of these is dropped so it can't shadow core behavior.
const RESERVED_KEYS = new Set([
  's', 'S', 'r', 'e', 'a', 'x', 'c', 'q', 'j', 'k', 'l', 'h', '?', // list
  'f', 'n', 'N', 'g', 'G', '/', // log
]);

interface Props {
  manager: TunnelManager;
  /** Shown in the header, shortened with ~. */
  configPath?: string;
  /** Absolute config path, opened by `c`. */
  configFile?: string;
  /** How `c` opens a file; tests swap it out. */
  open?: (path: string, onError: (message: string) => void) => void;
  version?: string;
  /** Terminal background theme; picks the gray shades. */
  theme?: Theme | null;
  pluginErrors?: PluginLoadError[];
}

export function App({ manager: engine, configPath = '', configFile, open = openFile, version = '', theme = null, pluginErrors = [] }: Props) {
  const palette = theme ? PALETTES[theme] : FALLBACK;
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const tunnels = engine.tunnels;
  const [selected, setSelected] = useState(tunnels[0]!.name);
  const [focus, setFocus] = useState<View['focus']>('list');
  const [log, setLog] = useState<View['log']>({ top: 0, follow: true, query: '', search: 'off' });
  const [edit, setEdit] = useState<Omit<Edit, 'preview' | 'changed' | 'restarts' | 'heldBy'>>();
  const [toast, setToast] = useState<Toast | undefined>(() =>
    pluginErrors.length
      ? { text: pluginErrors.map((e) => `plugin ${e.source} not loaded: ${e.message}`).join(' · '), tone: 'error' }
      : undefined,
  );
  const [help, setHelp] = useState(false);

  const [quitting, setQuitting] = useState(false);

  useEffect(() => {
    const onToast = (text: string) => setToast({ text, tone: text.startsWith('action error') ? 'error' : 'ok' });
    engine.on('change', redraw);
    engine.on('log', redraw);
    engine.on('toast', onToast);
    // Uptime and countdowns move on their own.
    const tick = setInterval(() => {
      if (engine.tunnels.some((x) => x.running)) redraw();
    }, 1000);
    return () => {
      engine.off('change', redraw);
      engine.off('log', redraw);
      engine.off('toast', onToast);
      clearInterval(tick);
    };
  }, [engine]);

  // Warn once about plugin action keys that collide with reserved keys.
  useEffect(() => {
    for (const x of engine.tunnels) {
      for (const action of x.actions) {
        if (RESERVED_KEYS.has(action.key)) x.note(`action key "${action.key}" (${action.label}) ignored: reserved`);
      }
    }
  }, [engine]);

  // Shutdown: stop everything, then exit once every process is gone.
  useEffect(() => {
    if (!quitting) return;
    const tryExit = () => {
      if (engine.allStopped()) exit();
    };
    engine.on('change', tryExit);
    const timer = setTimeout(exit, 6000);
    tryExit();
    return () => {
      engine.off('change', tryExit);
      clearTimeout(timer);
    };
  }, [quitting]);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    setLog({ top: 0, follow: true, query: '', search: 'off' });
    setEdit(undefined);
    setFocus((f) => (f === 'params' ? 'list' : f));
  }, [selected]);

  const t = engine.get(selected);
  const active = (x: Tunnel) => x.running && !x.stopping;
  const order = tunnels.map((x) => x.name);
  const move = (d: number) => setSelected(order[(order.indexOf(selected) + d + order.length) % order.length]!);
  const panelRows = rows - 6;
  const pageRows = Math.max(1, inspectorLogRows(t, panelRows));

  const refused = (holder: Tunnel, port?: number): Toast => ({
    text: `:${port} is used by ${holder.name}`,
    keys: [['S', `force: stop ${holder.name}, start ${t.name}`]],
    tone: 'error',
  });

  const startStop = () => {
    if (active(t)) return engine.stop(t.name);
    const holder = engine.start(t.name);
    if (holder) setToast(refused(holder, t.port));
  };

  // --- parameters ------------------------------------------------------
  // The parameter rows are a focus stop of their own. Arrows move between them;
  // enter opens a field, enter again applies it and returns to moving.
  const fresh = () => valuesOf(t.params);
  const browse = (name: string) => {
    const p = t.params.find((x) => x.name === name)!;
    setEdit({ field: p.name, buffer: current(p), selected: true, values: fresh(), editing: false });
  };
  const enterParams = (name?: string) => {
    if (!t.params.length) return setFocus('log');
    browse((t.params.find((x) => x.name === name) ?? primaryParam(t.params) ?? t.params[0]!).name);
    setFocus('params');
  };
  const field = edit ? t.params.find((p) => p.name === edit.field) : undefined;
  const pending = (buffer: Value) => ({ ...edit!.values, [edit!.field]: buffer });
  const leaveParams = (to: View['focus']) => {
    setEdit(undefined);
    setFocus(to);
  };
  const setBuffer = (buffer: Value, error?: string) => setEdit({ ...edit!, buffer, selected: false, error });

  const commit = (): Record<string, Value> | undefined => {
    if (!edit || !field) return undefined;
    try {
      return { ...edit.values, [field.name]: parseValue(field, edit.buffer) };
    } catch (err) {
      if (!(err instanceof ParamError)) throw err;
      setBuffer(edit.buffer, err.message);
      return undefined;
    }
  };
  const switchField = (d: number) => {
    const i = t.params.findIndex((p) => p.name === edit!.field);
    const next = t.params[i + d];
    if (next) browse(next.name);
  };

  /** Keys while moving between fields. Returns false for keys the list handlers should see (q, ?). */
  const browseKey = (input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]): boolean => {
    if (key.escape || key.leftArrow || input === 'h') leaveParams('list');
    else if (key.tab) leaveParams('log');
    else if (key.upArrow || input === 'k') switchField(-1);
    else if (key.downArrow || input === 'j') switchField(1);
    else if (key.return || key.rightArrow || input === 'e') setEdit({ ...edit!, editing: true, selected: true });
    else return false;
    return true;
  };

  const editKey = (input: string, key: Parameters<Parameters<typeof useInput>[0]>[1]) => {
    const p = field!;
    if (key.escape) return browse(p.name);
    if (key.ctrl && input === 'r') return setBuffer(p.base);
    if (key.return) {
      const values = commit();
      if (!values) return;
      const { holder, changed } = engine.apply(t.name, values);
      const port = portOf(t.params, values);
      if (holder && !changed && active(t)) {
        setToast({ ...refused(holder, port), text: `not applied: :${port} is used by ${holder.name}` });
        return;
      }
      if (holder) setToast({ text: `saved, but :${port} is used by ${holder.name}: starting will need S`, tone: 'warn' });
      return browse(p.name);
    }
    const buf = edit!.selected ? '' : String(edit!.buffer);
    switch (p.type) {
      case 'port':
      case 'number': {
        const n = Number(edit!.buffer);
        if (key.leftArrow) return setBuffer(n - 1);
        if (key.rightArrow) return setBuffer(n + 1);
        if (key.backspace || key.delete) return setBuffer(buf.slice(0, -1));
        if (/^\d+$/.test(input)) return setBuffer(`${buf}${input}`.slice(0, p.type === 'port' ? 5 : 12));
        return;
      }
      case 'boolean':
        if (input === ' ' || key.leftArrow || key.rightArrow) setBuffer(!edit!.buffer);
        return;
      case 'choice': {
        const opts = p.options!;
        const i = opts.indexOf(String(edit!.buffer));
        if (key.leftArrow) return setBuffer(opts[(i - 1 + opts.length) % opts.length]!);
        if (key.rightArrow) return setBuffer(opts[(i + 1) % opts.length]!);
        if (/^[1-9]$/.test(input) && opts[Number(input) - 1]) return setBuffer(opts[Number(input) - 1]!);
        return;
      }
      case 'duration': {
        const presets = p.presets ?? [];
        const secs = toSeconds(edit!.buffer);
        const at = presets.findIndex((x) => toSeconds(x) === secs);
        if (presets.length && (key.leftArrow || key.rightArrow)) {
          const next = at < 0 ? 0 : (at + (key.leftArrow ? -1 : 1) + presets.length) % presets.length;
          return setBuffer(presets[next]!);
        }
        if (key.backspace || key.delete) return setBuffer(buf.slice(0, -1));
        if (/^[0-9hms]+$/.test(input)) return setBuffer(`${buf}${input}`);
        return;
      }
      default:
        if (key.backspace || key.delete) return setBuffer(buf.slice(0, -1));
        if (input && !key.ctrl && !key.meta && !key.leftArrow && !key.rightArrow) return setBuffer(`${buf}${input}`);
    }
  };

  // --- log view ----------------------------------------------------------
  const lines = visibleLog(t, { focus, selected, log } as View).length;
  const maxTop = Math.max(0, lines - pageRows);
  const scroll = (d: number) => {
    const from = log.follow ? maxTop : Math.min(log.top, maxTop);
    const top = Math.min(Math.max(0, from + d), maxTop);
    setLog({ ...log, top, follow: top >= maxTop });
  };

  // Mouse: click selects a tunnel or focuses the log, double-click starts or stops, wheel scrolls.
  const { stdin } = useStdin();
  const lastClick = useRef<{ name: string; at: number }>(undefined);
  const mouse = useRef<(ev: MouseEvent) => void>(() => {});
  mouse.current = (ev) => {
    if (ev.type !== 'press' || help || log.search === 'input') return;
    // An open field keeps the mouse out until enter or esc closes it.
    if (edit?.editing && ev.button !== 0) return;
    const target = hit(tunnels, selected, columns, rows, ev.x, ev.y);
    if (ev.button === 64 || ev.button === 65) {
      const d = ev.button === 64 ? -1 : 1;
      if (target.panel === 'list') return move(d);
      if (target.panel === 'detail' && !edit) return scroll(d * 3);
      return;
    }
    if (ev.button !== 0) return;
    if (target.panel === 'detail') {
      const name = paramAt(tunnels, view, columns, ev.y);
      if (!name) return edit ? leaveParams('log') : setFocus('log');
      // A click on the active row opens it; on another row it moves there.
      if (edit && edit.field === name && !edit.editing) return setEdit({ ...edit, editing: true, selected: true });
      if (edit?.editing) return;
      return enterParams(name);
    }
    if (target.panel !== 'list') return;
    if (edit) leaveParams('list');
    else setFocus('list');
    if (!target.tunnel) return;
    const now = Date.now();
    const last = lastClick.current;
    const double = last !== undefined && last.name === target.tunnel && now - last.at < 500;
    lastClick.current = { name: target.tunnel, at: now };
    setSelected(target.tunnel);
    if (!double) return;
    lastClick.current = undefined;
    const clicked = engine.get(target.tunnel);
    if (active(clicked)) return engine.stop(clicked.name);
    const holder = engine.start(clicked.name);
    if (holder) setToast({ text: `:${clicked.port} is used by ${holder.name}`, keys: [['S', `force: stop ${holder.name}, start ${clicked.name}`]], tone: 'error' });
  };
  useEffect(() => {
    if (!stdin) return;
    const onData = (data: Buffer | string) => {
      for (const ev of parseMouseEvents(String(data))) mouse.current(ev);
    };
    stdin.on('data', onData);
    return () => {
      stdin.off('data', onData);
    };
  }, [stdin]);

  useInput((input, key) => {
    // A toast answers the last key; the next one dismisses it.
    if (toast) setToast(undefined);
    if (edit?.editing) return editKey(input, key);
    if (edit && browseKey(input, key)) return;
    if (log.search === 'input') {
      if (key.escape) return setLog({ ...log, query: '', search: 'off' });
      if (key.return) return setLog({ ...log, search: log.query ? 'locked' : 'off' });
      if (key.backspace || key.delete) return setLog({ ...log, query: log.query.slice(0, -1) });
      if (input && !key.ctrl && !key.meta) return setLog({ ...log, query: log.query + input, follow: true });
      return;
    }
    if (help) {
      if (key.escape || input === '?' || input === 'q') setHelp(false);
      return;
    }
    if (input === 'q' || (key.ctrl && input === 'c')) {
      engine.shutdown();
      return setQuitting(true);
    }
    if (input === '?') return setHelp(true);
    if (key.tab) return focus === 'list' ? enterParams() : setFocus('list');
    if (focus === 'log') {
      if (key.escape) return log.search !== 'off' ? setLog({ ...log, query: '', search: 'off' }) : setFocus('list');
      if (input === 'h' || key.leftArrow) return setFocus('list');
      if (input === '/' && t.log.length) return setLog({ ...log, query: '', search: 'input' });
      if (input === 'f') return setLog({ ...log, follow: !log.follow, top: maxTop });
      if (input === 'g') return setLog({ ...log, follow: false, top: 0 });
      if (input === 'G') return setLog({ ...log, follow: true, top: maxTop });
      if (key.pageDown || (key.ctrl && input === 'd')) return scroll(pageRows);
      if (key.pageUp || (key.ctrl && input === 'u')) return scroll(-pageRows);
      if (key.downArrow || input === 'j') return scroll(1);
      if (key.upArrow || input === 'k') return scroll(-1);
      return;
    }
    if (key.upArrow || input === 'k') return move(-1);
    if (key.downArrow || input === 'j') return move(1);
    if (key.return || input === 's') return startStop();
    if (input === 'S') {
      const holder = engine.force(t.name);
      if (holder) setToast({ text: `stopping ${holder.name}, ${t.name} starts when it has exited`, tone: 'warn' });
      return;
    }
    if (input === 'r') {
      const holder = engine.restart(t.name);
      if (holder) setToast(refused(holder, t.port));
      return;
    }
    if (input === 'e') return enterParams();
    if (input === 'a') {
      const { started, skipped } = engine.startAll();
      const names = skipped.length <= 2 ? skipped.join(', ') : String(skipped.length);
      return setToast({ text: `started ${started.length}${skipped.length ? `, skipped ${names} (port used)` : ''}`, tone: skipped.length ? 'warn' : 'ok' });
    }
    if (input === 'x') return engine.stopAll();
    if (input === 'c' && configFile) {
      open(configFile, (err) => setToast({ text: `could not open the config: ${err}`, tone: 'error' }));
      return setToast({ text: `opening ${configPath || configFile}; changes apply after a restart of gtun`, tone: 'ok' });
    }
    if (input === 'l' || key.rightArrow) return enterParams();
    const action = t.actions.find((a) => a.key === input && !RESERVED_KEYS.has(a.key));
    if (action) t.runAction(action);
  });

  let view: View = { focus, selected, log, toast, help };
  if (edit && field) {
    const values = pending(edit.buffer);
    const preview = t.preview(values);
    const changed = changedPart(t.willRun, preview);
    const holder = field.type === 'port' ? engine.holderOf(t, values) : undefined;
    view = {
      ...view,
      edit: { field: edit.field, buffer: edit.buffer, values, editing: edit.editing, selected: edit.selected, error: edit.error, heldBy: holder?.name, preview, changed, restarts: active(t) && preview !== t.willRun },
    };
    if (edit.error) view.toast = { text: `${field.label}: ${edit.error}`, tone: 'error' };
  }
  if (columns < 40 || rows < 8) {
    return <Text>{`terminal too small: ${columns}x${rows}, needs 40x8`}</Text>;
  }
  if (quitting) return <Text>stopping tunnels…</Text>;
  return <Screen tunnels={tunnels} view={view} columns={columns} rows={rows} version={version} configPath={configPath} palette={palette} />;
}

/** Opens a file in the desktop's default app for it, without blocking the TUI. */
function openFile(path: string, onError: (message: string) => void): void {
  const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open';
  const child = spawn(opener, [path], { stdio: 'ignore', detached: true });
  child.on('error', (err) => onError(err.message));
  child.on('exit', (code) => code && onError(`${opener} exited with ${code}`));
  child.unref();
}

/** The token of `after` that differs from `before`, for highlighting the preview. */
function changedPart(before: string, after: string): string {
  if (before === after) return '';
  const a = before.split(' ');
  const b = after.split(' ');
  const i = b.findIndex((w, n) => w !== a[n]);
  return i < 0 ? '' : b[i]!;
}

