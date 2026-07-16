import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { builtinPlugin, type Plugin, type PluginRegistry } from './plugins/index.js';
import type { Config, ReadyCheck, ResolvedCommand, TunnelConfig } from './types.js';

export class ConfigError extends Error {}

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
  return {
    tunnels: tunnels.map((t, i) => validateTunnel(t, i, names, registry)),
  };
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
    throw new ConfigError(`Tunnel "${name}" uses unknown plugin: ${pluginName}.`);
  }

  const hasCommand = typeof c.command === 'string' && c.command.trim().length > 0;
  if (!hasCommand && !pluginName) {
    throw new ConfigError(`Tunnel "${name}" requires a \`command\`.`);
  }

  const rawPort = c.port ?? plugin?.defaultPort;
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`Tunnel "${name}" has invalid port: ${String(c.port)}.`);
  }

  // Spread first to preserve passthrough keys (e.g. `instance`) for the plugin.
  return {
    ...c,
    name,
    port,
    command: hasCommand ? (c.command as string) : undefined,
    plugin: pluginName,
    readyPattern: typeof c.readyPattern === 'string' ? c.readyPattern : undefined,
    env: isStringRecord(c.env) ? c.env : undefined,
  };
}

function isStringRecord(v: unknown): v is Record<string, string> {
  return (
    !!v &&
    typeof v === 'object' &&
    Object.values(v as object).every((x) => typeof x === 'string')
  );
}

/**
 * Build the spawnable command for a tunnel at the given (possibly edited) port.
 * With a `plugin`, the plugin supplies the command unless the config sets one
 * explicitly; `${port}` substitution applies to the result either way.
 */
export function resolveCommand(cfg: TunnelConfig, port: number, plugin?: Plugin): ResolvedCommand {
  const template = cfg.command ?? plugin?.command({ name: cfg.name, port, config: cfg, facts: {} });
  if (template == null) {
    throw new ConfigError(`Tunnel "${cfg.name}" has no command.`);
  }
  const command = template.replaceAll('${port}', String(port));
  return {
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
