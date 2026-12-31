import type { Param, ParamSpec, Value } from './params.js';

export type TunnelStatus = 'off' | 'connecting' | 'up' | 'error' | 'done';

/** A validated tunnel entry from the YAML config. */
export interface TunnelConfig {
  name: string;
  /** List section; tunnels without `group:` fall into DEFAULT_GROUP. */
  group: string;
  /** Resolved params: the plugin's, the config's `params:` and a top-level `port:`. */
  params: Param[];
  /** Command template. `${name}` is replaced with the param's current value.
   *  Optional when a `plugin` is set — the plugin then supplies the command. */
  command?: string;
  /** Plugin name; pulls command/ready/onLine/actions from the registry. */
  plugin?: string;
  /** Regex that marks the tunnel as `up`, matched against each log line. */
  readyPattern?: string;
  /** Extra env vars passed to the spawned process. */
  env?: Record<string, string>;
  /** Passthrough keys (e.g. `instance`) preserved from the raw entry and handed
   *  to the plugin as `ctx.config`. */
  [key: string]: unknown;
}

export interface Config {
  tunnels: TunnelConfig[];
}

/** A line's ready check: a regex tested per line, or a custom predicate. */
export type ReadyCheck = RegExp | ((line: string, ctx: TunnelContext) => boolean);

/** A spawnable command resolved from a TunnelConfig + current params. */
export interface ResolvedCommand {
  /** The command line as the user would type it. */
  command: string;
  file: string;
  args: string[];
  ready?: ReadyCheck;
}

// --- Public plugin API (imported by plugin authors) ---

export interface Plugin {
  /** Name referenced by `plugin:` in the config. */
  name: string;

  /** Build the shell command from the config entry + current params —
   *  what you'd otherwise write by hand in `command:`. */
  command(ctx: TunnelContext): string;

  /** Params this plugin takes. The config sets them by name at the top level
   *  (`instance: …`) or overrides label and default under `params:`. */
  params?: Record<string, ParamSpec>;

  /** Default local port; shorthand for a `port` param with this default. */
  defaultPort?: number;

  /** When to flip the tunnel to `up`: a RegExp tested against each line,
   *  or a predicate for custom logic. */
  ready?: RegExp | ((line: string, ctx: TunnelContext) => boolean);

  /** Called for every log line before it is stored/rendered. Return an
   *  annotation to color / rewrite / hide the line or record a fact; return
   *  nothing to leave it as-is. Exceptions are caught and the line kept. */
  onLine?(line: LogLine, ctx: TunnelContext): LineAnnotation | void;

  /** Key -> action available while this tunnel is selected. */
  actions?: Action[];
}

export interface TunnelContext {
  name: string; // tunnel name from config
  port?: number; // current (possibly edited) local port, when the tunnel has one
  params: Record<string, Value>; // current param values by name
  config: Record<string, unknown>; // config entry with current param values merged in
  facts: Record<string, string>; // facts recorded via annotations so far
}

export interface LogLine {
  text: string;
  stream: 'out' | 'err' | 'sys';
}

export interface LineAnnotation {
  level?: 'ok' | 'warn' | 'error' | 'info'; // semantic -> color
  text?: string; // replace displayed text
  hide?: boolean; // drop the line from the log
  set?: Record<string, string>; // record facts shown in the header
  /** Render the first N characters of the displayed text dim (e.g. a timestamp prefix). */
  dimPrefix?: number;
}

export interface Action {
  key: string; // single key while the tunnel is selected
  label: string; // shown in the status bar / actions hint
  /** Do the thing. Return a string -> gtun runs it via `sh -c` and echoes it
   *  into the log; return { exec, notify }; or do it in JS and return void. */
  run(ctx: TunnelContext): string | ActionResult | void;
}

export interface ActionResult {
  exec?: string; // shell command to run via sh -c
  notify?: string; // status-bar toast
}
