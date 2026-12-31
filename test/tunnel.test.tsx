import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { validate } from '../src/config.js';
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

function registryOf(...plugins: Plugin[]): PluginRegistry {
  const map = new Map(plugins.map((p) => [p.name, p]));
  return { get: (n) => map.get(n), names: () => [...map.keys()], errors: [] };
}

/** Validated configs, so tunnels carry resolved params like in the app. */
function configs(entries: Record<string, unknown>[], registry?: PluginRegistry): TunnelConfig[] {
  return validate({ tunnels: entries }, registry).tunnels;
}

const managers: TunnelManager[] = [];

function managerOf(entries: Record<string, unknown>[], registry?: PluginRegistry): TunnelManager {
  const mgr = new TunnelManager(configs(entries, registry), registry);
  managers.push(mgr);
  return mgr;
}

/** `port: null` leaves the port out. */
function fakeEntry(name = 't', port: number | null = 5432, mode = 'ready'): Record<string, unknown> {
  return { name, ...(port === null ? {} : { port }), command: `node ${fake} ${mode}`, readyPattern: 'Listening on port' };
}

async function stopAll(mgr: TunnelManager): Promise<void> {
  mgr.stopAll();
  await waitFor(() => mgr.tunnels.every((t) => !t.running && !t.stopping));
}

// A failed assertion skips a test's own cleanup; a live fake process would keep the run from exiting.
afterEach(async () => {
  await Promise.all(managers.splice(0).map(stopAll));
});

test('tunnel goes connecting -> up on ready line, then off on stop', async () => {
  const mgr = managerOf([fakeEntry()]);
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
  const mgr = managerOf([fakeEntry('t', 5432, 'crash')]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'error');
  assert.equal(t.status, 'error');
  assert.match(t.lastError ?? '', /code 2/);
});

test('clean exit (code 0) marks tunnel as done', async () => {
  const mgr = managerOf([fakeEntry('t', 5432, 'done')]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'done');
  assert.equal(t.status, 'done');
});

