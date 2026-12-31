import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ConfigError, DEFAULT_GROUP, resolveCommand, resolveConfigPath, validate } from '../src/config.js';
import type { PluginRegistry } from '../src/plugins/index.js';
import cloudSqlProxy from '../src/plugins/builtin/cloud-sql-proxy.js';
import type { Plugin, TunnelConfig } from '../src/types.js';

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'gtun-'));
}

function registryOf(...plugins: Plugin[]): PluginRegistry {
  const map = new Map(plugins.map((p) => [p.name, p]));
  return { get: (n) => map.get(n), names: () => [...map.keys()], errors: [] };
}

test('resolveConfigPath honors --config, resolved against cwd', () => {
  const cwd = tmp();
  assert.equal(
    resolveConfigPath(['--config', 'my.yaml'], { cwd, configHome: tmp() }),
    resolve(cwd, 'my.yaml'),
  );
  assert.equal(
    resolveConfigPath(['-c', '/abs/my.yaml'], { cwd, configHome: tmp() }),
    '/abs/my.yaml',
  );
});

test('resolveConfigPath throws on a --config flag without a path', () => {
  assert.throws(
    () => resolveConfigPath(['--config'], { cwd: tmp(), configHome: tmp() }),
    ConfigError,
  );
});

test('resolveConfigPath takes a positional argument over defaults', () => {
  const cwd = tmp();
  writeFileSync(join(cwd, 'gtun.yaml'), 'tunnels: []');
  assert.equal(
    resolveConfigPath(['other.yaml'], { cwd, configHome: tmp() }),
    resolve(cwd, 'other.yaml'),
  );
});

test('resolveConfigPath finds a default name in cwd before home', () => {
  const cwd = tmp();
  const configHome = tmp();
  writeFileSync(join(cwd, 'gtun.yaml'), 'tunnels: []');
  writeFileSync(join(configHome, 'gtun.yaml'), 'tunnels: []');
  assert.equal(resolveConfigPath([], { cwd, configHome }), join(cwd, 'gtun.yaml'));
});

test('resolveConfigPath falls back to the home config dir', () => {
  const configHome = tmp();
  writeFileSync(join(configHome, 'gtun.config.yaml'), 'tunnels: []');
  assert.equal(
    resolveConfigPath([], { cwd: tmp(), configHome }),
    join(configHome, 'gtun.config.yaml'),
  );
});

test('resolveConfigPath returns null when nothing is found', () => {
  assert.equal(resolveConfigPath([], { cwd: tmp(), configHome: tmp() }), null);
});

test('validate rejects empty config', () => {
  assert.throws(() => validate({}), ConfigError);
  assert.throws(() => validate({ tunnels: [] }), ConfigError);
});

test('validate rejects a tunnel without a command', () => {
  assert.throws(
    () => validate({ tunnels: [{ name: 'a', port: 5432 }] }),
    /requires a `command`/,
  );
});

test('validate rejects duplicate names and bad ports', () => {
  assert.throws(
    () =>
      validate({
        tunnels: [
          { name: 'a', command: 'x', port: 1 },
          { name: 'a', command: 'x', port: 2 },
        ],
      }),
    /Duplicate/,
  );
  assert.throws(
    () => validate({ tunnels: [{ name: 'a', command: 'x', port: 0 }] }),
    /not a valid port/,
  );
});

function one(entry: Record<string, unknown>, registry?: PluginRegistry) {
  return validate({ tunnels: [entry] }, registry).tunnels[0]!;
}

const param = (cfg: TunnelConfig, name: string) => cfg.params.find((p) => p.name === name);

test('resolveCommand substitutes ${port} and runs via sh', () => {
  const cfg = one({ name: 'a', command: 'ssh -L ${port}:x:1 h', port: 7000 });
  const cmd = resolveCommand(cfg, undefined, { port: 9999 });
  assert.equal(cmd.command, 'ssh -L 9999:x:1 h');
  assert.equal(cmd.file, 'sh');
  assert.deepEqual(cmd.args, ['-c', 'ssh -L 9999:x:1 h']);
  assert.equal(cmd.ready, undefined);
  assert.equal(resolveCommand(cfg).command, 'ssh -L 7000:x:1 h');
});

test('resolveCommand compiles readyPattern into a case-insensitive regex', () => {
  const cfg = one({ name: 'a', command: 'x', port: 1, readyPattern: 'Listening on' });
  const ready = resolveCommand(cfg).ready as RegExp;
  assert.ok(ready.test('LISTENING ON port 5432'));
});

