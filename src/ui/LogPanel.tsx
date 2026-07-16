import React from 'react';
import { Box, Text } from 'ink';
import type { StoredLine, Tunnel } from '../tunnel.js';
import type { LogLine } from '../tunnel.js';
import type { LineAnnotation } from '../types.js';

const STREAM_COLOR: Record<LogLine['stream'], string | undefined> = {
  sys: 'cyan',
  err: 'red',
  out: undefined,
};

const LEVEL_COLOR: Record<NonNullable<LineAnnotation['level']>, string> = {
  ok: 'green',
  warn: 'yellow',
  error: 'red',
  info: 'blue',
};

export interface SearchState {
  mode: 'off' | 'input' | 'locked';
  query: string;
  matchIndex: number;
  matchCount: number;
}

interface Props {
  tunnel?: Tunnel;
  /** Already-windowed lines to render. */
  lines: StoredLine[];
  follow: boolean;
  focused: boolean;
  search: SearchState;
  /** Color for dim-prefix segments (timestamps), tuned to the terminal theme. */
  dimHex?: string;
}

export function LogPanel({ tunnel, lines, follow, focused, search, dimHex = '#8a8a8a' }: Props) {
  const facts = tunnel ? Object.values(tunnel.facts) : [];
  const title = tunnel ? `Log — ${tunnel.name}` : 'Log';
  const header = facts.length ? `${title} · ${facts.join(' · ')}` : title;
  const highlight = search.mode !== 'off' ? search.query : '';

  return (
    <Box
      flexDirection="column"
      flexGrow={1}
      borderStyle="round"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
    >
      <Box>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text bold wrap="truncate-end">
            {header}
          </Text>
        </Box>
        {tunnel && (
          <Box flexShrink={0}>
            {follow ? (
              <Text color="gray"> ▶ following</Text>
            ) : (
              <Text color="yellow"> ⏸ paused</Text>
            )}
          </Box>
        )}
      </Box>

      {search.mode !== 'off' && (
        <Text color="cyan" wrap="truncate-end">
          /{search.query}
          {search.mode === 'input' ? '_' : ''}
          {search.mode === 'locked'
            ? search.matchCount
              ? `  (${search.matchIndex + 1}/${search.matchCount})`
              : '  (no matches)'
            : ''}
        </Text>
      )}

      <Box flexDirection="column" marginTop={1}>
        {lines.length === 0 ? (
          <Text color="gray">no output yet</Text>
        ) : (
          lines.map((l, i) => <LogRow key={i} line={l} highlight={highlight} dimHex={dimHex} />)
        )}
      </Box>
    </Box>
  );
}

function LogRow({
  line,
  highlight,
  dimHex,
}: {
  line: StoredLine;
  highlight: string;
  dimHex: string;
}) {
  const color = line.level ? LEVEL_COLOR[line.level] : STREAM_COLOR[line.stream];
  const segments = segmentize(line.text, highlight, line.dimPrefix ?? 0);
  return (
    <Text wrap="truncate-end">
      {segments.map((s, i) => (
        // A fixed hex gray, not a palette color: 'gray' (bright black) renders
        // near-black on many light themes and the faint attribute alone is
        // often a no-op. The exact shade adapts to the detected theme.
        <Text key={i} color={s.dim ? dimHex : color} dimColor={s.dim} inverse={s.match}>
          {s.text}
        </Text>
      ))}
    </Text>
  );
}

interface Segment {
  text: string;
  match: boolean;
  dim: boolean;
}

/**
 * Search segments further cut at the dim-prefix boundary, so a timestamp
 * prefix renders dim (terminal faint — adapts to light/dark themes) while
 * search highlighting still applies anywhere in the line.
 */
function segmentize(text: string, query: string, dimPrefix: number): Segment[] {
  const out: Segment[] = [];
  let pos = 0;
  for (const seg of split(text, query)) {
    const end = pos + seg.text.length;
    if (pos < dimPrefix && end > dimPrefix) {
      out.push({ text: seg.text.slice(0, dimPrefix - pos), match: seg.match, dim: true });
      out.push({ text: seg.text.slice(dimPrefix - pos), match: seg.match, dim: false });
    } else {
      out.push({ ...seg, dim: end <= dimPrefix && end > pos });
    }
    pos = end;
  }
  return out;
}

/** Split a line into matched / unmatched segments for search highlighting. */
function split(text: string, query: string): { text: string; match: boolean }[] {
  if (!query) return [{ text, match: false }];
  let re: RegExp;
  try {
    re = new RegExp(query, 'ig');
  } catch {
    return [{ text, match: false }];
  }
  const segments: { text: string; match: boolean }[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) segments.push({ text: text.slice(last, m.index), match: false });
    segments.push({ text: m[0], match: true });
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++; // empty match would loop forever
  }
  if (last < text.length) segments.push({ text: text.slice(last), match: false });
  return segments;
}
