import React from 'react';
import { Box, Text } from 'ink';
import { current, display, duration, primaryText, toSeconds, type Param } from '../params.js';
import { DEFAULT_GROUP } from '../config.js';
import type { StoredLine as Line } from '../tunnel.js';
import type { TunnelStatus as Status } from '../types.js';
import type { Palette, TunnelView, View } from './view.js';

const GLYPH: Record<Status, string> = { off: '○', connecting: '◐', up: '●', error: '✗', done: '✓' };
const WORD: Record<Status, string> = { up: 'up', connecting: 'connecting', error: 'failed', done: 'done', off: 'off' };
/** Below this width the two panels would both be crushed; show one at a time. */
const SINGLE_PANE = 80;
/** Rows the command preview may take in the edit form before it is cut with an ellipsis. */
const PREVIEW_ROWS = 3;
const DETAIL_MIN = 38;
/** Under this many log rows the log is hidden instead of shown as a sliver. */
const MIN_LOG = 3;

interface Props {
  tunnels: TunnelView[];
  view: View;
  columns: number;
  rows: number;
  version: string;
  configPath: string;
  palette: Palette;
}

type Ctx = { pal: Palette; color: (s: Status) => string };
const PalCtx = React.createContext<Ctx>(null!);
const usePal = () => React.useContext(PalCtx);

/** Frame height for a terminal of `rows`: header + panels + footer = rows - 2, as today. */
export const frameRows = (rows: number) => rows - 2;

const isEdited = (p: Param) => p.value !== undefined && p.value !== p.base;

/** Width of the list panel; the detail panel keeps at least DETAIL_MIN columns. */
function listWidth(tunnels: TunnelView[], columns: number): number {
  const natural = naturalListWidth(tunnels);
  return columns < SINGLE_PANE ? natural : Math.min(natural, Math.max(Math.floor(columns / 2), columns - DETAIL_MIN));
}

/** First shown list row, keeping the selection in view. */
function listTop(all: Row[], selected: string, room: number): number {
  const at = all.findIndex((r) => r.kind === 'tunnel' && r.t.name === selected);
  return Math.min(Math.max(0, at - room + 1), Math.max(0, all.length - room));
}

/**
 * What a click at screen cell (x, y), 1-based, lands on. The frame starts on row 1:
 * header, then the panels' top border, so the first list row is screen row 3.
 */
export function hit(tunnels: TunnelView[], selected: string, columns: number, rows: number, x: number, y: number): { tunnel?: string; panel: 'list' | 'detail' | 'none' } {
  const listW = listWidth(tunnels, columns);
  const room = frameRows(rows) - 4;
  if (y < 2 || y > frameRows(rows) - 1) return { panel: 'none' };
  if (x > listW) return { panel: columns < SINGLE_PANE ? 'none' : 'detail' };
  const all = listRows(tunnels);
  const row = all[listTop(all, selected, room) + (y - 3)];
  return { panel: 'list', tunnel: y >= 3 && y - 3 < room && row?.kind === 'tunnel' ? row.t.name : undefined };
}

/** The parameter on screen row y (1-based), for clicks in the detail panel. */
export function paramAt(tunnels: TunnelView[], view: View, columns: number, y: number): string | undefined {
  const t = tunnels.find((x) => x.name === view.selected)!;
  const width = columns - listWidth(tunnels, columns) - 4;
  const off = t.status === 'off' && t.log.length === 0 && !view.edit;
  // Status line on row 3; the off card puts a blank line before the parameters.
  const first = off ? 5 : 4;
  const keys = paramRows(t, width, { muted: '', border: '', timestamp: '' }, view.edit).map((n) => String((n as React.ReactElement).key));
  const key = keys[y - first];
  return key?.replace(/-c$/, '');
}

export function Screen({ tunnels, view, columns, rows, version, configPath, palette }: Props) {
  const panelH = frameRows(rows) - 2;
  const sel = tunnels.find((t) => t.name === view.selected)!;
  const single = columns < SINGLE_PANE;
  // The detail panel keeps at least DETAIL_MIN columns; the list gets the rest up to its natural width.
  const listW = listWidth(tunnels, columns);
  const ctx: Ctx = {
    pal: palette,
    color: (s) => ({ off: palette.muted, connecting: 'yellow', up: 'green', error: 'red', done: 'green' })[s],
  };
  return (
    <PalCtx.Provider value={ctx}>
      <Box flexDirection="column" width={columns}>
        <Header tunnels={tunnels} version={version} configPath={configPath} width={columns} />
        {single ? (
          <ListSection tunnels={tunnels} view={view} width={listW} height={panelH} />
        ) : (
          <Box>
            <ListSection tunnels={tunnels} view={view} width={listW} height={panelH} />
            <DetailSection tunnel={sel} view={view} width={columns - listW} height={panelH} />
          </Box>
        )}
        <Footer current={sel} view={view} width={columns} single={single} />
      </Box>
    </PalCtx.Provider>
  );
}

