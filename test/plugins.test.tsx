import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPlugins } from '../src/plugins/index.js';
import cloudSqlProxy from '../src/plugins/builtin/cloud-sql-proxy.js';
import type { TunnelContext } from '../src/types.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'gtun-plugins-'));
}

const ctx = (over: Partial<TunnelContext> = {}): TunnelContext => ({
  name: 'db',
  port: 5432,
  config: { instance: 'p:r:d' },
  facts: {},
  ...over,
});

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

test('cloud-sql-proxy builds the proxy command from instance and port', () => {
  assert.equal(
    cloudSqlProxy.command(ctx({ port: 5433 })),
    'cloud-sql-proxy p:r:d --port 5433',
  );
  assert.equal(cloudSqlProxy.defaultPort, 5432);
});

test('cloud-sql-proxy adds --private-ip when the config asks for it', () => {
  assert.equal(
    cloudSqlProxy.command(ctx({ config: { instance: 'p:r:d', privateIp: true } })),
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

test('cloud-sql-proxy actions return shell strings carrying the port', () => {
  const [copy, open] = cloudSqlProxy.actions!;
  assert.match(copy!.run(ctx({ port: 6000 })) as string, /port=6000/);
  assert.match(copy!.run(ctx({ port: 6000 })) as string, /pbcopy/);
  assert.match(open!.run(ctx({ port: 6000 })) as string, /mysql:\/\/127\.0\.0\.1:6000/);
});
