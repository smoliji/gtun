/** Terminal background theme, detected by querying the background color. */
export type Theme = 'light' | 'dark';

// Muted grays tuned per background: pushed toward the background color so the
// timestamp recedes while staying readable. The fallback sits in the middle,
// for terminals that never answer the query.
const GRAY_LIGHT = '#b2b2b2';
const GRAY_DARK = '#6e6e6e';
const GRAY_FALLBACK = '#8a8a8a';

export function timestampGray(theme: Theme | null): string {
  if (theme === 'light') return GRAY_LIGHT;
  if (theme === 'dark') return GRAY_DARK;
  return GRAY_FALLBACK;
}

/**
 * Parse an OSC 11 reply like `\x1b]11;rgb:ffff/ffff/ffff\x1b\\` into a theme.
 * Components come in 4/8/12/16-bit hex; the leading digits carry the magnitude.
 */
export function themeFromOsc11(reply: string): Theme | null {
  const m = /\]11;rgb:([0-9a-fA-F]+)\/([0-9a-fA-F]+)\/([0-9a-fA-F]+)/.exec(reply);
  if (!m) return null;
  const toByte = (h: string) => (h.length === 1 ? parseInt(h, 16) * 17 : parseInt(h.slice(0, 2), 16));
  const [r, g, b] = [toByte(m[1]!), toByte(m[2]!), toByte(m[3]!)];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 127 ? 'light' : 'dark';
}

/**
 * Ask the terminal for its background color (OSC 11) and classify it. Resolves
 * null when stdio is not a TTY or the terminal doesn't answer in time (e.g.
 * tmux without passthrough). Runs before Ink render; restores stdin state.
 */
export function detectTheme(timeoutMs = 150): Promise<Theme | null> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY) return Promise.resolve(null);

  return new Promise((resolve) => {
    const wasRaw = stdin.isRaw;
    let buffer = '';

    const finish = (theme: Theme | null) => {
      clearTimeout(timer);
      stdin.off('data', onData);
      if (!wasRaw) stdin.setRawMode(false);
      resolve(theme);
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const theme = themeFromOsc11(buffer);
      if (theme) finish(theme);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
    stdout.write('\x1b]11;?\x1b\\');
  });
}