// --- chrome ---------------------------------------------------------------

function Header({ tunnels, version, configPath, width }: { tunnels: TunnelView[]; version: string; configPath: string; width: number }) {
  const { pal, color } = usePal();
  const order: Status[] = ['up', 'connecting', 'error', 'done', 'off'];
  const counts = order.map((s) => [s, tunnels.filter((t) => t.status === s).length] as const).filter(([, n]) => n > 0);
  const text = (c: typeof counts) => c.map(([s, n]) => `${GLYPH[s]} ${n} ${WORD[s]}`).join('  ');
  // Narrow terminals drop the config path, then the version, then the off count.
  const left = 8 + version.length;
  let shown = counts;
  let showVersion = true;
  let path = configPath;
  if (left + text(shown).length + 4 + path.length > width - 2) path = '';
  if (left + text(shown).length > width - 2) showVersion = false;
  if (left + text(shown).length > width - 2) shown = shown.filter(([s]) => s !== 'off');
  return (
    <Box justifyContent="space-between" paddingX={1}>
      <Text wrap="truncate-end">
        <Text bold color="cyan">◆</Text> <Text bold>gtun</Text>{showVersion && <Text color={pal.muted}> {version}</Text>}
        {'   '}
        {shown.map(([s, n], i) => (
          <Text key={s}>
            {i > 0 && '  '}
            <Text color={color(s)}>{GLYPH[s]}</Text> {n} <Text color={pal.muted}>{WORD[s]}</Text>
          </Text>
        ))}
      </Text>
      <Text color={pal.muted} wrap="truncate-start">{path}</Text>
    </Box>
  );
}

/**
 * A key hint. `rank` 0 is never dropped; otherwise the highest rank goes first,
 * one hint at a time. `label` hints are text, not a key, and render muted.
 */
type Key = { key: string; label: string; rank: number; text?: boolean };
const k = (key: string, label: string, rank: number, text = false): Key => ({ key, label, rank, text });

function Footer({ current: t, view, width, single }: { current: TunnelView; view: View; width: number; single: boolean }) {
  const { pal } = usePal();
  if (view.toast) {
    // Keys are never cut; the message is truncated instead.
    const keys = (view.toast.keys ?? []).map(([key, label]) => k(key, label, 0));
    const color = view.toast.tone === 'error' ? 'red' : view.toast.tone === 'ok' ? 'green' : 'yellow';
    return (
      <Box paddingX={1}>
        <Text wrap="truncate-end">
          <Text color={color} bold>{view.toast.text}</Text>
          {keys.length > 0 && '   '}
          <Keys keys={keys} />
        </Text>
      </Box>
    );
  }
  const running = t.status === 'up' || t.status === 'connecting';
  let keys: Key[];
  let note = '';
  if (view.help) {
    keys = [k('esc', 'close', 0)];
  } else if (view.edit?.editing) {
    // While a field is open every key goes to it, so ? and q are not offered.
    const p = t.params.find((x) => x.name === view.edit!.field)!;
    keys = [
      ...typeKeys(p),
      k('ctrl-r', 'default', 1),
      k('enter', running && view.edit.restarts ? 'apply & restart' : 'apply', 0),
      k('esc', 'cancel', 0),
    ];
    note = 'session only';
  } else if (view.edit) {
    keys = [
      ...(t.params.length > 1 ? [k('↑↓', 'field', 1)] : []),
      k('enter', 'edit', 0),
      k('← esc', 'list', 0),
      k('tab', 'log', 3),
      k('?', 'keys', 0),
      k('q', 'quit', 2),
    ];
  } else if (view.log.search === 'input') {
    keys = [k('type', 'to filter', 1, true), k('enter', 'keep', 0), k('esc', 'clear', 0)];
  } else if (view.focus === 'log') {
    keys = [k('↑↓', 'scroll', 0), k('PgUp PgDn', 'page', 4), k('g G', 'top/bottom', 3), k('f', 'follow', 2), k('/', 'search', 2), k('esc', 'list', 0), k('?', 'keys', 0)];
  } else {
    const actions: Key[] = t.actions.map((a) => k(a.key, a.label, 2));
    keys = [
      k('enter', running ? 'stop' : t.refused ? 'retry' : 'start', 0),
      ...(t.refused ? [k('S', 'force start', 0)] : []),
      ...actions,
      k('r', 'restart', 4),
      k('a', 'start all', 6),
      k('x', 'stop all', 7),
      k('c', 'config', 8),
      t.params.length ? k('→', 'params', 1) : k(single ? 'l' : 'tab', 'log', 5),
      k('?', 'keys', 0),
      k('q', 'quit', 3),
    ];
  }
  const room = width - 2 - (note ? note.length + 2 : 0);
  const fitted = fitKeys(keys, room);
  return (
    <Box justifyContent="space-between" paddingX={1}>
      <Text wrap="truncate-end"><Keys keys={fitted} /></Text>
      <Text color={pal.muted}>{note}</Text>
    </Box>
  );
}

