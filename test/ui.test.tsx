import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { App } from '../src/ui/App.js';
import { TunnelManager } from '../src/tunnel.js';
import { validate } from '../src/config.js';

const here = dirname(fileURLToPath(import.meta.url));
const fake = join(here, 'fake-tunnel.cjs');
const ready = (name: string, port: number) => ({
  name, port, command: `node ${fake} ready`, readyPattern: 'Listening on port',
});

const manager = (tunnels: object[]) => new TunnelManager(validate({ tunnels }).tunnels);

const tick = () => new Promise((r) => setTimeout(r, 60));

// Ink colors rows with ANSI escapes; strip them so we measure display width,
// not raw code points (escape sequences differ per row and would skew the count).
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const widths = (frame: string) =>
  strip(frame)
    .split('\n')
    .filter((l) => l.includes('│'))
    .map((l) => [...l].length);

function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > ms) {
        clearInterval(timer);
        reject(new Error('timeout'));
      }
    }, 20);
  });
}

const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const DOWN = '\x1b[B';
const ESC = '\x1b';

test('a long tunnel name is truncated, not wrapped, and the port stays on its row', async () => {
  const longName = 'analytics-postgres-replica-eu-west-1-very-long-overflowing-name';
  const mgr = manager([
    { name: longName, port: 5432, command: 'sleep 99' },
    { name: 'short', port: 6379, command: 'sleep 99' },
  ]);
  const { lastFrame, unmount } = render(<App manager={mgr} />);
  await tick();
  const frame = strip(lastFrame() ?? '');

  // Every bordered row has the same display width => nothing wrapped onto a new line.
  const w = widths(frame);
  assert.equal(new Set(w).size, 1, `rows have inconsistent widths: ${w}`);
  const lines = frame.split('\n');
  const row = lines.find((l) => l.startsWith('│') && l.includes('…'));
  assert.ok(row, 'expected an ellipsis from truncation');
  assert.ok(!frame.includes(longName), 'long name should not appear in full');
  assert.match(row, /:5432/, 'the primary value stays on the truncated row');
  // The detail title is the long name too; it is cut so the frame still closes.
  assert.match(lines[1]!, /─╮$/);
  assert.equal([...lines[1]!].length, w[0]);

  unmount();
  mgr.stopAll();
});

test('renders the header counts, both panels and the key hints', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 6379)]);
  const { lastFrame, unmount } = render(<App manager={mgr} />);
  await tick();
  const frame = strip(lastFrame() ?? '');
  assert.match(frame, /gtun\s+○ 2 off/);
  assert.match(frame, /TUNNELS/);
  assert.match(frame, /╭─ alpha /, 'detail panel shows the selected tunnel');
  assert.match(frame, /alpha\s+:5432\s+off/);
  assert.match(frame, /beta\s+:6379\s+off/);
  assert.match(frame, /will run/);
  assert.match(frame, /enter start/);
  assert.match(frame, /→ params/);
  unmount();
  mgr.stopAll();
});

test('group headers appear only once a tunnel has a non-default group', async () => {
  const flat = manager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'beta', port: 6379, command: 'sleep 99' },
  ]);
  const a = render(<App manager={flat} />);
  await tick();
  assert.doesNotMatch(strip(a.lastFrame() ?? ''), /│\s+default\s+│/);
  a.unmount();

  const grouped = manager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'prod-db', port: 6379, command: 'sleep 99', group: 'prod' },
  ]);
  const b = render(<App manager={grouped} />);
  await tick();
  const frame = strip(b.lastFrame() ?? '');
  assert.match(frame, /│\s+default\s+│/);
  assert.match(frame, /│\s+prod\s+│/);
  // Inside its group the name drops the group prefix.
  assert.match(frame, /○ db\s+:6379/);
  b.unmount();
});

test('pressing s starts the selected tunnel and the detail panel shows its log', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 6379)]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('s');
  await waitFor(() => mgr.tunnels[0]!.status === 'up');
  await tick();

  const frame = strip(lastFrame() ?? '');
  assert.match(frame, /╭─ alpha /);
  assert.match(frame, /● up/);
  assert.match(frame, /── log/);
  assert.match(frame, /Listening on port 5432/);
  assert.match(frame, /● 1 up/);

  unmount();
  mgr.stopAll();
  await tick();
});

test('vim "j" navigates down and "k" back up', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 6379)]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write('j');
  await tick();
  assert.match(lastFrame() ?? '', /╭─ beta /);
  stdin.write('k');
  await tick();
  assert.match(lastFrame() ?? '', /╭─ alpha /);
  unmount();
  mgr.stopAll();
});

test('arrow navigation moves the detail panel to the other tunnel', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 6379)]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write(DOWN);
  await tick();
  assert.match(lastFrame() ?? '', /╭─ beta /);
  unmount();
  mgr.stopAll();
});

