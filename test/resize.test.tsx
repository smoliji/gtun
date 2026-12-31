import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink-testing-library';
import { wipeOnResize } from '../src/ui/resize.js';
import { App } from '../src/ui/App.js';
import { TunnelManager } from '../src/tunnel.js';
import { validate } from '../src/config.js';

class FakeStdout extends EventEmitter {
  columns = 80;
  rows = 24;
  written: string[] = [];
  write(s: string) {
    this.written.push(s);
    return true;
  }
  resize(columns: number, rows: number) {
    this.columns = columns;
    this.rows = rows;
    this.emit('resize');
  }
}

const WIPE = '\x1b[2J\x1b[H';

test('a resize wipes the whole screen and homes the cursor', () => {
  const out = new FakeStdout();
  const dispose = wipeOnResize(out);
  out.resize(60, 24);
  out.resize(60, 30);
  assert.deepEqual(out.written, [WIPE, WIPE]);
  dispose();
  out.resize(70, 30);
  assert.equal(out.written.length, 2);
});

test('a resize event without a size change leaves the screen alone', () => {
  const out = new FakeStdout();
  wipeOnResize(out);
  out.emit('resize');
  assert.deepEqual(out.written, []);
});

const tick = () => new Promise((r) => setTimeout(r, 60));

/** ink-testing-library's stdout has fixed columns and no rows; give it a size and announce it. */
function resizeTo(stdout: NodeJS.EventEmitter, columns: number, rows: number) {
  Object.defineProperty(stdout, 'columns', { value: columns, configurable: true });
  Object.defineProperty(stdout, 'rows', { value: rows, configurable: true });
  stdout.emit('resize');
}

test('the frame fills the terminal height minus the redraw headroom', async () => {
  const mgr = new TunnelManager(validate({ tunnels: [{ name: 'alpha', port: 5432, command: 'sleep 99' }] }).tunnels);
  const { lastFrame, stdout, unmount } = render(<App manager={mgr} />);
  await tick();
  // ink-testing-library reports no rows, so Ink falls back to 24.
  assert.equal((lastFrame() ?? '').split('\n').length, 22);

  resizeTo(stdout, 100, 30);
  await tick();
  assert.equal((lastFrame() ?? '').split('\n').length, 28);

  unmount();
  mgr.stopAll();
});

test('a terminal below 40x8 gets a notice instead of the frame', async () => {
  const mgr = new TunnelManager(validate({ tunnels: [{ name: 'alpha', port: 5432, command: 'sleep 99' }] }).tunnels);
  const { lastFrame, stdout, unmount } = render(<App manager={mgr} />);
  await tick();

  resizeTo(stdout, 39, 20);
  await tick();
  assert.equal(lastFrame(), 'terminal too small: 39x20, needs 40x8');

  resizeTo(stdout, 100, 24);
  await tick();
  assert.match(lastFrame() ?? '', /TUNNELS/);

  unmount();
  mgr.stopAll();
});
