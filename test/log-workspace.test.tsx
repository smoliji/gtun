import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from 'ink-testing-library';
import { App } from '../src/ui/App.js';
import { Tunnel, TunnelManager } from '../src/tunnel.js';
import { validate } from '../src/config.js';
import type { PluginRegistry } from '../src/plugins/index.js';
import type { Plugin } from '../src/types.js';

const tick = () => new Promise((r) => setTimeout(r, 60));

// Search highlights matches with inverse ANSI, which splits a word like
// "MATCH-A" mid-string; strip escapes so assertions see the visible text.
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

const RIGHT = '\x1b[C';
const LEFT = '\x1b[D';
const ESC = '\x1b';
const PAGE_UP = '\x1b[5~';
const PAGE_DOWN = '\x1b[6~';

function registryOf(...plugins: Plugin[]): PluginRegistry {
  const map = new Map(plugins.map((p) => [p.name, p]));
  return { get: (n) => map.get(n), names: () => [...map.keys()], errors: [] };
}

function manager(tunnels: object[], registry?: PluginRegistry): TunnelManager {
  return new TunnelManager(validate({ tunnels }, registry).tunnels, registry);
}

/** Preload a tunnel's log; done before render so no listeners fire. */
function fill(t: Tunnel, texts: string[]): void {
  for (const text of texts) t.note(text);
}

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line-${String(i).padStart(2, '0')}`);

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

/** One tunnel with 60 log lines, rendered with the log focused. */
async function logged(lines = numbered(60)) {
  const mgr = manager([{ name: 'a', port: 5432, command: 'sleep 99' }]);
  const t = mgr.tunnels[0]!;
  fill(t, lines);
  const r = render(<App manager={mgr} />);
  await tick();
  r.stdin.write('\t'); // params
  await tick();
  r.stdin.write('\t'); // log
  await tick();
  const frame = () => strip(r.lastFrame() ?? '');
  return { ...r, mgr, t, frame };
}

test('focus routes keys: j/k move the list, tab tabs through params to the log where they scroll', async () => {
  const mgr = manager([
    { name: 'alpha', port: 5432, command: 'sleep 99' },
    { name: 'beta', port: 6379, command: 'sleep 99' },
  ]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  const frame = () => strip(lastFrame() ?? '');
  await tick();

  stdin.write('j');
  await tick();
  assert.match(frame(), /╭─ beta /);

  stdin.write('\t');
  await tick();
  assert.match(frame(), /enter edit/, 'tab enters the params');
  stdin.write('\t');
  await tick();
  assert.match(frame(), /↑↓ scroll/, 'tab again goes on to the log');

  stdin.write('k'); // log focus: scrolls, must NOT change selection
  await tick();
  assert.match(frame(), /╭─ beta /);

  stdin.write(ESC);
  await tick();
  stdin.write('k');
  await tick();
  assert.match(frame(), /╭─ alpha /);

  unmount();
  mgr.stopAll();
});

test('→ enters the params, ← leaves them; ← leaves the log too', async () => {
  const mgr = manager([{ name: 'alpha', port: 5432, command: 'sleep 99' }]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  const frame = () => strip(lastFrame() ?? '');
  await tick();
  assert.match(frame(), /→ params/);

  stdin.write(RIGHT);
  await tick();
  assert.match(frame(), /enter edit\s+← esc list/);
  assert.match(frame(), /─ params ─╮/);

  stdin.write(LEFT);
  await tick();
  assert.match(frame(), /→ params/);

  stdin.write(RIGHT);
  await tick();
  stdin.write('\t');
  await tick();
  assert.match(frame(), /↑↓ scroll/);
  stdin.write(LEFT);
  await tick();
  assert.match(frame(), /→ params/);

  unmount();
  mgr.stopAll();
});

test('a tunnel without params goes from the list straight to the log', async () => {
  const mgr = manager([{ name: 'bare', command: 'sleep 99' }]);
  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  const frame = () => strip(lastFrame() ?? '');
  await tick();
  assert.match(frame(), /tab log/);

  stdin.write(RIGHT);
  await tick();
  assert.match(frame(), /↑↓ scroll/);

  unmount();
  mgr.stopAll();
});

test('scrollback windows the buffer with g/G', async () => {
  const { frame, stdin, unmount, mgr } = await logged();

  // Follows the tail by default: newest visible, oldest windowed out.
  assert.ok(frame().includes('line-59'), 'tail visible');
  assert.ok(!frame().includes('line-00'), 'head windowed out');

  stdin.write('g');
  await tick();
  assert.ok(frame().includes('line-00'), 'head visible after g');
  assert.ok(!frame().includes('line-59'), 'tail windowed out after g');

  stdin.write('G');
  await tick();
  assert.ok(frame().includes('line-59'), 'tail visible after G');

  unmount();
  mgr.stopAll();
});

test('PgUp and PgDn move a page', async () => {
  const { frame, stdin, unmount, mgr } = await logged();

  stdin.write(PAGE_UP);
  await tick();
  assert.ok(!frame().includes('line-59'), 'tail paged out');
  assert.ok(frame().includes('line-44'), 'previous page shown');
  assert.match(frame(), /⏸ paused/);

  stdin.write(PAGE_DOWN);
  await tick();
  assert.ok(frame().includes('line-59'), 'back at the tail');
  assert.match(frame(), /▶ following/);

  unmount();
  mgr.stopAll();
});

test('follow suspends on scroll-up and resumes on f or G', async () => {
  const { frame, stdin, unmount, mgr, t } = await logged();
  assert.match(frame(), /▶ following/);

  stdin.write('k');
  await tick();
  assert.match(frame(), /⏸ paused/);

  t.note('NEWLINE-XYZ');
  await tick();
  assert.ok(!frame().includes('NEWLINE-XYZ'), 'follow paused: new line not pulled in');

  stdin.write('f');
  await tick();
  assert.ok(frame().includes('NEWLINE-XYZ'), 'f resumed following');

  stdin.write('k');
  await tick();
  t.note('SECOND-XYZ');
  await tick();
  assert.ok(!frame().includes('SECOND-XYZ'));
  stdin.write('G');
  await tick();
  assert.ok(frame().includes('SECOND-XYZ'), 'G resumed following');

  unmount();
  mgr.stopAll();
});

test('/ filters live, enter keeps the filter, esc clears it', async () => {
  const lines = Array.from({ length: 50 }, (_, i) => (i === 2 ? 'MATCH-A' : i === 47 ? 'MATCH-B' : `noise-${i}`));
  const { frame, stdin, unmount, mgr } = await logged(lines);

  stdin.write('/');
  await tick();
  assert.match(frame(), /type to filter/);
  stdin.write('MATCH');
  await tick();
  assert.ok(frame().includes('MATCH-A'), 'match A shown while filtering');
  assert.ok(frame().includes('MATCH-B'), 'match B shown while filtering');
  assert.ok(!frame().includes('noise-49'), 'non-matching lines filtered out');
  assert.match(frame(), /\/MATCH▏\s+2 lines/);

  stdin.write('\r');
  await tick();
  assert.ok(frame().includes('MATCH-A'), 'filter kept');
  assert.ok(!frame().includes('noise-49'));
  assert.match(frame(), /\/MATCH\s+2 lines/);
  assert.match(frame(), /↑↓ scroll/, 'keys go back to the log');

  stdin.write(ESC);
  await tick();
  assert.ok(frame().includes('noise-49'), 'filter cleared');
  assert.doesNotMatch(frame(), /\/MATCH/);
  assert.match(frame(), /↑↓ scroll/, 'the first esc only clears the filter');

  stdin.write(ESC);
  await tick();
  assert.match(frame(), /→ params/);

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
  const mgr = manager([{ name: 'a', port: 5432, plugin: 'act' }], registryOf(plugin));
  const t = mgr.tunnels[0]!;

  const { lastFrame, stdin, unmount } = render(<App manager={mgr} />);
  await tick();
  assert.match(strip(lastFrame() ?? ''), /y write/, 'the action is offered in the footer');
  stdin.write('y');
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
  const mgr = manager([{ name: 'a', port: 5432, plugin: 'col' }], registryOf(plugin));
  const t = mgr.tunnels[0]!;

  const { unmount, stdin } = render(<App manager={mgr} />);
  await tick();

  assert.equal(
    t.log.filter((l) => l.text.includes('action key "s" (bad) ignored: reserved')).length,
    1,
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