const keysWidth = (keys: Key[]) => keys.reduce((w, x, i) => w + (i ? 2 : 0) + x.key.length + 1 + x.label.length, 0);

/** Drops the highest-ranked hint (rightmost on ties) until the line fits; order is kept. */
export function fitKeys(keys: Key[], room: number): Key[] {
  let out = keys;
  while (keysWidth(out) > room) {
    const max = Math.max(...out.map((x) => x.rank));
    if (max === 0) break;
    const at = out.map((x) => x.rank).lastIndexOf(max);
    out = out.filter((_, i) => i !== at);
  }
  return out;
}

function typeKeys(p: Param): Key[] {
  switch (p.type) {
    case 'choice': return [k('←→', 'choose', 2), k(`1-${Math.min(9, p.options!.length)}`, 'pick', 3)];
    case 'duration': return [k('←→', 'preset', 2), k('type', '45m, 1h30m', 3, true)];
    case 'boolean': return [k('space', 'toggle', 2)];
    case 'port':
    case 'number': return [k('0-9', 'type', 3), k('←→', '±1', 2)];
    default: return [k('type', 'to change', 3, true)];
  }
}

function Keys({ keys }: { keys: Key[] }) {
  const { pal } = usePal();
  return (
    <Text>
      {keys.map((x, i) => (
        <Text key={x.key + x.label}>
          {i > 0 && '  '}
          {x.text ? <Text color={pal.muted}>{x.key}</Text> : <Text bold>{x.key}</Text>}
          <Text color={pal.muted}> {x.label}</Text>
        </Text>
      ))}
    </Text>
  );
}

/** A rounded frame with its title set into the top border, like btop / cctop. */
function Section({ title, tag, note, noteColor, focused, width, height, children }: {
  title: string; tag?: string; note?: string; noteColor?: string; focused: boolean; width: number; height: number; children: React.ReactNode;
}) {
  const { pal } = usePal();
  const border = focused ? 'cyan' : pal.border;
  // A title wider than the frame would push the closing corner off the row.
  if (title.length > width - 7) title = fit(title, width - 7);
  const room = width - 3 - title.length - 1 - 2;
  const withTag = tag && room - tag.length - 3 > 4 ? tag : '';
  const left = room - (withTag ? withTag.length + 3 : 0);
  const shown = note && left - note.length - 2 >= 1 ? note : '';
  const dashes = Math.max(1, left - (shown ? shown.length + 2 : 0));
  return (
    <Box flexDirection="column" width={width} height={height} flexShrink={0}>
      <Text wrap="truncate-end">
        <Text color={border}>╭─ </Text>
        <Text bold={focused} color={focused ? undefined : pal.muted}>{title}</Text>
        {withTag && <Text color={pal.muted}> · {withTag}</Text>}
        <Text color={border}> {'─'.repeat(dashes)}</Text>
        {shown && <Text color={noteColor ?? pal.muted}> {shown} </Text>}
        <Text color={border}>─╮</Text>
      </Text>
      <Box flexDirection="column" flexGrow={1} borderStyle="round" borderTop={false} borderColor={border} paddingX={1} overflow="hidden">
        {children}
      </Box>
    </Box>
  );
}

// --- list -----------------------------------------------------------------

