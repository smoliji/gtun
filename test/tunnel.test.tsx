import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { TunnelManager } from '../src/tunnel.js';
import type { PluginRegistry } from '../src/plugins/index.js';
import type { Plugin, TunnelConfig } from '../src/types.js';

const here = dirname(fileURLToPath(import.meta.url));
const fake = join(here, 'fake-tunnel.cjs');

function waitFor(check: () => boolean, ms = 4000): Promise<void> {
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

function customCfg(command: string): TunnelConfig {
  return { name: 't', port: 5432, command, readyPattern: 'Listening on port' };
}

test('tunnel goes connecting -> up on ready line, then off on stop', async () => {
  const mgr = new TunnelManager([customCfg(`node ${fake} ready`)]);
  const t = mgr.tunnels[0]!;

  t.start();
  assert.equal(t.status, 'connecting');

  await waitFor(() => t.status === 'up');
  assert.equal(t.status, 'up');
  assert.ok(t.log.some((l) => l.text.includes('Listening on port')));

  t.stop();
  await waitFor(() => t.status === 'off');
  assert.equal(t.status, 'off');
});

test('non-zero exit marks tunnel as error', async () => {
  const mgr = new TunnelManager([customCfg(`node ${fake} crash`)]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'error');
  assert.equal(t.status, 'error');
  assert.match(t.lastError ?? '', /code 2/);
});

test('clean exit (code 0) marks tunnel as done', async () => {
  const mgr = new TunnelManager([customCfg(`node ${fake} done`)]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'done');
  assert.equal(t.status, 'done');
});

test('editing port restarts a running tunnel on the new port', async () => {
  const mgr = new TunnelManager([customCfg(`node ${fake} ready`)]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'up');

  t.setPort(6000);
  assert.equal(t.port, 6000);
  await waitFor(() => t.status === 'up');
  assert.equal(t.status, 'up');

  t.stop();
  await waitFor(() => t.status === 'off');
});

const pipelinePlugin: Plugin = {
  name: 'pipe',
  command: ({ config }) => String(config.cmd),
  onLine(line) {
    if (line.text.startsWith('THROW')) throw new Error('boom');
    if (line.text.startsWith('FACT')) return { level: 'ok', set: { addr: '1.2.3.4' } };
    if (line.text.startsWith('HIDE')) return { hide: true };
    if (line.text.startsWith('REWRITE')) return { text: 'rewritten' };
  },
};

function registryOf(...plugins: Plugin[]): PluginRegistry {
  const map = new Map(plugins.map((p) => [p.name, p]));
  return { get: (n) => map.get(n), names: () => [...map.keys()], errors: [] };
}

test('onLine sets level, rewrites, hides, accumulates facts, and keeps raw on throw', async () => {
  const emit =
    "printf 'FACT here\\nHIDE me\\nREWRITE this\\nTHROW keepme\\nplain\\n'";
  const mgr = new TunnelManager(
    [{ name: 't', port: 5432, plugin: 'pipe', cmd: emit }],
    registryOf(pipelinePlugin),
  );
  const t = mgr.tunnels[0]!;

  t.start();
  await waitFor(() => t.log.some((l) => l.text === 'plain'));

  // Ignore the `$ sh -c …` startup echo (a sys line carrying the whole command).
  const out = t.log.filter((l) => l.stream !== 'sys');

  assert.equal(t.facts.addr, '1.2.3.4');

  const fact = out.find((l) => l.text === 'FACT here');
  assert.equal(fact?.level, 'ok');

  assert.ok(!out.some((l) => l.text.includes('HIDE')), 'hidden line dropped');
  assert.ok(out.some((l) => l.text === 'rewritten'), 'line rewritten');
  assert.ok(!out.some((l) => l.text === 'REWRITE this'), 'original rewritten text gone');
  assert.ok(out.some((l) => l.text === 'THROW keepme'), 'throwing onLine keeps the raw line');
});

test('a plugin ready regex flips the tunnel up', async () => {
  const readyPlugin: Plugin = {
    name: 'ready-plugin',
    command: ({ config }) => String(config.cmd),
    ready: /Listening on port/,
  };
  const mgr = new TunnelManager(
    [{ name: 't', port: 5432, plugin: 'ready-plugin', cmd: `node ${fake} ready` }],
    registryOf(readyPlugin),
  );
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'up');
  assert.equal(t.status, 'up');
  t.stop();
  await waitFor(() => t.status === 'off');
});

test('a plugin command that throws fails the tunnel instead of crashing', () => {
  const bad: Plugin = {
    name: 'bad',
    command: () => {
      throw new Error('missing instance');
    },
  };
  const mgr = new TunnelManager([{ name: 't', port: 5432, plugin: 'bad' }], registryOf(bad));
  const t = mgr.tunnels[0]!;

  assert.doesNotThrow(() => t.start());
  assert.equal(t.status, 'error');
  assert.match(t.lastError ?? '', /missing instance/);
});

test('a throwing ready predicate falls back to the still-alive timer', async () => {
  const throwingReady: Plugin = {
    name: 'throwr',
    command: ({ config }) => String(config.cmd),
    ready: () => {
      throw new Error('boom');
    },
  };
  const mgr = new TunnelManager(
    [{ name: 't', port: 5432, plugin: 'throwr', cmd: `node ${fake} ready` }],
    registryOf(throwingReady),
  );
  const t = mgr.tunnels[0]!;

  t.start();
  await waitFor(() => t.status === 'up'); // the up-timer fallback, not the predicate
  assert.equal(t.status, 'up');

  t.stop();
  await waitFor(() => t.status === 'off');
});

test('stopAll brings everything down', async () => {
  const mgr = new TunnelManager([
    customCfg(`node ${fake} ready`),
    customCfg(`node ${fake} ready`),
  ]);
  mgr.startAll();
  await waitFor(() => mgr.tunnels.every((t) => t.status === 'up'));
  mgr.stopAll();
  await waitFor(() => mgr.allStopped());
  assert.ok(mgr.allStopped());
});
