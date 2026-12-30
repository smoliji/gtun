import React, { useEffect, useReducer, useRef, useState } from 'react';
import { Box, Text, useApp, useInput, useStdin, useWindowSize } from 'ink';
import type { Action } from '../types.js';
import type { TunnelManager } from '../tunnel.js';
import { listWindowStart, TunnelList } from './TunnelList.js';
import { LogPanel } from './LogPanel.js';
import { parseMouseEvents, type MouseEvent } from './mouse.js';
import { timestampGray, type Theme } from './theme.js';

interface Props {
  manager: TunnelManager;
  /** Terminal background theme; tunes the dim-prefix gray. */
  theme?: Theme | null;
}

type Focus = 'list' | 'log';
type SearchMode = 'off' | 'input' | 'locked';

// Keys owned by list navigation/control and the log workspace; a plugin action
// bound to one of these is dropped so it can't shadow core behavior.
const RESERVED_KEYS = new Set([
  's', 'r', 'e', 'a', 'x', 'q', 'j', 'k', // list
  'l', 'f', 'n', 'N', 'g', 'G', 'h', '/', // log workspace
]);

export function App({ manager, theme = null }: Props) {
  const { exit } = useApp();
  const { columns, rows } = useWindowSize();
  const [, forceRender] = useReducer((n: number) => n + 1, 0);

  const [focus, setFocus] = useState<Focus>('list');
  const [selected, setSelected] = useState(0);
  const [editing, setEditing] = useState(false);
  const [editBuffer, setEditBuffer] = useState('');
  const [quitting, setQuitting] = useState(false);

  const [follow, setFollow] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [searchMode, setSearchMode] = useState<SearchMode>('off');
  const [searchQuery, setSearchQuery] = useState('');
  const [matchIndex, setMatchIndex] = useState(0);
  const [toast, setToast] = useState<string | undefined>();

  // Re-render whenever a tunnel changes state or logs.
  useEffect(() => {
    manager.on('change', forceRender);
    manager.on('log', forceRender);
    return () => {
      manager.off('change', forceRender);
      manager.off('log', forceRender);
    };
  }, [manager]);

  useEffect(() => {
    const onToast = (msg: string) => setToast(msg);
    manager.on('toast', onToast);
    return () => {
      manager.off('toast', onToast);
    };
  }, [manager]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Warn once about plugin action keys that collide with reserved keys.
  useEffect(() => {
    for (const t of manager.tunnels) {
      for (const action of t.plugin?.actions ?? []) {
        if (RESERVED_KEYS.has(action.key)) {
          t.note(`action key "${action.key}" (${action.label}) ignored: reserved`);
        }
      }
    }
  }, [manager]);

  // A different tunnel starts at the bottom with a fresh, unsearched view.
  useEffect(() => {
    setFollow(true);
    setScrollTop(0);
    setSearchMode('off');
    setSearchQuery('');
    setMatchIndex(0);
  }, [selected]);

  // Shutdown sequence: stop all, then exit once every process is gone.
  useEffect(() => {
    if (!quitting) return;
    const tryExit = () => {
      if (manager.allStopped()) exit();
    };
    manager.on('change', tryExit);
    const timer = setTimeout(exit, 6000); // hard cap
    tryExit();
    return () => {
      manager.off('change', tryExit);
      clearTimeout(timer);
    };
  }, [quitting, manager, exit]);

  const tunnels = manager.tunnels;
  const current = tunnels[selected];

  // Keep a line of headroom: the full frame (log panel + status bar) must stay
  // strictly shorter than the terminal, or Ink's in-place redraw scrolls and
  // cascades. Frame height = logRows + 5, so cap logRows at rows - 7. No lower
  // floor: a floor would push the frame past a short terminal and reintroduce
  // the cascade; clamp to 1 so a tiny pane still renders a single row.
  // The frame always takes this full height, so every resize changes Ink's
  // output and it repaints the screen wipeOnResize just cleared.
  const logRows = Math.max(1, rows - 7);
  const panelRows = logRows + 4; // border(2) + title(1) + margin(1) + rows
  const listWidth = computeListWidth(tunnels, columns);

  // The search bar borrows one log row while active, keeping the frame height
  // (and the redraw budget) constant.
  const searchActive = searchMode !== 'off';
  const viewportRows = Math.max(1, logRows - (searchActive ? 1 : 0));

  const allLines = current?.log ?? [];
  const regex = compileRegex(searchQuery);
  // While typing, filter to matching lines; once locked, keep the full log and
  // jump between matches with n/N.
  let displayed = allLines;
  let matches: number[] = [];
  if (searchQuery && regex) {
    if (searchMode === 'input') displayed = allLines.filter((l) => regex.test(l.text));
    else matches = matchIndices(allLines, regex);
  }

  const maxTop = Math.max(0, displayed.length - viewportRows);
  const top = follow ? maxTop : Math.min(scrollTop, maxTop);
  const window = displayed.slice(top, top + viewportRows);

  const liveActions = (current?.plugin?.actions ?? []).filter((a) => !RESERVED_KEYS.has(a.key));

  const beginQuit = () => {
    setEditing(false);
    setQuitting(true);
    manager.stopAll();
  };

  const clearSearch = () => {
    setSearchMode('off');
    setSearchQuery('');
    setMatchIndex(0);
  };

  const lockSearch = () => {
    if (!searchQuery) return clearSearch();
    setSearchMode('locked');
    setMatchIndex(0);
    const re = compileRegex(searchQuery);
    const m = re ? matchIndices(allLines, re) : [];
    if (m.length) centerOn(m[0], allLines.length);
  };

  const scrollBy = (delta: number) => {
    const next = Math.min(Math.max(0, top + delta), maxTop);
    setScrollTop(next);
    setFollow(next >= maxTop);
  };

  const centerOn = (lineIdx: number, total: number) => {
    const limit = Math.max(0, total - viewportRows);
    setScrollTop(Math.min(Math.max(0, lineIdx - Math.floor(viewportRows / 2)), limit));
    setFollow(false);
  };

  const jumpMatch = (dir: 1 | -1) => {
    if (matches.length === 0) return;
    const idx = (matchIndex + dir + matches.length) % matches.length;
    setMatchIndex(idx);
    centerOn(matches[idx]!, allLines.length);
  };

  const handleLogKeys = (input: string, key: KeyState) => {
    if (key.escape) return searchMode !== 'off' ? clearSearch() : setFocus('list');
    if (input === 'h' || key.leftArrow) return setFocus('list');
    if (input === '/') {
      setSearchMode('input');
      setSearchQuery('');
      return;
    }
    if (input === 'n' && searchMode === 'locked') return jumpMatch(1);
    if (input === 'N' && searchMode === 'locked') return jumpMatch(-1);
    if (input === 'f') {
      if (follow) return setFollow(false);
      setFollow(true);
      return setScrollTop(maxTop);
    }
    if (input === 'g') {
      setFollow(false);
      return setScrollTop(0);
    }
    if (input === 'G') {
      setFollow(true);
      return setScrollTop(maxTop);
    }
    if (key.pageDown || (key.ctrl && input === 'd')) return scrollBy(viewportRows);
    if (key.pageUp || (key.ctrl && input === 'u')) return scrollBy(-viewportRows);
    if (key.downArrow || input === 'j') return scrollBy(1);
    if (key.upArrow || input === 'k') return scrollBy(-1);
  };

  // Mouse: click selects a tunnel / focuses a panel, wheel scrolls. The frame
  // renders on the alternate screen from row 1, so screen rows map directly to
  // list rows: border(1) + title(2) + margin(3) put the first tunnel on row 4.
  const FIRST_LIST_ROW = 4;
  const DOUBLE_CLICK_MS = 400;
  const { stdin } = useStdin();
  const lastClick = useRef<{ y: number; at: number } | null>(null);
  const mouse = useRef<(ev: MouseEvent) => void>(() => {});
  mouse.current = (ev) => {
    if (quitting || editing || searchMode === 'input' || ev.type !== 'press') return;
    const inList = ev.x <= listWidth;
    if (ev.button === 0) {
      if (!inList) return setFocus('log');
      const now = Date.now();
      const isDouble =
        lastClick.current !== null &&
        lastClick.current.y === ev.y &&
        now - lastClick.current.at < DOUBLE_CLICK_MS;
      lastClick.current = { y: ev.y, at: now };

      const start = listWindowStart(selected, logRows, tunnels.length);
      const idx = start + (ev.y - FIRST_LIST_ROW);
      const onTunnel = idx >= start && idx < Math.min(tunnels.length, start + logRows);
      if (onTunnel) {
        setSelected(idx);
        if (isDouble) {
          const t = tunnels[idx]!;
          if (t.status === 'up' || t.status === 'connecting') t.stop();
          else t.start();
        }
      }
      setFocus('list');
      return;
    }
    if (ev.button === 64 || ev.button === 65) {
      const dir = ev.button === 64 ? -1 : 1;
      if (inList) setSelected((s) => Math.min(Math.max(0, s + dir), tunnels.length - 1));
      else scrollBy(dir * 3);
    }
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
    if (quitting) return;
    // SGR mouse reports and late OSC replies arrive on stdin too; they must
    // not leak into key handling (or search input).
    if (input.includes('[<') || input.includes(']11;')) return;

    if (editing) {
      if (key.escape) {
        setEditing(false);
      } else if (key.return) {
        const port = Number(editBuffer);
        if (Number.isInteger(port) && port >= 1 && port <= 65535) current?.setPort(port);
        setEditing(false);
      } else if (key.backspace || key.delete) {
        setEditBuffer((b) => b.slice(0, -1));
      } else if (/^\d$/.test(input) && editBuffer.length < 5) {
        setEditBuffer((b) => b + input);
      }
      return;
    }

    if (searchMode === 'input') {
      if (key.escape) clearSearch();
      else if (key.return) lockSearch();
      else if (key.backspace || key.delete) setSearchQuery((q) => q.slice(0, -1));
      else if (input && !key.ctrl && !key.meta) setSearchQuery((q) => q + input);
      return;
    }

    if (key.ctrl && input === 'c') return beginQuit();
    if (input === 'q') return beginQuit();
    if (key.tab) return setFocus((f) => (f === 'list' ? 'log' : 'list'));

    if (focus === 'log') return handleLogKeys(input, key);

    // List focus: today's navigation/control plus plugin actions.
    if (key.upArrow || input === 'k') {
      setSelected((s) => (s - 1 + tunnels.length) % tunnels.length);
    } else if (key.downArrow || input === 'j') {
      setSelected((s) => (s + 1) % tunnels.length);
    } else if (key.return || input === 's') {
      if (current?.status === 'up' || current?.status === 'connecting') current.stop();
      else current?.start();
    } else if (input === 'r') {
      current?.restart();
    } else if (input === 'a') {
      manager.startAll();
    } else if (input === 'x') {
      manager.stopAll();
    } else if (input === 'l' || key.rightArrow) {
      setFocus('log');
    } else if (input === 'e') {
      if (current) {
        setEditBuffer(String(current.port));
        setEditing(true);
      }
    } else if (current) {
      const action = liveActions.find((a) => a.key === input);
      if (action) current.runAction(action);
    }
  });

  if (quitting) {
    return (
      <Box padding={1}>
        <Text color="yellow">Shutting down tunnels…</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column">
      <Box height={panelRows}>
        <TunnelList
          tunnels={tunnels}
          selected={selected}
          editing={editing}
          editBuffer={editBuffer}
          width={listWidth}
          maxRows={logRows}
          focused={focus === 'list'}
        />
        <LogPanel
          tunnel={current}
          lines={window}
          follow={follow}
          focused={focus === 'log'}
          search={{ mode: searchMode, query: searchQuery, matchIndex, matchCount: matches.length }}
          dimHex={timestampGray(theme)}
        />
      </Box>
      <StatusBar
        focus={focus}
        editing={editing}
        searchMode={searchMode}
        actions={liveActions}
        toast={toast}
      />
    </Box>
  );
}

/** Subset of Ink's key state used by the log-workspace handler. */
type KeyState = {
  escape: boolean;
  return: boolean;
  ctrl: boolean;
  upArrow: boolean;
  downArrow: boolean;
  leftArrow: boolean;
  pageUp: boolean;
  pageDown: boolean;
};

function compileRegex(query: string): RegExp | null {
  if (!query) return null;
  try {
    return new RegExp(query, 'i');
  } catch {
    return null;
  }
}

function matchIndices(lines: { text: string }[], re: RegExp): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    if (re.test(l.text)) out.push(i);
  });
  return out;
}