const PRIMARY_W = 6;
const STATE_W = 10;
/** bar, glyph + space, gap, primary, marker, gap, state; the group indent comes on top. */
const ROW_CHROME = 1 + 2 + 1 + PRIMARY_W + 1 + 1 + STATE_W;

const uptime = (t: TunnelView) => Math.floor((Date.now() - (t.startedAt ?? Date.now())) / 1000);
const grouped = (tunnels: TunnelView[]) => tunnels.some((t) => t.group !== DEFAULT_GROUP);

export function displayName(t: TunnelView): string {
  return t.group !== DEFAULT_GROUP && t.name.startsWith(`${t.group}-`) ? t.name.slice(t.group.length + 1) : t.name;
}

/** Name column sized to the longest name, columns adjacent. */
function naturalListWidth(tunnels: TunnelView[]): number {
  const longest = tunnels.reduce((m, t) => Math.max(m, displayName(t).length + (grouped(tunnels) ? 2 : 0)), 0);
  return ROW_CHROME + longest + 4;
}

function stateCell(t: TunnelView, muted: string): [string, string | undefined] {
  if (t.stopping) return ['stopping', 'yellow'];
  if (t.left !== undefined && t.status === 'up') return [`${duration(t.left)} left`, t.left < 300 ? 'yellow' : undefined];
  switch (t.status) {
    case 'up': return [duration(uptime(t)), muted];
    case 'connecting': return ['conn…', 'yellow'];
    case 'error': return [t.refused ? 'port held' : `exit ${t.exitCode}`, 'red'];
    case 'done': return ['done', 'green'];
    default: return ['off', muted];
  }
}

type Row = { kind: 'group'; name: string } | { kind: 'tunnel'; t: TunnelView };

/** YAML order; a header row is drawn whenever the group changes. */
export function listRows(tunnels: TunnelView[]): Row[] {
  const rows: Row[] = [];
  let group: string | undefined;
  const headers = grouped(tunnels);
  for (const t of tunnels) {
    if (headers && t.group !== group) rows.push({ kind: 'group', name: t.group });
    group = t.group;
    rows.push({ kind: 'tunnel', t });
  }
  return rows;
}

function ListSection({ tunnels, view, width, height }: { tunnels: TunnelView[]; view: View; width: number; height: number }) {
  const { pal } = usePal();
  const inner = width - 4;
  const focused = view.focus === 'list' && !view.help;
  const holder = view.edit?.heldBy;
  const all = listRows(tunnels);
  // Keep the selection in view; its group header comes along when there is room.
  const room = height - 2;
  const top = listTop(all, view.selected, room);
  return (
    <Section title="TUNNELS" note={String(tunnels.length)} focused={focused} width={width} height={height}>
      {all.slice(top, top + room).map((r, i) =>
        r.kind === 'group' ? (
          <Text key={`g${i}`} color={pal.muted}>{` ${r.name}`}</Text>
        ) : (
          <TunnelRow key={r.t.name} t={r.t} width={inner} selected={r.t.name === view.selected} focused={focused} holder={holder === r.t.name} holderIndent={grouped(tunnels)} />
        ),
      )}
    </Section>
  );
}

function TunnelRow({ t, width, selected, focused, holder, holderIndent }: { t: TunnelView; width: number; selected: boolean; focused: boolean; holder: boolean; holderIndent?: boolean }) {
  const { pal, color } = usePal();
  const indent = t.group !== DEFAULT_GROUP || holderIndent ? '  ' : '';
  const nameW = width - ROW_CHROME - indent.length;
  const name = fit(displayName(t), nameW);
  const prim = primaryText(t.params).padStart(PRIMARY_W);
  const edited = t.params.some(isEdited);
  const [state, stateColor] = holder ? ['holder', 'yellow'] : stateCell(t, pal.muted);
  const cell = state.padStart(STATE_W);
  const mark = holder ? '⇄' : edited ? '*' : ' ';
  const glyph = t.stopping ? '◐' : GLYPH[t.status];
  const glyphColor = t.stopping ? 'yellow' : color(t.status);
  if (selected && focused) {
    const line = ` ${indent}${glyph} ${name} ${prim}${mark} ${cell}`;
    return <Text backgroundColor="cyan" color="black" bold>{line.padEnd(width)}</Text>;
  }
  return (
    <Text>
      <Text color={holder ? 'yellow' : 'cyan'}>{selected || holder ? '▌' : ' '}</Text>
      {indent}
      <Text color={glyphColor}>{glyph}</Text> <Text bold={selected || holder}>{name}</Text>{' '}
      <Text color={pal.muted}>{prim}</Text>
      <Text color={holder ? 'yellow' : 'cyan'} bold>{mark}</Text> <Text color={stateColor}>{cell}</Text>
    </Text>
  );
}