test('applying a new port restarts a running tunnel on it', async () => {
  const mgr = managerOf([{ ...fakeEntry(), command: `node ${fake} ready \${port}` }]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'up');
  const pid = t.pid;

  assert.deepEqual(mgr.apply('t', { port: 6000 }), { holder: undefined, changed: true });
  assert.equal(t.port, 6000);
  await waitFor(() => t.status === 'up' && t.pid !== pid);
  await waitFor(() => t.log.some((l) => l.text === 'args 6000'));

  await stopAll(mgr);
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

test('onLine sets level, rewrites, hides, accumulates facts, and keeps raw on throw', async () => {
  const emit =
    "printf 'FACT here\\nHIDE me\\nREWRITE this\\nTHROW keepme\\nplain\\n'";
  const mgr = managerOf([{ name: 't', plugin: 'pipe', cmd: emit }], registryOf(pipelinePlugin));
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
  const mgr = managerOf([{ name: 't', plugin: 'ready-plugin', cmd: `node ${fake} ready` }], registryOf(readyPlugin));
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
  const mgr = managerOf([{ name: 't', plugin: 'bad' }], registryOf(bad));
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
  const mgr = managerOf([{ name: 't', plugin: 'throwr', cmd: `node ${fake} ready` }], registryOf(throwingReady));
  const t = mgr.tunnels[0]!;

  t.start();
  await waitFor(() => t.status === 'up'); // the up-timer fallback, not the predicate
  assert.equal(t.status, 'up');

  t.stop();
  await waitFor(() => t.status === 'off');
});

test('stopAll brings everything down', async () => {
  const mgr = managerOf([fakeEntry('a', 5432), fakeEntry('b', 5433)]);
  mgr.startAll();
  await waitFor(() => mgr.tunnels.every((t) => t.status === 'up'));
  mgr.stopAll();
  await waitFor(() => mgr.allStopped());
  assert.ok(mgr.allStopped());
});

test('start refuses a port another running tunnel holds, without spawning', async () => {
  const mgr = managerOf([fakeEntry('a'), fakeEntry('b')]);
  const [a, b] = mgr.tunnels;
  assert.equal(mgr.start('a'), undefined);
  await waitFor(() => a!.status === 'up');

  assert.equal(mgr.start('b'), a);
  assert.equal(b!.status, 'error');
  assert.equal(b!.pid, undefined);
  assert.match(b!.refused ?? '', /port 5432 is already used by a/);
  assert.equal(a!.status, 'up');

  await stopAll(mgr);
});

test('a tunnel without a port never clashes', async () => {
  const mgr = managerOf([fakeEntry('a'), fakeEntry('b', null)]);
  mgr.start('a');
  assert.equal(mgr.start('b'), undefined);
  assert.equal(mgr.tunnels[1]!.port, undefined);
  assert.equal(mgr.tunnels[1]!.status, 'connecting');
  await stopAll(mgr);
});

test('force stops the holder first and starts the tunnel once the holder has exited', async () => {
  const mgr = managerOf([fakeEntry('a'), fakeEntry('b')]);
  const [a, b] = mgr.tunnels;
  mgr.start('a');
  await waitFor(() => a!.status === 'up');

  const events: string[] = [];
  mgr.on('change', (t: { name: string; status: string }) => {
    const event = `${t.name}:${t.status}`;
    if (events.at(-1) !== event) events.push(event);
  });

  assert.equal(mgr.force('b'), a);
  await waitFor(() => b!.status === 'up');

  assert.equal(a!.status, 'off');
  assert.ok(events.indexOf('a:off') !== -1 && events.indexOf('a:off') < events.indexOf('b:connecting'), events.join(' '));
  assert.equal(b!.refused, undefined);

  await stopAll(mgr);
});

test('shutdown during a force leaves nothing running once the holder exits', async () => {
  const mgr = managerOf([fakeEntry('a'), fakeEntry('b')]);
  const [a, b] = mgr.tunnels;
  mgr.start('a');
  await waitFor(() => a!.status === 'up');
  mgr.force('b');
  mgr.shutdown();
  await waitFor(() => a!.status === 'off');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(b!.running, false);
  assert.ok(mgr.allStopped());
});

test('shutdown during a restart does not start the tunnel again', async () => {
  const mgr = managerOf([fakeEntry('a')]);
  const a = mgr.tunnels[0]!;
  mgr.start('a');
  await waitFor(() => a.status === 'up');
  mgr.restart('a');
  mgr.shutdown();
  await waitFor(() => a.status === 'off');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(a.status, 'off');
});

test('force without a holder just starts', async () => {
  const mgr = managerOf([fakeEntry('a')]);
  assert.equal(mgr.force('a'), undefined);
  assert.equal(mgr.tunnels[0]!.status, 'connecting');
  await stopAll(mgr);
});

test('startAll skips tunnels whose port is already taken', async () => {
  const mgr = managerOf([fakeEntry('a', 5432), fakeEntry('b', 5432), fakeEntry('c', 6000), fakeEntry('d', null, 'done')]);
  mgr.tunnels[3]!.start();
  await waitFor(() => mgr.tunnels[3]!.status === 'done');

  assert.deepEqual(mgr.startAll(), { started: ['a', 'c'], skipped: ['b'] });
  assert.equal(mgr.tunnels[1]!.status, 'off');
  assert.ok(mgr.tunnels[1]!.log.some((l) => /skipped: port 5432 is used by a/.test(l.text)));

  await stopAll(mgr);
});

test('restart starts a stopped tunnel and returns the holder when its port is taken', async () => {
  const mgr = managerOf([fakeEntry('a'), fakeEntry('b')]);
  assert.equal(mgr.restart('a'), undefined);
  assert.equal(mgr.restart('b'), mgr.tunnels[0]);
  await stopAll(mgr);
});

test('apply restarts a running tunnel only when its command changed', async () => {
  const mgr = managerOf([
    {
      ...fakeEntry(),
      command: `node ${fake} ready \${mode}`,
      params: { mode: { default: 'one' }, note: { default: 'x', primary: true } },
    },
  ]);
  const t = mgr.tunnels[0]!;
  t.start();
  await waitFor(() => t.status === 'up');
  const pid = t.pid;

  assert.deepEqual(mgr.apply('t', { note: 'y' }), { holder: undefined, changed: true });
  assert.ok(t.log.some((l) => l.text.endsWith('(no restart needed)')));
  assert.equal(t.pid, pid);
  assert.equal(t.status, 'up');

  assert.deepEqual(mgr.apply('t', { mode: 'one' }), { holder: undefined, changed: false });

  assert.equal(mgr.apply('t', { mode: 'two' }).changed, true);
  await waitFor(() => t.status === 'up' && t.pid !== pid);
  await waitFor(() => t.log.some((l) => l.text === 'args two'));
  assert.equal(t.willRun, `node ${fake} ready two`);

  await stopAll(mgr);
});

test('apply stores an edit, and going back to the configured value clears it', () => {
  const mgr = managerOf([fakeEntry()]);
  const t = mgr.tunnels[0]!;
  mgr.apply('t', { port: 6000 });
  assert.equal(t.params[0]!.value, 6000);
  assert.equal(t.preview({ port: 7000 }), `node ${fake} ready`);
  mgr.apply('t', { port: 5432 });
  assert.equal(t.params[0]!.value, undefined);
  assert.equal(t.port, 5432);
});

test('apply refuses moving a running tunnel onto a held port', async () => {
  const mgr = managerOf([fakeEntry('a', 5432), fakeEntry('b', 6000)]);
  const [a, b] = mgr.tunnels;
  mgr.start('a');
  mgr.start('b');
  await waitFor(() => a!.status === 'up' && b!.status === 'up');
  const pid = b!.pid;

  assert.deepEqual(mgr.apply('b', { port: 5432 }), { holder: a, changed: false });
  assert.equal(b!.port, 6000);
  assert.equal(b!.pid, pid);
  assert.ok(b!.log.some((l) => /not applied: port 5432 is used by a/.test(l.text)));

  await stopAll(mgr);
});

test('apply on a stopped tunnel stores the held port and reports the holder', async () => {
  const mgr = managerOf([fakeEntry('a', 5432), fakeEntry('b', 6000)]);
  const [a, b] = mgr.tunnels;
  mgr.start('a');

  assert.deepEqual(mgr.apply('b', { port: 5432 }), { holder: a, changed: true });
  assert.equal(b!.port, 5432);
  assert.equal(b!.status, 'off');

  await stopAll(mgr);
});

test('left counts a countdown duration down while up', () => {
  const mgr = managerOf([
    { name: 't', command: 'x', params: { ttl: { type: 'duration', default: '1h', countdown: true } } },
    { name: 'plain', command: 'x', params: { ttl: { type: 'duration', default: '1h' } } },
  ]);
  const [t, plain] = mgr.tunnels;
  assert.equal(t!.left, undefined); // not up

  t!.status = 'up';
  t!.upAt = Date.now() - 90_000;
  assert.equal(t!.left, 3600 - 90);

  t!.upAt = Date.now() - 2 * 3600_000;
  assert.equal(t!.left, 0);

  plain!.status = 'up';
  plain!.upAt = Date.now();
  assert.equal(plain!.left, undefined); // no countdown flag
});
