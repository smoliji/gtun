import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../src/ui/App.js';
import { TunnelManager } from '../src/tunnel.js';
import { parseMouseEvents } from '../src/ui/mouse.js';

const tick = () => new Promise((r) => setTimeout(r, 60));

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
  const mgr = new TunnelManager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'beta', port: 6379, command: 'sleep 99' },
  ]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  assert.match(lastFrame() ?? '', /Log — alpha/);

  // Rows: border(1), title(2), margin(3) -> first tunnel at 4, beta at 5.
  stdin.write('\x1b[<0;5;5M');
  await tick();
  assert.match(lastFrame() ?? '', /Log — beta/);

  unmount();
  mgr.stopAll();
  await tick();
});

test('clicking the log panel focuses it, clicking the list focuses back', async () => {
  const mgr = new TunnelManager([{ name: 'alpha', port: 5432, command: 'sleep 99' }]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('\x1b[<0;60;3M'); // right of the list (width 24 here)
  await tick();
  assert.match(lastFrame() ?? '', /h\/←\/esc list/);

  stdin.write('\x1b[<0;5;4M'); // back into the list
  await tick();
  assert.match(lastFrame() ?? '', /tab\/→ log/);

  unmount();
  mgr.stopAll();
  await tick();
});

test('double-clicking a tunnel starts it', async () => {
  const mgr = new TunnelManager([{ name: 'alpha', port: 5432, command: 'sleep 99' }]);
  const { stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  const t = mgr.tunnels[0]!;
  assert.equal(t.status, 'off');

  stdin.write('\x1b[<0;5;4M'); // first click selects
  stdin.write('\x1b[<0;5;4M'); // second click within 400ms toggles start
  await tick();
  assert.equal(t.status, 'connecting');

  unmount();
  mgr.stopAll();
  await tick();
});

test('a mouse report never leaks into key handling', async () => {
  const mgr = new TunnelManager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'beta', port: 6379, command: 'sleep 99' },
  ]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  // 'x' inside the payload must not stop tunnels; 'j' must not move selection.
  stdin.write('\x1b[<0;2;2M');
  await tick();
  assert.match(lastFrame() ?? '', /Log — alpha/);
  assert.ok(mgr.tunnels.every((t) => t.status === 'off'));

  unmount();
  mgr.stopAll();
  await tick();
});