// --- detail ---------------------------------------------------------------

function DetailSection({ tunnel: t, view, width, height }: { tunnel: TunnelView; view: View; width: number; height: number }) {
  const { pal } = usePal();
  const inner = width - 4;
  const rows = height - 2;
  const off = t.status === 'off' && t.log.length === 0;
  const focused = view.focus !== 'list' || !!view.help;
  const note = view.help ? 'keys' : view.edit?.editing ? 'editing' : view.edit ? 'params' : off ? '' : view.log.follow ? '▶ following' : '⏸ paused';
  let content: React.ReactNode[];
  if (view.help) content = helpCard(t, inner, pal);
  else if (view.edit) content = editForm(t, view, inner, rows, pal);
  else if (off) content = offCard(t, inner, pal);
  else content = inspector(t, view, inner, rows, pal);
  return (
    <Section title={view.help ? 'gtun' : t.name} tag={view.help ? undefined : t.kind} note={note} noteColor={view.edit ? 'cyan' : view.log.follow ? undefined : 'yellow'} focused={focused} width={width} height={height}>
      {content.slice(0, rows)}
    </Section>
  );
}

/**
 * One row per parameter: muted label, bright value. `*` and `default X` appear only
 * when a session edit differs from the configured value. In the edit form the active
 * field always names its default (what ctrl-r returns to) and, when the pending value
 * differs from what is running, the running value too.
 */
function paramRows(t: TunnelView, width: number, pal: Palette, edit?: View['edit']): React.ReactNode[] {
  if (!t.params.length) return [];
  const labelW = Math.max(...t.params.map((p) => p.label.length)) + 2;
  const out: React.ReactNode[] = [];
  for (const p of t.params) {
    const active = edit?.field === p.name;
    // Browsing marks the row; only enter opens the field for editing.
    const editing = active && edit!.editing;
    const running = current(p);
    const value = editing ? edit!.buffer : running;
    const differs = value !== p.base;
    const notes: [string, string][] = [];
    if (editing && edit!.heldBy) notes.push([`⇄ held by ${edit!.heldBy}`, 'yellow']);
    else {
      if (editing && running !== value && running !== p.base) notes.push([`running ${display(p, running)}`, pal.muted]);
      if (active || differs) notes.push([`default ${display(p, p.base)}`, pal.muted]);
    }
    // Notes give way to the value: running goes first, then held shortens, then default goes.
    const noteW = () => notes.reduce((w, [s]) => w + s.length + 2, 0);
    const need = Math.max(display(p, value).length + 2, 6);
    const shrink: (() => void)[] = [
      () => { const i = notes.findIndex(([s]) => s.startsWith('running')); if (i >= 0) notes.splice(i, 1); },
      () => { const i = notes.findIndex(([s]) => s.startsWith('⇄')); if (i >= 0) notes[i] = ['⇄ held', 'yellow']; },
      () => { const i = notes.findIndex(([s]) => s.startsWith('default')); if (i >= 0) notes.splice(i, 1); },
    ];
    for (const step of shrink) if (width - 2 - labelW - noteW() < need) step();
    const valueW = width - 2 - labelW - noteW();
    const chips = editing && (p.type === 'choice' || p.type === 'duration');
    let shown = display(p, value);
    if (editing && p.type === 'boolean') shown = value ? '[x] on' : '[ ] off';
    else if (!editing && differs) shown = `${shown} *`;
    // Room for a typed duration chip too, so typing never pushes the row past its width.
    const inlineChips = chips && chipWidth(p) + (p.type === 'duration' ? 9 : 0) <= valueW;
    let valueNode: React.ReactNode;
    if (chips) valueNode = inlineChips ? <Chips p={p} value={value} running={running} width={valueW} /> : ' '.repeat(Math.max(0, valueW));
    else if (editing && edit!.selected) {
      // Right after `e` the value is selected: the first keystroke replaces it.
      valueNode = <Text><Text backgroundColor="cyan" color="black" bold>{shown}</Text>{' '.repeat(Math.max(0, valueW - shown.length))}</Text>;
    } else if (editing) {
      const v = middle(shown, valueW - 1);
      valueNode = <Text><Text color={edit!.heldBy ? 'yellow' : 'cyan'} bold>{v}</Text><Text color="cyan">▏</Text>{' '.repeat(Math.max(0, valueW - v.length - 1))}</Text>;
    } else valueNode = <Text color={differs ? 'cyan' : undefined} bold={active}>{middle(shown, valueW).padEnd(valueW)}</Text>;
    out.push(
      <Text key={p.name}>
        <Text color="cyan">{active ? '▌ ' : '  '}</Text>
        <Text color={active ? undefined : pal.muted} bold={active}>{p.label.padEnd(labelW)}</Text>
        {valueNode}
        {notes.map(([s, c]) => <Text key={s} color={c}>{`  ${s}`}</Text>)}
      </Text>,
    );
    if (chips && !inlineChips) out.push(<Text key={`${p.name}-c`}>{'  '}<Chips p={p} value={value} running={running} width={width - 2} /></Text>);
  }
  return out;
}

