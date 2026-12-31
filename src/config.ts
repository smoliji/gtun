import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { builtinPlugin, type Plugin, type PluginRegistry } from './plugins/index.js';
import { interpolate, PARAM_TYPES, ParamError, parseValue, portOf, valuesOf, type Param, type ParamSpec, type ParamType, type Value } from './params.js';
import type { Config, ReadyCheck, ResolvedCommand, TunnelConfig } from './types.js';

export class ConfigError extends Error {}

export const DEFAULT_GROUP = 'default';
const RESERVED = new Set(['name', 'command', 'plugin', 'env', 'group', 'params', 'readyPattern']);
const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const DEFAULT_CONFIG_NAMES = [
  'gtun.config.yaml',
  'gtun.config.yml',
  'gtun.yaml',
  'gtun.yml',
];

interface ConfigLookup {
  cwd: string;
  /** Home config directory, e.g. ~/.config/gtun. */
  configHome: string;
}

/**
 * Find the config path from CLI args, falling back to default names in the
 * current directory and then the home config directory. Returns null when
 * nothing is found; throws ConfigError on a malformed `--config` flag.
 */
export function resolveConfigPath(argv: string[], lookup: ConfigLookup): string | null {
  const flagIdx = argv.findIndex((a) => a === '--config' || a === '-c');
  if (flagIdx !== -1) {
    const p = argv[flagIdx + 1];
    if (!p) throw new ConfigError('--config requires a path');
    return resolve(lookup.cwd, p);
  }

  const positional = argv.find((a) => !a.startsWith('-'));
  if (positional) return resolve(lookup.cwd, positional);

  for (const dir of [lookup.cwd, lookup.configHome]) {
    for (const name of DEFAULT_CONFIG_NAMES) {
      const candidate = resolve(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function loadConfig(path: string, registry?: PluginRegistry): Config {
  const raw = readFileSync(resolve(path), 'utf8');
  const parsed = parse(raw) as unknown;
  return validate(parsed, registry);
}

export function validate(parsed: unknown, registry?: PluginRegistry): Config {
  if (!parsed || typeof parsed !== 'object') {
    throw new ConfigError('Config must be a YAML object.');
  }
  const tunnels = (parsed as { tunnels?: unknown }).tunnels;
  if (!Array.isArray(tunnels) || tunnels.length === 0) {
    throw new ConfigError('Config must define a non-empty `tunnels` list.');
  }

  const names = new Set<string>();
  const list = tunnels.map((t, i) => validateTunnel(t, i, names, registry));
  // Groups appear in the order their first tunnel does; tunnels keep config order inside a group.
  const order = [...new Set(list.map((t) => t.group))];
  return { tunnels: list.map((t, i) => ({ t, i })).sort((a, b) => order.indexOf(a.t.group) - order.indexOf(b.t.group) || a.i - b.i).map(({ t }) => t) };
}

function validateTunnel(
  t: unknown,
  i: number,
  names: Set<string>,
  registry?: PluginRegistry,
): TunnelConfig {
  if (!t || typeof t !== 'object') {
    throw new ConfigError(`tunnels[${i}] must be an object.`);
  }
  const c = t as Record<string, unknown>;

  const name = c.name;
  if (typeof name !== 'string' || !name.trim()) {
    throw new ConfigError(`tunnels[${i}] is missing a \`name\`.`);
  }
  if (names.has(name)) {
    throw new ConfigError(`Duplicate tunnel name: ${name}.`);
  }
  names.add(name);

  // Built-ins resolve even without a registry so the public loadConfig API
  // validates a `plugin: cloud-sql-proxy` config without wiring up loadPlugins.
  const pluginName = typeof c.plugin === 'string' ? c.plugin : undefined;
  const plugin = pluginName ? (registry?.get(pluginName) ?? builtinPlugin(pluginName)) : undefined;
  if (pluginName && !plugin) {
    const failed = registry?.errors.map((e) => ` ${e.source}: ${e.message}`).join(';') ?? '';
    throw new ConfigError(`Tunnel "${name}" uses unknown plugin: ${pluginName}.${failed && ` Failed to load:${failed}.`}`);
  }

  const hasCommand = typeof c.command === 'string' && c.command.trim().length > 0;
  if (!hasCommand && !pluginName) {
    throw new ConfigError(`Tunnel "${name}" requires a \`command\`.`);
  }

  const params = resolveParams(name, c, plugin);
  if (hasCommand && (c.command as string).includes('${port}') && !params.some((p) => p.name === 'port')) {
    throw new ConfigError(`Tunnel "${name}" uses \${port} but declares no port. Add \`port:\` or a port param.`);
  }

  // Spread first to preserve passthrough keys (e.g. `instance`) for the plugin.
  return {
    ...c,
    name,
    group: c.group === undefined || c.group === null ? DEFAULT_GROUP : String(c.group),
    params,
    command: hasCommand ? (c.command as string) : undefined,
    plugin: pluginName,
    readyPattern: typeof c.readyPattern === 'string' ? c.readyPattern : undefined,
    env: isStringRecord(c.env) ? c.env : undefined,
  };
}

/** Params from the plugin, the config's `params:` and a top-level `port:`, in that order. */
function resolveParams(tunnel: string, entry: Record<string, unknown>, plugin?: Plugin): Param[] {
  if (entry.params !== undefined && (typeof entry.params !== 'object' || entry.params === null || Array.isArray(entry.params))) {
    throw new ConfigError(`Tunnel "${tunnel}": \`params\` must be a map of name to spec.`);
  }
  const declared = (entry.params ?? {}) as Record<string, ParamSpec | null>;
  const fromPlugin: Record<string, ParamSpec> = { ...plugin?.params };
  if (plugin?.defaultPort !== undefined && !fromPlugin.port) fromPlugin.port = { type: 'port', default: plugin.defaultPort };
  const names = [...new Set([...Object.keys(fromPlugin), ...Object.keys(declared), ...(entry.port !== undefined ? ['port'] : [])])];
  const out: Param[] = [];
  for (const name of names) {
    const where = `Tunnel "${tunnel}": param "${name}"`;
    if (!PARAM_NAME.test(name)) throw new ConfigError(`${where} must start with a letter or _ and contain only letters, digits and _.`);
    if (RESERVED.has(name)) throw new ConfigError(`${where} uses a reserved name. Rename it.`);
    const base = fromPlugin[name] ?? {};
    const own = declared[name] ?? {};
    if (typeof own !== 'object') throw new ConfigError(`${where} must be a map like { label: …, default: … }.`);
    if (own.type && base.type && own.type !== base.type) {
      throw new ConfigError(`${where} is a ${base.type} in plugin ${plugin!.name} and cannot be redeclared as ${own.type}.`);
    }
    if (entry[name] !== undefined && own.default !== undefined) {
      throw new ConfigError(`Tunnel "${tunnel}": both \`${name}:\` and \`params.${name}.default\` are set; keep one.`);
    }
    const type = (own.type ?? base.type ?? (name === 'port' ? 'port' : 'string')) as ParamType;
    if (!PARAM_TYPES.includes(type)) throw new ConfigError(`${where} has unknown type "${type}". Use one of: ${PARAM_TYPES.join(', ')}.`);
    const spec = { ...base, ...own, type };
    for (const list of ['options', 'presets'] as const) {
      if (spec[list] !== undefined && !Array.isArray(spec[list])) throw new ConfigError(`${where}: \`${list}\` must be a list.`);
    }
    if (type === 'choice' && !spec.options?.length) throw new ConfigError(`${where} is a choice without \`options\`.`);
    const configured = entry[name] ?? own.default ?? base.default ?? (type === 'boolean' ? false : undefined);
    if (configured === undefined) throw new ConfigError(`${where} has no value. Set \`${name}:\` or a default.`);
    let value: Value;
    try {
      value = parseValue(spec, configured);
    } catch (err) {
      if (err instanceof ParamError) throw new ConfigError(`${where}: ${err.message}.`);
      throw err;
    }
    out.push({
      name,
      label: spec.label ?? (name === 'port' ? 'Port' : name),
      type,
      base: value,
      primary: spec.primary,
      options: spec.options?.map(String),
      presets: spec.presets?.map(String),
      flag: spec.flag,
      countdown: spec.countdown,
    });
  }
  // A config `primary:` wins over the plugin's.
  const own = Object.entries(declared).find(([, s]) => s?.primary)?.[0];
  if (own) for (const p of out) p.primary = p.name === own;
  return out;
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return (
    !!v &&
    typeof v === 'object' &&
    Object.values(v as object).every((x) => typeof x === 'string')
  );
}

/**
 * Build the spawnable command for a tunnel with the given param values (the
 * current ones by default). With a `plugin`, the plugin supplies the command
 * unless the config sets one explicitly; `${name}` substitution applies either way.
 */
export function resolveCommand(cfg: TunnelConfig, plugin?: Plugin, values: Record<string, Value> = valuesOf(cfg.params)): ResolvedCommand {
  const all = { ...valuesOf(cfg.params), ...values };
  const template = cfg.command ?? plugin?.command({ name: cfg.name, port: portOf(cfg.params, all), params: all, config: { ...cfg, ...all }, facts: {} });
  if (template == null) {
    throw new ConfigError(`Tunnel "${cfg.name}" has no command.`);
  }
  const command = interpolate(template, cfg.params, all).trim();
  return {
    command,
    // Run through a shell so users can write natural command lines.
    file: 'sh',
    args: ['-c', command],
    ready: resolveReady(cfg, plugin),
  };
}

/** Explicit `readyPattern` wins over the plugin's `ready`. */
function resolveReady(cfg: TunnelConfig, plugin?: Plugin): ReadyCheck | undefined {
  if (cfg.readyPattern) return new RegExp(cfg.readyPattern, 'i');
  return plugin?.ready;
}