test('a plugin resolves the command and its default port, preserving passthrough fields', () => {
  const reg = registryOf(cloudSqlProxy);
  const cfg = one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'p:r:d' }, reg);

  assert.equal(param(cfg, 'port')?.base, 5432); // the plugin's port default
  assert.equal(cfg.instance, 'p:r:d'); // passthrough survives validation

  const cmd = resolveCommand(cfg, reg.get('cloud-sql-proxy'));
  assert.deepEqual(cmd.args, ['-c', 'cloud-sql-proxy p:r:d --port 5432']);
  assert.ok(cmd.ready instanceof RegExp);
});

test('a plugin defaultPort still becomes a port param', () => {
  const legacy: Plugin = { name: 'legacy', defaultPort: 8080, command: ({ port }) => `serve ${port}` };
  const reg = registryOf(legacy);
  const cfg = one({ name: 'l', plugin: 'legacy' }, reg);
  assert.equal(param(cfg, 'port')?.type, 'port');
  assert.equal(resolveCommand(cfg, legacy).command, 'serve 8080');
});

test('explicit command, port and readyPattern override the plugin', () => {
  const reg = registryOf(cloudSqlProxy);
  const cfg = one(
    {
      name: 'db',
      plugin: 'cloud-sql-proxy',
      instance: 'p:r:d',
      command: 'custom ${port}',
      port: 6000,
      readyPattern: 'CUSTOM',
    },
    reg,
  );

  assert.equal(param(cfg, 'port')?.base, 6000);

  const cmd = resolveCommand(cfg, reg.get('cloud-sql-proxy'));
  assert.deepEqual(cmd.args, ['-c', 'custom 6000']);
  const ready = cmd.ready as RegExp;
  assert.ok(ready.test('a CUSTOM line'));
  assert.ok(!ready.test('Listening on 5432')); // the plugin regex would have matched
});

test('a built-in plugin resolves without an explicit registry', () => {
  const cfg = one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'p:r:d' });
  assert.equal(cfg.plugin, 'cloud-sql-proxy');
  assert.equal(param(cfg, 'port')?.base, 5432);
});

test('an unknown plugin is a config error', () => {
  assert.throws(
    () => validate({ tunnels: [{ name: 'x', plugin: 'nope', port: 1 }] }, registryOf(cloudSqlProxy)),
    /unknown plugin/,
  );
});

test('a tunnel with a plugin does not require a command', () => {
  const reg = registryOf(cloudSqlProxy);
  const cfg = one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'i', port: 5433 }, reg);
  assert.equal(cfg.command, undefined);
  assert.equal(param(cfg, 'port')?.base, 5433);
});

test('a top-level value feeds the plugin param of the same name', () => {
  const cfg = one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'p:r:d', privateIp: true });
  assert.equal(param(cfg, 'instance')?.base, 'p:r:d');
  assert.equal(param(cfg, 'instance')?.label, 'Instance');
  assert.equal(param(cfg, 'privateIp')?.base, true);
  assert.equal(resolveCommand(cfg, cloudSqlProxy).command, 'cloud-sql-proxy --private-ip p:r:d --port 5432');
});

test('a plugin param without a value is a config error', () => {
  assert.throws(() => one({ name: 'db', plugin: 'cloud-sql-proxy' }), /param "instance" has no value/);
});

test('params: declares label, default and type, and parses the default', () => {
  const cfg = one({
    name: 'a',
    command: 'x --limit ${limit} --stage ${stage}',
    params: {
      limit: { type: 'number', label: 'Limit', default: '10' },
      stage: { type: 'choice', options: ['dev', 'prod'], default: 'dev' },
    },
  });
  assert.deepEqual(
    cfg.params.map((p) => [p.name, p.label, p.type, p.base]),
    [
      ['limit', 'Limit', 'number', 10],
      ['stage', 'stage', 'choice', 'dev'],
    ],
  );
  assert.equal(resolveCommand(cfg, undefined, { stage: 'prod' }).command, 'x --limit 10 --stage prod');
});

test('params: overrides a plugin param label and default', () => {
  const cfg = one({
    name: 'db',
    plugin: 'cloud-sql-proxy',
    params: { instance: { label: 'DB', default: 'p:r:d' } },
  });
  assert.equal(param(cfg, 'instance')?.label, 'DB');
  assert.equal(param(cfg, 'instance')?.base, 'p:r:d');
});

test('setting a value both top-level and as params default is a config error', () => {
  assert.throws(
    () => one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'a', params: { instance: { default: 'b' } } }),
    /keep one/,
  );
});

