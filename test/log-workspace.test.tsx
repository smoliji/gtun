import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import { render } from 'ink-testing-library';
import { App } from '../src/ui/App.js';
import { Tunnel, TunnelManager } from '../src/tunnel.js';
import type { PluginRegistry } from '../src/plugins/index.js';
import type { Plugin, TunnelConfig } from '../src/types.js';

const tick = () => new Promise((r) => setTimeout(r, 60));

// Search highlights matches with inverse ANSI, which splits a word like
// "MATCH-A" mid-string; strip escapes so assertions see the visible text.
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

function registryOf(...plugins: Plugin[]): PluginRegistry {
  const map = new Map(plugins.map((p) => [p.name, p]));
  return { get: (n) => map.get(n), names: () => [...map.keys()], errors: [] };
}

/** Preload a tunnel's log; done before render so no listeners fire. */
function fill(t: Tunnel, texts: string[]): void {
  for (const text of texts) t.note(text);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function waitFor(check: () => boolean, ms = 2000): Promise<void> {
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

test('focus toggles key routing: j/k move the list, Tab hands them to the log', async () => {
  const mgr = new TunnelManager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'beta', port: 6379, command: 'sleep 99' },
  ]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();

  stdin.write('j'); // list focus: move to beta
  await tick();
  assert.match(lastFrame() ?? '', /Log — beta/);

  stdin.write('\t'); // focus the log
  await tick();
  stdin.write('k'); // log focus: scrolls, must NOT change selection
  await tick();
  assert.match(lastFrame() ?? '', /Log — beta/);

  stdin.write('\x1b'); // esc: back to the list
  await tick();
  stdin.write('k'); // list focus again: move to alpha
  await tick();
  assert.match(lastFrame() ?? '', /Log — alpha/);

  unmount();
  mgr.stopAll();
});

test('scrollback windows the 500-line buffer with g/G', async () => {
  const mgr = new TunnelManager([{ name: 'a', port: 5432, command: 'sleep 99' }]);
  const t = mgr.tunnels[0]!;
  fill(
    t,
    Array.from({ length: 60 }, (_, i) => `line-${pad(i)}`),
  );

  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write('\t'); // focus the log
  await tick();

  // Follows the tail by default: newest visible, oldest windowed out.
  assert.ok((lastFrame() ?? '').includes('line-59'), 'tail visible');
  assert.ok(!(lastFrame() ?? '').includes('line-00'), 'head windowed out');

  stdin.write('g'); // top
  await tick();
  assert.ok((lastFrame() ?? '').includes('line-00'), 'head visible after g');
  assert.ok(!(lastFrame() ?? '').includes('line-59'), 'tail windowed out after g');

  stdin.write('G'); // bottom
  await tick();
  assert.ok((lastFrame() ?? '').includes('line-59'), 'tail visible after G');

  unmount();
  mgr.stopAll();
});

test('follow suspends on scroll-up and resumes on G', async () => {
  const mgr = new TunnelManager([{ name: 'a', port: 5432, command: 'sleep 99' }]);
  const t = mgr.tunnels[0]!;
  fill(
    t,
    Array.from({ length: 60 }, (_, i) => `line-${pad(i)}`),
  );

  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write('\t'); // focus the log
  await tick();

  stdin.write('k'); // scroll up -> follow off
  await tick();

  t.note('NEWLINE-XYZ'); // a fresh line arrives while follow is off
  await tick();
  assert.ok(!(lastFrame() ?? '').includes('NEWLINE-XYZ'), 'follow paused: new line not pulled in');

  stdin.write('G'); // re-enable follow
  await tick();
  assert.ok((lastFrame() ?? '').includes('NEWLINE-XYZ'), 'follow resumed: new line visible');

  unmount();
  mgr.stopAll();
});

