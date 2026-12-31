import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { render } from 'ink-testing-library';
import { App } from '../src/ui/App.js';
import { TunnelManager } from '../src/tunnel.js';
import { validate } from '../src/config.js';
import { parseMouseEvents } from '../src/ui/mouse.js';

const tick = () => new Promise((r) => setTimeout(r, 60));
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const manager = (tunnels: object[]) => new TunnelManager(validate({ tunnels }).tunnels);
const two = () => manager([
  { name: 'alpha', port: 5432, command: 'sleep 99' },
  { name: 'beta', port: 6379, command: 'sleep 99' },
]);

// Screen rows (1-based): header 1, panel border 2, first list row 3. The list is
// about 30 columns wide here, so x=5 is in the list and x=60 in the detail panel.
const click = (x: number, y: number) => `\x1b[<0;${x};${y}M`;
const wheel = (down: boolean, x: number, y: number) => `\x1b[<${down ? 65 : 64};${x};${y}M`;

test('parseMouseEvents decodes SGR press, release and wheel', () => {
  assert.deepEqual(parseMouseEvents('\x1b[<0;12;4M'), [
    { button: 0, x: 12, y: 4, type: 'press' },
  ]);
  assert.deepEqual(parseMouseEvents('\x1b[<0;12;4m'), [
    { button: 0, x: 12, y: 4, type: 'release' },
  ]);
  assert.deepEqual(parseMouseEvents('\x1b[<64;3;9M\x1b[<65;3;9M'), [
    { button: 64, x: 3, y: 9, type: 'press' },
    { button: 65, x: 3, y: 9, type: 'press' },
  ]);
});

test('parseMouseEvents ignores non-mouse input', () => {
  assert.deepEqual(parseMouseEvents('j'), []);
  assert.deepEqual(parseMouseEvents('\x1b[A'), []); // plain arrow key
  assert.deepEqual(parseMouseEvents(''), []);
});

test('clicking a list row selects that tunnel', async () => {
  const mgr = two();
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  assert.match(lastFrame() ?? '', /╭─ alpha /);

  stdin.write(click(5, 4));
  await tick();
  assert.match(lastFrame() ?? '', /╭─ beta /);

  unmount();
  mgr.stopAll();
});

test('clicking the detail panel focuses the log, clicking the list focuses back', async () => {
  const mgr = two();
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(click(60, 12)); // below the parameter rows
  await tick();
  assert.match(strip(lastFrame() ?? ''), /↑↓ scroll/);

  stdin.write(click(5, 3));
  await tick();
  assert.match(strip(lastFrame() ?? ''), /→ params/);

  unmount();
  mgr.stopAll();
});

test('a click on a param row selects it, a second click on it opens it', async () => {
  const mgr = two();
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  // The off card puts a blank row between the status line (3) and the params (5).
  stdin.write(click(60, 5));
  await tick();
  assert.match(strip(lastFrame() ?? ''), /enter edit/);

  // The edit form drops that blank row, so the active row is now on 4.
  stdin.write(click(60, 4));
  await tick();
  assert.match(strip(lastFrame() ?? ''), /enter apply/);

  unmount();
  mgr.stopAll();
});

test('double-clicking a tunnel starts it, two slow clicks do not', async () => {
  const mgr = two();
  const t = mgr.tunnels[0]!;
  const { stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(click(5, 3));
  await new Promise((r) => setTimeout(r, 550));
  stdin.write(click(5, 3));
  await tick();
  assert.equal(t.status, 'off');

  stdin.write(click(5, 3));
  await tick();
  assert.equal(t.status, 'connecting', 'the third click came within 500 ms of the second');

  unmount();
  mgr.stopAll();
  await tick();
});

test('the wheel moves the list selection over the list and scrolls the log over the detail', async () => {
  const mgr = two();
  for (let i = 0; i < 60; i++) mgr.tunnels[0]!.note(`line-${i}`);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(wheel(true, 5, 3));
  await tick();
  assert.match(lastFrame() ?? '', /╭─ beta /);
  stdin.write(wheel(false, 5, 3));
  await tick();
  assert.match(lastFrame() ?? '', /╭─ alpha /);

  assert.match(strip(lastFrame() ?? ''), /line-59/);
  stdin.write(wheel(false, 60, 10));
  await tick();
  const frame = strip(lastFrame() ?? '');
  assert.match(frame, /⏸ paused/);
  assert.doesNotMatch(frame, /line-59/);

  unmount();
  mgr.stopAll();
});

test('a mouse report never leaks into key handling', async () => {
  const mgr = two();
  const t = mgr.tunnels[0]!;
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write(click(2, 1)); // the header: no target
  await tick();
  assert.match(lastFrame() ?? '', /╭─ alpha /);
  assert.ok(mgr.tunnels.every((x) => x.status === 'off'));

  // An open port field takes digits; the report's digits must not reach it.
  stdin.write('\x1b[C');
  await tick();
  stdin.write('\r');
  await tick();
  stdin.write(click(2, 1));
  await tick();
  assert.match(strip(lastFrame() ?? ''), /Port\s+5432\s/);
  stdin.write('\r');
  await tick();
  assert.equal(t.port, 5432);

  // The log search takes any printable text, so a leaked report would show up in the query.
  t.note('a line, so the log and its search row are shown');
  stdin.write('\t');
  await tick();
  stdin.write('/');
  await tick();
  stdin.write(click(60, 10));
  await tick();
  assert.match(strip(lastFrame() ?? ''), /\/▏/);
  assert.doesNotMatch(strip(lastFrame() ?? ''), /<0;/);

  unmount();
  mgr.stopAll();
});
