/**
 * SGR (1006) mouse reporting: clicks and wheel, no motion tracking. Ink has no
 * mouse support of its own — without enabling reporting the terminal keeps
 * clicks to itself (text selection) and the TUI never sees them.
 */
const ENABLE = '\x1b[?1000h\x1b[?1006h';
const DISABLE = '\x1b[?1006l\x1b[?1000l';

export interface MouseEvent {
  /** 1-based screen column / row. */
  x: number;
  y: number;
  /** 0 left, 1 middle, 2 right (+ modifier bits), 64 wheel up, 65 wheel down. */
  button: number;
  type: 'press' | 'release';
}

export function enableMouseReporting(out: NodeJS.WriteStream = process.stdout): void {
  if (out.isTTY) out.write(ENABLE);
}

export function disableMouseReporting(out: NodeJS.WriteStream = process.stdout): void {
  if (out.isTTY) out.write(DISABLE);
}

const SGR_EVENT = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

/** Extract SGR mouse events from a raw stdin chunk; ignores everything else. */
export function parseMouseEvents(data: string): MouseEvent[] {
  const events: MouseEvent[] = [];
  for (const m of data.matchAll(SGR_EVENT)) {
    events.push({
      button: Number(m[1]),
      x: Number(m[2]),
      y: Number(m[3]),
      type: m[4] === 'M' ? 'press' : 'release',
    });
  }
  return events;
}