test('redeclaring a plugin param with another type is a config error', () => {
  assert.throws(
    () => one({ name: 'db', plugin: 'cloud-sql-proxy', instance: 'i', params: { port: { type: 'string' } } }),
    /cannot be redeclared/,
  );
});

test('a choice without options and values that do not parse are config errors', () => {
  assert.throws(
    () => one({ name: 'a', command: 'x', params: { stage: { type: 'choice', default: 'dev' } } }),
    (err) => err instanceof ConfigError && /choice without `options`/.test(err.message),
  );
  const bad: Record<string, unknown>[] = [
    { stage: { type: 'choice', options: ['dev'], default: 'prod' } },
    { n: { type: 'number', default: 'many' } },
    { flag: { type: 'boolean', default: 'yes' } },
    { ttl: { type: 'duration', default: 'soon' } },
    { x: { type: 'weird', default: 1 } },
  ];
  for (const params of bad) {
    assert.throws(() => one({ name: 'a', command: 'x', params }), ConfigError, JSON.stringify(params));
  }
});

test('reserved and malformed param names are config errors', () => {
  for (const name of ['name', 'command', 'group', 'env', 'params']) {
    assert.throws(
      () => one({ name: 'a', command: 'x', params: { [name]: { default: 'v' } } }),
      /reserved name/,
      name,
    );
  }
  assert.throws(() => one({ name: 'a', command: 'x', params: { 'my-param': { default: 'v' } } }), /must start with a letter/);
  assert.throws(() => one({ name: 'a', command: 'x', params: ['a'] }), /must be a map/);
});

test('${port} without a port is a config error, a raw command without one is valid', () => {
  assert.throws(() => one({ name: 'a', command: 'ssh -L ${port}:x:1 h' }), /declares no port/);
  const cfg = one({ name: 'a', command: 'kubectl port-forward svc/x 8080:80' });
  assert.deepEqual(cfg.params, []);
  assert.equal(resolveCommand(cfg).command, 'kubectl port-forward svc/x 8080:80');
});

test('unknown ${…} placeholders are left for the shell', () => {
  const cfg = one({ name: 'a', command: 'echo ${HOME} ${port}', port: 1 });
  assert.equal(resolveCommand(cfg).command, 'echo ${HOME} 1');
});

test('a boolean flag puts its text in only when on', () => {
  const cfg = one({
    name: 'a',
    command: 'x ${verbose} --raw=${raw}',
    params: { verbose: { type: 'boolean', flag: '-v' }, raw: { type: 'boolean', default: true } },
  });
  assert.equal(param(cfg, 'verbose')?.base, false);
  assert.equal(resolveCommand(cfg).command, 'x --raw=true');
  assert.equal(resolveCommand(cfg, undefined, { verbose: true, raw: false }).command, 'x -v --raw=false');
});

test('a duration goes into the command as seconds', () => {
  const cfg = one({
    name: 'a',
    command: 'sleep ${ttl}',
    params: { ttl: { type: 'duration', default: '1h30m' } },
  });
  assert.equal(param(cfg, 'ttl')?.base, '1h30m');
  assert.equal(resolveCommand(cfg).command, 'sleep 5400');
  assert.equal(resolveCommand(cfg, undefined, { ttl: '45m' }).command, 'sleep 2700');
  assert.equal(resolveCommand(cfg, undefined, { ttl: 90 }).command, 'sleep 90');
});

test('a tunnel without group falls into the default group', () => {
  assert.equal(one({ name: 'a', command: 'x' }).group, DEFAULT_GROUP);
  assert.equal(one({ name: 'a', command: 'x', group: 'prod' }).group, 'prod');
});

test('tunnels are ordered by the first appearance of their group, config order inside', () => {
  const { tunnels } = validate({
    tunnels: [
      { name: 'a', command: 'x', group: 'dev' },
      { name: 'b', command: 'x' },
      { name: 'c', command: 'x', group: 'prod' },
      { name: 'd', command: 'x', group: 'dev' },
      { name: 'e', command: 'x' },
    ],
  });
  assert.deepEqual(
    tunnels.map((t) => `${t.group}:${t.name}`),
    ['dev:a', 'dev:d', 'default:b', 'default:e', 'prod:c'],
  );
});

test('an unknown plugin error names the plugin files that failed to load', () => {
  const registry = { ...registryOf(), errors: [{ source: 'kube.mjs', message: 'kaboom' }] };
  assert.throws(
    () => validate({ tunnels: [{ name: 'web', plugin: 'port-forward' }] }, registry),
    (err: Error) => err instanceof ConfigError && /unknown plugin: port-forward/.test(err.message) && /kube\.mjs: kaboom/.test(err.message),
  );
});