const options = (p: Param) => (p.type === 'choice' ? p.options! : p.presets!);
const chipWidth = (p: Param) => options(p).reduce((w, o, i) => w + (i ? 1 : 0) + o.length + 2, 0);

/** Pending choice in a cyan chip; the running value, when different, is underlined. */
function Chips({ p, value, running, width }: { p: Param; value: unknown; running: unknown; width: number }) {
  const { pal } = usePal();
  // A typed duration that is not a preset gets its own chip at the end, with the cursor.
  const same = (a: unknown, b: unknown) => (p.type === 'duration' ? toSeconds(String(a)) === toSeconds(String(b)) : String(a) === String(b));
  const typed = p.type === 'duration' && !options(p).some((o) => same(o, value)) ? String(value) : undefined;
  const list = typed !== undefined ? [...options(p), typed] : options(p);
  const used = list.reduce((w, o, i) => w + (i ? 1 : 0) + o.length + 2, 0) + (typed !== undefined ? 1 : 0);
  return (
    <Text>
      {list.map((o, i) => (
        <Text key={o}>
          {i > 0 && ' '}
          {o === typed ? (
            <Text><Text backgroundColor="cyan" color="black" bold>{` ${o} `}</Text><Text color="cyan">▏</Text></Text>
          ) : same(o, value) ? (
            <Text backgroundColor="cyan" color="black" bold>{` ${o} `}</Text>
          ) : same(o, running) ? (
            <Text> <Text underline>{o}</Text> </Text>
          ) : (
            <Text color={pal.muted}>{` ${o} `}</Text>
          )}
        </Text>
      ))}
      {' '.repeat(Math.max(0, width - used))}
    </Text>
  );
}

/** Status segments with a drop rank: whole segments go, highest rank first, never an ellipsis. */
const hhmm = (ms?: number) => (ms ? new Date(ms).toTimeString().slice(0, 5) : '');

function statusParts(t: TunnelView): [string, number][] {
  if (t.stopping) return [['stopping', 0], ['SIGTERM sent', 1], [`pid ${t.pid}`, 3]];
  if (t.status === 'up') {
    return [
      [`up ${duration(uptime(t))}`, 0],
      [`since ${hhmm(t.startedAt)}`, 2],
      ...(t.left !== undefined ? [[`${duration(t.left)} left`, 1] as [string, number]] : []),
      [`pid ${t.pid}`, 3],
    ];
  }
  if (t.status === 'connecting') return [['connecting', 0], [`pid ${t.pid}`, 3]];
  if (t.status === 'error' && t.refused) return [['not started', 0], [t.refused, 1]];
  if (t.status === 'error') return [[`exit ${t.exitCode}`, 0], [`died ${hhmm(t.exitedAt)}`, 1]];
  if (t.status === 'done') return [['done', 0], ['exit 0', 1], [`at ${hhmm(t.exitedAt)}`, 2]];
  return [['off', 0], [t.exitedAt ? `stopped ${hhmm(t.exitedAt)}` : 'never started this session', 1]];
}

function StatusFor({ t, width }: { t: TunnelView; width: number }) {
  const { pal, color } = usePal();
  let parts = statusParts(t);
  const len = (ps: [string, number][]) => 2 + ps.reduce((w, [s], i) => w + (i ? 3 : 0) + s.length, 0);
  while (len(parts) > width && parts.length > 1) {
    const max = Math.max(...parts.map(([, r]) => r));
    parts = parts.filter(([, r]) => r !== max);
  }
  const glyph = t.stopping ? '◐' : GLYPH[t.status];
  return (
    <Text>
      <Text color={t.stopping ? 'yellow' : color(t.status)}>{glyph}</Text>
      <Text color={pal.muted}> {parts.map(([s]) => s).join(' · ')}</Text>
    </Text>
  );
}