/**
 * Width of the left list: wide enough for the longest name (+ glyph, port,
 * border/padding), but never more than half the terminal so the log keeps room.
 * Names longer than the cap are truncated by the list itself.
 */
function computeListWidth(tunnels: { name: string }[], columns: number): number {
  const longest = tunnels.reduce((m, t) => Math.max(m, t.name.length), 0);
  const desired = longest + 13; // glyph(2) + " :65535"(7) + border+padding(4)
  const cap = Math.max(24, Math.floor(columns * 0.5));
  return Math.min(Math.max(24, desired), cap);
}

function StatusBar({
  focus,
  editing,
  searchMode,
  actions,
  toast,
}: {
  focus: Focus;
  editing: boolean;
  searchMode: SearchMode;
  actions: Action[];
  toast?: string;
}) {
  const text = hints(focus, editing, searchMode, actions);
  return (
    <Box paddingX={1}>
      <Text color={toast ? 'yellow' : 'gray'} wrap="truncate-end">
        {toast ?? text}
      </Text>
    </Box>
  );
}

function hints(focus: Focus, editing: boolean, searchMode: SearchMode, actions: Action[]): string {
  if (editing) return 'type port · enter confirm · esc cancel';
  if (searchMode === 'input') return 'type to filter · enter lock · esc clear';
  if (focus === 'log') {
    return 'jk/↑↓ scroll · PgUp/PgDn page · g/G top/bottom · f follow · / search · n/N match · h/←/esc list';
  }
  const base =
    '↑↓/jk move · s start/stop · r restart · e port · a all · x stop all · tab/→ log · q quit';
  const actionHints = actions.map((a) => `${a.key} ${a.label}`).join(' · ');
  return actionHints ? `${base} · ${actionHints}` : base;
}
