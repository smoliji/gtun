interface Screen {
  columns?: number;
  rows?: number;
  write(chunk: string): boolean;
  on(event: 'resize', listener: () => void): unknown;
  off(event: 'resize', listener: () => void): unknown;
}

/**
 * Ink erases its previous frame by line count, but a terminal that reflows on
 * resize has already rewrapped those lines into more rows, so remnants stay
 * above the new frame and the frame drifts down. The TUI owns the whole
 * alternate screen, so wipe it and let Ink repaint from the top. Register this
 * before Ink's render() so it runs ahead of Ink's own resize repaint.
 */
export function wipeOnResize(stdout: Screen): () => void {
  let size = `${stdout.columns}x${stdout.rows}`;
  const onResize = () => {
    const next = `${stdout.columns}x${stdout.rows}`;
    if (next === size) return;
    size = next;
    stdout.write('\x1b[2J\x1b[H');
  };
  stdout.on('resize', onResize);
  return () => {
    stdout.off('resize', onResize);
  };
}