function rule(label: string, width: number, key: string, pal: Palette): React.ReactNode {
  return <Text key={key} color={pal.border}>{`── `}<Text color={pal.muted}>{label}</Text>{` ${'─'.repeat(Math.max(0, width - label.length - 4))}`}</Text>;
}

/** Log lines the log view shows: filtered by the search query, if any. */
export function visibleLog(t: TunnelView, view: View): readonly Line[] {
  const q = view.log.query.toLowerCase();
  return view.log.search !== 'off' && q ? t.log.filter((l) => l.text.toLowerCase().includes(q)) : t.log;
}

/** Rows the log gets in the inspector; the app pages by this. */
export function inspectorLogRows(t: TunnelView, rows: number): number {
  const head = 2 + t.params.length;
  return rows - head < 6 ? rows - 1 : rows - head;
}

function inspector(t: TunnelView, view: View, width: number, rows: number, pal: Palette): React.ReactNode[] {
  const search = view.log.search !== 'off'
    ? [<Text key="search" color="cyan" wrap="truncate-end">/{view.log.query}{view.log.search === 'input' ? '▏' : ''}<Text color={pal.muted}>{`  ${visibleLog(t, view).length} lines`}</Text></Text>]
    : [];
  const head: React.ReactNode[] = [<StatusFor key="status" t={t} width={width} />, ...paramRows(t, width, pal)];
  head.push(rule('log', width, 'rule', pal));
  const n = inspectorLogRows(t, rows) - search.length;
  // Short terminals keep only the status line rather than squeezing the log.
  const top = rows - head.length < 6 ? [<StatusFor key="status" t={t} width={width} />] : head;
  return [...top, ...search, ...logRows(visibleLog(t, view), n, view, pal)];
}

function logRows(lines: readonly Line[], n: number, view: View, pal: Palette): React.ReactNode[] {
  if (n <= 0) return [];
  const max = Math.max(0, lines.length - n);
  const from = view.log.follow ? max : Math.min(view.log.top, max);
  const q = view.log.search !== 'off' ? view.log.query : '';
  return lines.slice(from, from + n).map((l, i) => <LogLine key={`l${from + i}`} line={l} pal={pal} query={q} />);
}

/** Color comes from the level only: stderr is not red by itself (gcloud writes progress there), gtun's own lines are muted. */
function LogLine({ line, pal, query }: { line: Line; pal: Palette; query: string }) {
  const color = line.level === 'ok' ? 'green' : line.level === 'error' ? 'red' : line.level === 'warn' ? 'yellow' : line.stream === 'sys' ? pal.muted : undefined;
  const dim = line.dimPrefix ?? 0;
  const body = line.text.slice(dim);
  const at = query ? body.toLowerCase().indexOf(query.toLowerCase()) : -1;
  return (
    <Text wrap="truncate-end">
      <Text color={pal.timestamp}>{line.text.slice(0, dim)}</Text>
      {at < 0 ? <Text color={color}>{body}</Text> : (
        <Text color={color}>{body.slice(0, at)}<Text inverse>{body.slice(at, at + query.length)}</Text>{body.slice(at + query.length)}</Text>
      )}
    </Text>
  );
}

function offCard(t: TunnelView, width: number, pal: Palette): React.ReactNode[] {
  return [
    <StatusFor key="status" t={t} width={width} />,
    <Text key="b1"> </Text>,
    ...paramRows(t, width, pal),
    <Text key="b2"> </Text>,
    <Text key="wr" color={pal.muted}>will run</Text>,
    ...wrapCommand(t.willRun, width - 2).map((l, i) => <Text key={`w${i}`}>{'  '}{l}</Text>),
  ];
}

