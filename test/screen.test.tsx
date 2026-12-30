import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import React from 'react';
import { render } from 'ink-testing-library';
import { wipeOnResize } from '../src/ui/screen.js';
import { App } from '../src/ui/App.js';
import { TunnelManager } from '../src/tunnel.js';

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

test('the frame fills the terminal height minus the redraw headroom', async () => {
  const mgr = new TunnelManager([{ name: 'alpha', port: 5432, command: 'sleep 99' }]);
  const { lastFrame, unmount } = render(<App manager={mgr} />);
  await new Promise((r) => setTimeout(r, 60));
  // ink-testing-library reports no rows, so Ink falls back to 24.
  assert.equal((lastFrame() ?? '').split('\n').length, 22);
  unmount();
  mgr.stopAll();
});
