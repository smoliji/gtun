// Renders a scripted gtun session to one .ansi file per scene, using gtun's own
// App with made-up tunnels whose state is set directly, so no process runs and
// every re-run gives the same frames.
//
// tsx render.tsx --out <dir>
import React from 'react';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { render } from 'ink-testing-library';
import { App } from '../../src/ui/App.js';
import { builtinPlugin } from '../../src/plugins/index.js';
import { validate } from '../../src/config.js';
import { TunnelManager, type Tunnel } from '../../src/tunnel.js';
import type { TunnelStatus } from '../../src/types.js';

const { values: o } = parseArgs({ options: { out: { type: 'string' } } });
if (!o.out) throw new Error('usage: render.tsx --out <dir>');

// Frozen clock and zone, so uptimes and times in the frames never change between runs.
process.env.TZ = 'UTC';
const NOW = Date.UTC(2026, 11, 28, 10, 4, 40);
Date.now = () => NOW;

const registry = { get: builtinPlugin, names: () => ['cloud-sql-proxy'], errors: [] };
const sql = (name: string, port: number, instance: string) => ({ name, group: 'shop', port, plugin: 'cloud-sql-proxy', instance });
const { tunnels } = validate(
  {
    tunnels: [
      sql('orders-db', 5432, 'shop:eu-west1:orders'),
      sql('orders-db-replica', 5433, 'shop:eu-west1:orders-ro'),
      sql('analytics-pg', 5434, 'data:eu-west1:analytics'),
      {
        name: 'cache-redis',
        group: 'infra',
        port: 6379,
        command: 'gcloud compute ssh ${vm} --zone=${zone} -- -NL ${port}:10.0.0.7:6379',
        params: {
          vm: { label: 'Jump host', default: 'redis-bastion' },
          zone: { type: 'choice', label: 'Zone', options: ['eu-west1-b', 'eu-west1-c', 'eu-west1-d'], default: 'eu-west1-b' },
        },
      },
      { name: 'legacy-api', group: 'infra', port: 8080, command: 'gcloud compute start-iap-tunnel legacy-api 80 --local-host-port=localhost:${port}' },
      { name: 'migrate-job', command: './scripts/migrate.sh' },
    ],
  },
  registry,
);
const manager = new TunnelManager(tunnels, registry);

// The demo drives tunnel state by hand instead of spawning processes; Tunnel
// keeps these private because only a running process should change them.
type Internals = { setStatus(s: TunnelStatus): void; ingest(stream: 'out' | 'err', text: string): void };
const set = (name: string, status: TunnelStatus, lines: string[] = [], minutes = 0) => {
  const t = manager.tunnels.find((x) => x.name === name)! as Tunnel & Internals;
  t.startedAt = NOW - minutes * 60_000;
  t.pid = 40000 + manager.tunnels.indexOf(t) * 17;
  for (const line of lines) t.ingest(line.includes('error') ? 'err' : 'out', line);
  t.setStatus(status);
  if (status === 'done' || status === 'error') {
    t.exitedAt = NOW - 60_000;
    t.exitCode = status === 'done' ? 0 : 1;
  }
};

const proxy = (instance: string, port: number) => [
  `2026/12/28 08:59:58 Authorizing with Application Default Credentials`,
  `2026/12/28 08:59:58 [${instance}] Listening on 127.0.0.1:${port}`,
  `2026/12/28 08:59:58 The proxy has started successfully and is ready for new connections!`,
  `2026/12/28 09:14:03 [${instance}] Accepted connection from 127.0.0.1:61022`,
  `2026/12/28 09:31:47 [${instance}] Accepted connection from 127.0.0.1:61388`,
  `2026/12/28 09:31:52 [${instance}] client closed the connection`,
  `2026/12/28 10:02:11 [${instance}] Accepted connection from 127.0.0.1:62140`,
];
set('orders-db', 'up', proxy('shop:eu-west1:orders', 5432), 64);
set('orders-db-replica', 'up', proxy('shop:eu-west1:orders-ro', 5433).slice(0, 4), 12);
set('analytics-pg', 'connecting', ['2026/12/28 10:04:30 Authorizing with Application Default Credentials']);
set('migrate-job', 'done', ['applying 0042_add_refunds.sql', 'applying 0043_index_orders_created_at.sql', 'migrations up to date'], 3);
set('legacy-api', 'error', [
  'Testing if tunnel connection works.',
  'error: failed to connect to backend: connection refused',
]);

type Scene = { key: string; label: string; hold: number; input?: string[] };
const SCENES: Scene[] = [
  { key: '↓', label: 'move', hold: 2.4 },
  { key: '↓', label: 'move', hold: 1.2, input: ['j'] },
  { key: '↓', label: 'move', hold: 1.2, input: ['j'] },
  { key: '↓', label: 'move', hold: 1.6, input: ['j'] },
  { key: '→', label: 'params', hold: 2.0, input: ['\x1b[C'] },
  { key: '↑', label: 'field', hold: 1.4, input: ['\x1b[A'] },
  { key: 'Enter', label: 'edit / apply', hold: 1.6, input: ['\r'] },
  { key: '→', label: 'params', hold: 1.6, input: ['\x1b[C'] },
  { key: 'Enter', label: 'edit / apply', hold: 2.4, input: ['\r'] },
  { key: '←', label: 'list', hold: 1.4, input: ['\x1b[D'] },
  { key: '↓', label: 'move', hold: 2.2, input: ['j'] },
  { key: '?', label: 'keys', hold: 3.0, input: ['?'] },
  { key: 'Esc', label: 'close', hold: 1.4, input: ['\x1b'] },
];
// The strip lists each key once; a scene lights the first entry with its key.
const strip = SCENES.filter((s, i) => SCENES.findIndex((x) => x.key === s.key) === i).map(({ key, label }) => ({ key, label }));

const COLUMNS = 100;
const ROWS = 20;
const tick = () => new Promise((r) => setTimeout(r, 100));
const app = render(<App manager={manager} configPath="~/.config/gtun/gtun.config.yaml" />);
// ink-testing-library reports no rows; size the take like a real terminal pane.
Object.defineProperties(app.stdout, { columns: { value: COLUMNS }, rows: { value: ROWS } });
app.stdout.emit('resize');
await tick();
mkdirSync(o.out, { recursive: true });
for (const [i, scene] of SCENES.entries()) {
  for (const key of scene.input ?? []) {
    app.stdin.write(key);
    await tick();
  }
  await tick();
  writeFileSync(join(o.out, `${String(i).padStart(2, '0')}.ansi`), `${app.lastFrame()}\n`);
}
app.unmount();

const scenes = SCENES.map(({ key, hold }, i) => ({ hold, lit: i ? strip.findIndex((k) => k.key === key) : -1, once: false }));
writeFileSync(join(o.out, 'scenes.json'), JSON.stringify({ poster: 0, strip, scenes }));
process.stderr.write(`${SCENES.length} scenes, ${scenes.reduce((t, s) => t + s.hold, 0).toFixed(1)} s -> ${o.out}\n`);