test('/ filters live and n/N move between matches once locked', async () => {
  const mgr = new TunnelManager([{ name: 'a', port: 5432, command: 'sleep 99' }]);
  const t = mgr.tunnels[0]!;
  fill(
    t,
    Array.from({ length: 50 }, (_, i) =>
      i === 2 ? 'MATCH-A' : i === 47 ? 'MATCH-B' : `noise-${pad(i)}`,
    ),
  );

  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write('\t'); // focus the log
  await tick();

  stdin.write('/');
  await tick();
  stdin.write('MATCH');
  await tick();

  // Live filter: only matching lines remain.
  assert.ok(strip(lastFrame() ?? '').includes('MATCH-A'), 'match A shown while filtering');
  assert.ok(strip(lastFrame() ?? '').includes('MATCH-B'), 'match B shown while filtering');
  assert.ok(!strip(lastFrame() ?? '').includes('noise-01'), 'non-matching lines filtered out');

  stdin.write('\r'); // lock -> centers on the first match
  await tick();
  assert.ok(strip(lastFrame() ?? '').includes('MATCH-A'), 'first match centered');
  assert.ok(!strip(lastFrame() ?? '').includes('MATCH-B'), 'far match off-screen');

  stdin.write('n'); // jump to the next match
  await tick();
  assert.ok(strip(lastFrame() ?? '').includes('MATCH-B'), 'next match centered');
  assert.ok(!strip(lastFrame() ?? '').includes('MATCH-A'), 'previous match off-screen');

  stdin.write('N'); // back to the first
  await tick();
  assert.ok(strip(lastFrame() ?? '').includes('MATCH-A'), 'previous match centered again');

  unmount();
  mgr.stopAll();
});

test('a string action runs via sh and echoes the command into the log', async () => {
  const out = join(tmpdir(), `gtun-action-${process.pid}-${Date.now()}.txt`);
  const plugin: Plugin = {
    name: 'act',
    command: () => 'sleep 99',
    actions: [{ key: 'y', label: 'write', run: () => `printf done > ${out}` }],
  };
  const cfg: TunnelConfig = { name: 'a', port: 5432, plugin: 'act' };
  const mgr = new TunnelManager([cfg], registryOf(plugin));
  const t = mgr.tunnels[0]!;

  const { stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  stdin.write('y'); // fire the action from the list
  await tick();

  assert.ok(t.log.some((l) => l.text === `$ printf done > ${out}`), 'command echoed into the log');
  await waitFor(() => existsSync(out));
  assert.equal(readFileSync(out, 'utf8'), 'done');

  unmount();
  mgr.stopAll();
});

test('an action key that collides with a reserved key is dropped and warned', async () => {
  const out = join(tmpdir(), `gtun-collide-${process.pid}-${Date.now()}.txt`);
  const plugin: Plugin = {
    name: 'col',
    command: () => 'sleep 99',
    actions: [{ key: 's', label: 'bad', run: () => `printf x > ${out}` }],
  };
  const cfg: TunnelConfig = { name: 'a', port: 5432, plugin: 'col' };
  const mgr = new TunnelManager([cfg], registryOf(plugin));
  const t = mgr.tunnels[0]!;

  const { unmount, stdin } = render(<App manager={mgr} />);
  await tick();

  assert.ok(
    t.log.some((l) => l.text.includes('ignored: reserved')),
    'a reserved-key collision is warned once',
  );

  stdin.write('s'); // reserved: starts the tunnel, must not run the action
  await tick();
  assert.equal(t.status, 'connecting');
  assert.ok(!existsSync(out), 'the colliding action never ran');

  unmount();
  mgr.stopAll();
  await tick();
});

test('left/right arrows switch focus between the list and the log', async () => {
  const mgr = new TunnelManager([{ name: 'alpha', port: 5432, command: 'sleep 99' }]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  assert.match(lastFrame() ?? '', /tab\/→ log/);

  stdin.write('[C'); // right arrow -> log focus
  await tick();
  assert.match(lastFrame() ?? '', /h\/←\/esc list/);

  stdin.write('[D'); // left arrow -> back to the list
  await tick();
  assert.match(lastFrame() ?? '', /tab\/→ log/);

  unmount();
  mgr.stopAll();
  await tick();
});