test('the param panel edits a port: → browses, enter opens, typing replaces, enter applies', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 6379)]);
  const t = mgr.tunnels[0]!;
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(RIGHT);
  await tick();
  assert.match(strip(lastFrame() ?? ''), /enter edit/, 'browsing the params');

  stdin.write('\r');
  await tick();
  assert.match(strip(lastFrame() ?? ''), /enter apply/, 'the field is open');

  stdin.write('7777');
  await tick();
  assert.match(strip(lastFrame() ?? ''), /Port\s+7777▏/);
  assert.equal(t.port, 5432, 'nothing applied while typing');

  stdin.write('\r');
  await tick();
  const frame = strip(lastFrame() ?? '');
  assert.equal(t.port, 7777);
  assert.equal(t.params.find((p) => p.name === 'port')!.value, 7777);
  assert.match(frame, /alpha\s+:7777\*/, 'the list marks the edited tunnel');
  assert.match(frame, /Port\s+7777 \*\s+default 5432/);
  assert.match(frame, /enter edit/, 'back to browsing after apply');

  stdin.write(LEFT);
  await tick();
  assert.match(strip(lastFrame() ?? ''), /→ params/, '← returns to the list');

  unmount();
  mgr.stopAll();
});

test('esc cancels an open field, a second esc leaves the params', async () => {
  const mgr = manager([ready('alpha', 5432)]);
  const t = mgr.tunnels[0]!;
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(RIGHT);
  await tick();
  stdin.write('\r');
  await tick();
  stdin.write('9999');
  await tick();
  stdin.write(ESC);
  await tick();
  let frame = strip(lastFrame() ?? '');
  assert.equal(t.port, 5432);
  assert.equal(t.params[0]!.value, undefined);
  assert.match(frame, /enter edit/, 'esc closes the field but keeps browsing');
  assert.doesNotMatch(frame, /9999/);

  stdin.write(ESC);
  await tick();
  frame = strip(lastFrame() ?? '');
  assert.match(frame, /→ params/);
  assert.doesNotMatch(frame, /\*/);

  unmount();
  mgr.stopAll();
});

test('starting a tunnel on a held port shows a toast, S stops the holder and starts it', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 5432)]);
  const alpha = mgr.get('alpha');
  const beta = mgr.get('beta');
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('s');
  await waitFor(() => alpha.status === 'up');
  stdin.write('j');
  await tick();
  stdin.write('s');
  await tick();
  let frame = strip(lastFrame() ?? '');
  assert.match(frame, /:5432 is used by alpha\s+S force: stop alpha, start beta/);
  assert.equal(beta.status, 'error');
  assert.match(frame, /port held/);

  stdin.write('S');
  await waitFor(() => alpha.status === 'off' && beta.running);
  await tick();
  frame = strip(lastFrame() ?? '');
  assert.ok(beta.log.some((l) => l.text.includes('force: stopping alpha')));
  assert.doesNotMatch(frame, /is used by alpha\s+S force/, 'the next key dismissed the refusal toast');

  unmount();
  mgr.stopAll();
  await waitFor(() => mgr.allStopped());
});

test('a starts every free tunnel and reports the ones skipped for a port clash', async () => {
  const mgr = manager([ready('alpha', 5432), ready('beta', 5432), ready('gamma', 6379)]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('a');
  await tick();
  assert.match(strip(lastFrame() ?? ''), /started 2, skipped beta \(port used\)/);
  assert.deepEqual(mgr.tunnels.map((t) => t.running), [true, false, true]);

  stdin.write('x');
  await waitFor(() => mgr.allStopped());
  unmount();
});

test('? opens the help card and esc closes it', async () => {
  const mgr = manager([ready('alpha', 5432)]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('?');
  await tick();
  let frame = strip(lastFrame() ?? '');
  assert.match(frame, /╭─ gtun .* keys ─╮/);
  assert.match(frame, /── list/);
  assert.match(frame, /force start: stop whoever holds the port/);
  assert.match(frame, /esc close/);

  stdin.write('s'); // keys other than esc/?/q do nothing while help is open
  await tick();
  assert.equal(mgr.tunnels[0]!.status, 'off');

  stdin.write(ESC);
  await tick();
  frame = strip(lastFrame() ?? '');
  assert.match(frame, /╭─ alpha /);
  assert.match(frame, /enter start/);

  unmount();
  mgr.stopAll();
});

test('c opens the config file and says so', async () => {
  const opened: string[] = [];
  const manager = new TunnelManager(validate({ tunnels: [{ name: 'a', command: 'true' }] }).tunnels);
  const app = render(<App manager={manager} configPath="~/gtun.yaml" configFile="/home/me/gtun.yaml" open={(path) => opened.push(path)} />);
  await new Promise((r) => setTimeout(r, 50));
  app.stdin.write('c');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(opened, ['/home/me/gtun.yaml']);
  assert.match(app.lastFrame() ?? '', /opening ~\/gtun\.yaml/);
  app.unmount();
});

test('plugins that failed to load show as an error toast on start', async () => {
  const mgr = manager([{ name: 'alpha', command: 'sleep 99' }]);
  const { lastFrame, unmount } = render(<App manager={mgr} pluginErrors={[{ source: 'kube.mjs', message: 'kaboom' }]} />);
  await tick();
  assert.match(strip(lastFrame() ?? ''), /plugin kube\.mjs not loaded: kaboom/);
  unmount();
  mgr.shutdown();
});