function editForm(t: TunnelView, view: View, width: number, rows: number, pal: Palette): React.ReactNode[] {
  const e = view.edit!;
  const head: React.ReactNode[] = [<StatusFor key="status" t={t} width={width} />, ...paramRows(t, width, pal, e), <Text key="b1"> </Text>];
  const warn = e.heldBy ? ` · port used by ${e.heldBy}` : e.restarts ? ' · restarts on apply' : '';
  head.push(
    <Text key="wr" color={pal.muted} wrap="truncate-end">
      will run{warn && <Text color="yellow">{warn}</Text>}
    </Text>,
  );
  let lines = wrapCommand(e.preview, width - 2);
  if (lines.length > PREVIEW_ROWS) lines = [...lines.slice(0, PREVIEW_ROWS - 1), `${lines[PREVIEW_ROWS - 1]} …`];
  for (const [i, l] of lines.entries()) {
    const at = e.changed ? l.indexOf(e.changed) : -1;
    head.push(
      at < 0 ? <Text key={`p${i}`} wrap="truncate-end">{'  '}{l}</Text> : (
        <Text key={`p${i}`} wrap="truncate-end">{'  '}{l.slice(0, at)}<Text color="yellow" bold>{e.changed}</Text>{l.slice(at + e.changed.length)}</Text>
      ),
    );
  }
  const logRoom = rows - head.length - 2;
  if (logRoom < MIN_LOG) return head;
  head.push(<Text key="b2"> </Text>, rule('log', width, 'rule', pal));
  return [...head, ...logRows(t.log, logRoom, { ...view, log: { ...view.log, follow: true } }, pal)];
}

/** `?`: every key, including the ones the footer dropped, and what the markers mean. */
function helpCard(t: TunnelView, width: number, pal: Palette): React.ReactNode[] {
  const actions: [string, string][] = t.actions.length ? [[t.actions.map((a) => a.key).join('  '), `${t.actions.map((a) => a.label).join(', ')}${t.kind ? ` (${t.kind})` : ''}`]] : [];
  const sections: [string, [string, string][]][] = [
    ['list', [['enter  s', 'start or stop'], ['S', 'force start: stop whoever holds the port'], ['r', 'restart'], ['a  x', 'start all, stop all'], ['→  l  tab', 'into the params, then on to the log'], ...actions, ['c', 'open the config file'], ['q', 'quit']]],
    ['log', [['↑↓  j k', 'scroll'], ['PgUp PgDn', 'page'], ['g  G', 'top, bottom'], ['f', 'follow'], ['/', 'filter, enter keeps it, esc clears'], ['esc  h', 'back to the list']]],
    ['params', [['↑↓', 'field'], ['enter', 'edit the field, enter again applies it'], ['type ←→ space', 'change: step, choose, preset, toggle'], ['ctrl-r', 'back to the configured value'], ['esc', 'cancel the edit; again: back to the list'], ['tab', 'on to the log']]],
    ['marks', [['*', 'changed this session, not saved to the config'], ['⇄', 'uses the port you are typing'], ['◐', 'connecting or stopping']]],
  ];
  const keyW = 14;
  const out: React.ReactNode[] = [];
  for (const [title, rows] of sections) {
    out.push(rule(title, width, `r-${title}`, pal));
    for (const [key, label] of rows) {
      out.push(
        <Text key={`${title}${key}`} wrap="truncate-end">
          {'  '}<Text bold>{key.padEnd(keyW)}</Text><Text color={pal.muted}>{label}</Text>
        </Text>,
      );
    }
  }
  return out;
}

// --- text helpers -----------------------------------------------------------

function fit(s: string, w: number): string {
  if (w <= 0) return '';
  return s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w);
}

/** Middle truncation keeps the distinguishing tail of long instance names. */
function middle(s: string, w: number): string {
  if (w <= 0) return '';
  if (s.length <= w) return s;
  const keep = w - 1;
  const head = Math.ceil(keep / 2);
  return `${s.slice(0, head)}…${s.slice(s.length - (keep - head))}`;
}

/**
 * Wraps a shell command so a flag never ends a line apart from its value and every
 * flag that does not fit starts a new line. A single token wider than a line is cut
 * in the middle, like inspector values, instead of being broken across lines.
 */
export function wrapCommand(text: string, w: number): string[] {
  const words = text.split(' ');
  const units: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = words[i + 1];
    if (/^--?[\w-]+$/.test(word) && next !== undefined && !next.startsWith('-') && word.length + 1 + next.length <= w - 2) {
      units.push(`${word} ${next}`);
      i++;
    } else units.push(word);
  }
  const out: string[] = [];
  let line = '';
  for (const raw of units) {
    const unit = middle(raw, line ? w - 2 : w);
    if (line && line.length + 1 + unit.length > w) {
      out.push(line);
      line = `  ${middle(raw, w - 2)}`;
    } else line = line ? `${line} ${unit}` : unit;
  }
  if (line) out.push(line);
  return out;
}
