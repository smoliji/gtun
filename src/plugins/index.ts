import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin } from '../types.js';
import cloudSqlProxy from './builtin/cloud-sql-proxy.js';

export type { Plugin, TunnelContext, LogLine, LineAnnotation, Action, ActionResult } from '../types.js';

const BUILTINS: Plugin[] = [cloudSqlProxy];

/** A built-in type, resolvable without scanning the user plugin dir. */
export function builtinPlugin(name: string): Plugin | undefined {
  return BUILTINS.find((p) => p.name === name);
}

export interface PluginLoadError {
  /** File that failed to load. */
  source: string;
  message: string;
}

export interface PluginRegistry {
  get(name: string): Plugin | undefined;
  names(): string[];
  /** Plugins that failed to import; the app keeps running without them. */
  errors: PluginLoadError[];
}

/** User plugin directory: ~/.config/gtun/plugins, honoring $XDG_CONFIG_HOME. */
export function pluginsDir(): string {
  const base = process.env.XDG_CONFIG_HOME || resolve(homedir(), '.config');
  return resolve(base, 'gtun', 'plugins');
}

/**
 * Build the registry: built-ins first, then every *.mjs / *.js in `dir`.
 * A user plugin overrides a built-in of the same name. A plugin that throws on
 * import is recorded in `errors` and skipped — it never takes down the app.
 */
export async function loadPlugins(dir = pluginsDir()): Promise<PluginRegistry> {
  const map = new Map<string, Plugin>();
  const errors: PluginLoadError[] = [];

  for (const p of BUILTINS) map.set(p.name, p);

  if (existsSync(dir)) {
    for (const file of readdirSync(dir).sort()) {
      if (!/\.(mjs|js)$/.test(file)) continue;
      try {
        const mod = await import(pathToFileURL(join(dir, file)).href);
        const exported = (mod as { default?: unknown }).default;
        const plugins = Array.isArray(exported) ? exported : [exported];
        for (const candidate of plugins) {
          if (!isPlugin(candidate)) {
            errors.push({ source: file, message: 'default export is not a Plugin' });
            continue;
          }
          map.set(candidate.name, candidate);
        }
      } catch (err) {
        errors.push({ source: file, message: (err as Error).message });
      }
    }
  }

  return {
    get: (name) => map.get(name),
    names: () => [...map.keys()],
    errors,
  };
}

function isPlugin(v: unknown): v is Plugin {
  return (
    !!v &&
    typeof v === 'object' &&
    typeof (v as Plugin).name === 'string' &&
    typeof (v as Plugin).command === 'function'
  );
}
