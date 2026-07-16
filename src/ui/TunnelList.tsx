import React from 'react';
import { Box, Text } from 'ink';
import type { Tunnel } from '../tunnel.js';
import type { TunnelStatus } from '../types.js';

const GLYPH: Record<TunnelStatus, string> = {
  off: '○',
  connecting: '◐',
  up: '●',
  error: '✗',
  done: '✓',
};

const COLOR: Record<TunnelStatus, string> = {
  off: 'gray',
  connecting: 'yellow',
  up: 'green',
  error: 'red',
  done: 'green',
};

interface Props {
  tunnels: Tunnel[];
  selected: number;
  editing: boolean;
  editBuffer: string;
  width: number;
  /** Max tunnel rows to show; the list scrolls to keep the selection visible. */
  maxRows: number;
  focused: boolean;
}

/** First visible index of the windowed list, anchored to keep the selection in view. */
export function listWindowStart(selected: number, maxRows: number, total: number): number {
  return Math.min(Math.max(0, selected - maxRows + 1), Math.max(0, total - maxRows));
}

export function TunnelList({
  tunnels,
  selected,
  editing,
  editBuffer,
  width,
  maxRows,
  focused,
}: Props) {
  // Window the list so it never outgrows the terminal (which would re-introduce
  // the redraw cascade).
  const start = listWindowStart(selected, maxRows, tunnels.length);
  const window = tunnels.slice(start, start + maxRows);

  return (
    <Box
      flexDirection="column"
      width={width}
      borderStyle="round"
      borderColor={focused ? 'cyan' : 'gray'}
      paddingX={1}
      flexShrink={0}
    >
      <Text bold>Tunnels</Text>
      <Box flexDirection="column" marginTop={1}>
        {window.map((t, w) => {
          const i = start + w;
          const active = i === selected;
          const isEditing = active && editing;
          const port = isEditing ? `${editBuffer}_` : String(t.port);
          return (
            <Box key={t.name}>
              <Text color={COLOR[t.status]}>{GLYPH[t.status]} </Text>
              {/* Ink Boxes default to flexShrink:0, so the name needs an explicit
                  shrinking wrapper or a long name overflows and wraps the row. */}
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Text inverse={active} bold={active} wrap="truncate-end">
                  {t.name}
                </Text>
              </Box>
              <Text color={isEditing ? 'cyan' : 'gray'}> :{port}</Text>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
