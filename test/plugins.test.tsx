import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../src/plugins/index.js';
import cloudSqlProxy from '../src/plugins/builtin/cloud-sql-proxy.js';
import type { Value } from '../src/params.js';
import type { ActionResult, TunnelContext } from '../src/types.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'gtun-plugins-'));
}

/** A context as the Tunnel builds it: params carry the current values, port mirrors params.port. */
function ctx(params: Record<string, Value> = {}): TunnelContext {
  const all = { instance: 'p:r:d', privateIp: false, port: 5432, ...params };
  return { name: 'db', port: Number(all.port), params: all, config: all, facts: {} };
}

test('the registry loads built-ins from an empty user dir', async () => {
  const reg = await loadPlugins(tmp());
  assert.ok(reg.get('cloud-sql-proxy'));
  assert.deepEqual(reg.errors, []);
});

test('a user plugin that throws on import is isolated, others keep loading', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'bad.mjs'), "throw new Error('kaboom');\n");
  writeFileSync(join(dir, 'good.mjs'), "export default { name: 'good', command: () => 'echo hi' };\n");

  const reg = await loadPlugins(dir);

  assert.ok(reg.get('good'), 'the healthy plugin still registers');
  assert.ok(reg.get('cloud-sql-proxy'), 'built-ins are unaffected');
  assert.equal(reg.errors.length, 1);
  assert.equal(reg.errors[0]!.source, 'bad.mjs');
  assert.match(reg.errors[0]!.message, /kaboom/);
});

test('a user plugin overrides a built-in of the same name', async () => {
  const dir = tmp();
  writeFileSync(
    join(dir, 'override.mjs'),
    "export default { name: 'cloud-sql-proxy', command: () => 'overridden' };\n",
  );

  const reg = await loadPlugins(dir);
  assert.equal(reg.get('cloud-sql-proxy')!.command(ctx()), 'overridden');
});

test('cloud-sql-proxy builds the proxy command from the instance and port params', () => {
  assert.equal(cloudSqlProxy.command(ctx({ port: 5433 })), 'cloud-sql-proxy p:r:d --port 5433');
  assert.deepEqual(Object.keys(cloudSqlProxy.params!), ['instance', 'privateIp', 'port']);
  assert.equal(cloudSqlProxy.params!.port!.default, 5432);
  assert.equal(cloudSqlProxy.params!.port!.type, 'port');
});

test('cloud-sql-proxy adds --private-ip when the param is on', () => {
  assert.equal(
    cloudSqlProxy.command(ctx({ privateIp: true })),
    'cloud-sql-proxy --private-ip p:r:d --port 5432',
  );
});

test('cloud-sql-proxy drops the date and dims the remaining time prefix', () => {
  const onLine = cloudSqlProxy.onLine!;
  assert.deepEqual(
    onLine({ text: '2026/07/16 13:00:00 Listening on 127.0.0.1:5432', stream: 'err' }, ctx()),
    {
      text: '13:00:00 Listening on 127.0.0.1:5432',
      dimPrefix: 9,
      level: 'ok',
      set: { addr: '127.0.0.1:5432' },
    },
  );
  assert.deepEqual(
    onLine({ text: '2026/07/16 13:00:00 some ordinary output', stream: 'err' }, ctx()),
    { text: '13:00:00 some ordinary output', dimPrefix: 9 },
  );
});

test('cloud-sql-proxy ready matches both listening phrases', () => {
  const ready = cloudSqlProxy.ready as RegExp;
  assert.ok(ready.test('Listening on 127.0.0.1:5432'));
  assert.ok(ready.test('the server is ready for new connections'));
  assert.ok(!ready.test('starting up'));
});

test('cloud-sql-proxy onLine applies its three rules', () => {
  const onLine = cloudSqlProxy.onLine!;
  assert.deepEqual(onLine({ text: 'Listening on 127.0.0.1:5432', stream: 'out' }, ctx()), {
    level: 'ok',
    set: { addr: '127.0.0.1:5432' },
  });
  assert.deepEqual(onLine({ text: 'connection refused', stream: 'err' }, ctx()), {
    level: 'error',
  });
  assert.deepEqual(onLine({ text: '   ', stream: 'out' }, ctx()), { hide: true });
  assert.equal(onLine({ text: 'just some output', stream: 'out' }, ctx()), undefined);
});

const run = (key: string, c: TunnelContext) => cloudSqlProxy.actions!.find((x) => x.key === key)!.run(c) as ActionResult;

test('cloud-sql-proxy copy cmd copies a psql command for the current port', () => {
  const result = run('y', ctx({ port: 6000 }));
  assert.equal(result.notify, 'copied: psql "host=127.0.0.1 port=6000"');
  assert.match(result.exec!, /^printf %s '.*port=6000.*' \| pbcopy$/);
});

test('cloud-sql-proxy picks mysql on port 3306 and adds an optional user', () => {
  assert.equal(run('y', ctx({ port: 3306 })).notify, 'copied: mysql -h 127.0.0.1 -P 3306');
  assert.equal(run('y', ctx({ port: 3306, user: 'root' })).notify, 'copied: mysql -h 127.0.0.1 -P 3306 -u root');
  assert.equal(run('y', ctx({ user: 'app' })).notify, 'copied: psql "host=127.0.0.1 port=5432 user=app"');
});

test('cloud-sql-proxy open client opens a URL for the engine and port', () => {
  assert.deepEqual(run('o', ctx({ port: 6000 })), {
    exec: "open 'postgres://127.0.0.1:6000'",
    notify: 'opening postgres://127.0.0.1:6000',
  });
  assert.equal(run('o', ctx({ port: 3306, user: 'root' })).exec, "open 'mysql://root@127.0.0.1:3306'");
});

test('cloud-sql-proxy copy cmd quotes single quotes for the shell', () => {
  assert.match(run('y', ctx({ user: "o'neil" })).exec!, /user=o'\\''neil/);
});
