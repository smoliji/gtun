// Named, typed tunnel parameters: declared by a plugin or under `params:` in the
// config, edited for the session in the UI, interpolated into the command as ${name}.

export type ParamType = 'string' | 'number' | 'port' | 'boolean' | 'choice' | 'duration';
export type Value = string | number | boolean;

export const PARAM_TYPES: ParamType[] = ['string', 'number', 'port', 'boolean', 'choice', 'duration'];

/** A parameter as declared in YAML or by a plugin. */
export interface ParamSpec {
  type?: ParamType;
  label?: string;
  default?: Value;
  /** Show this param's value in the tunnel list. */
  primary?: boolean;
  /** choice: the allowed values. */
  options?: string[];
  /** duration: quick picks in the editor, e.g. [30m, 1h, 2h]. */
  presets?: string[];
  /** boolean: the text put into the command when on; nothing when off. */
  flag?: string;
  /** duration: show the time left while the tunnel is up. */
  countdown?: boolean;
}

export interface Param {
  name: string;
  label: string;
  type: ParamType;
  /** The configured value: the YAML value, else the declared default. */
  base: Value;
  /** Session value; set only after an edit that differs from base. */
  value?: Value;
  primary?: boolean;
  options?: string[];
  presets?: string[];
  flag?: string;
  countdown?: boolean;
}

export const current = (p: Param): Value => p.value ?? p.base;
export const isEdited = (p: Param): boolean => p.value !== undefined && p.value !== p.base;

export function display(p: Param, v: Value = current(p)): string {
  if (p.type === 'boolean') return v ? 'on' : 'off';
  if (p.type === 'duration') return formatDuration(toSeconds(v) ?? 0);
  return String(v);
}

/** The one value shown in the list: an explicit primary, else the port, else the only param. */
export function primaryParam(params: Param[]): Param | undefined {
  return params.find((x) => x.primary) ?? params.find((x) => x.type === 'port') ?? (params.length === 1 ? params[0] : undefined);
}

export function primaryText(params: Param[]): string {
  const p = primaryParam(params);
  if (!p) return '';
  return p.type === 'port' ? `:${display(p)}` : display(p);
}

export function portOf(params: Param[], values: Record<string, Value> = {}): number | undefined {
  const p = params.find((x) => x.type === 'port');
  return p ? Number(values[p.name] ?? current(p)) : undefined;
}

export function valuesOf(params: Param[]): Record<string, Value> {
  return Object.fromEntries(params.map((p) => [p.name, current(p)]));
}

/** `90` (seconds), `45m`, `1h30m`, `2h` -> seconds; undefined when it does not parse. */
export function toSeconds(v: Value): number | undefined {
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  if (!m || s === '') return undefined;
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

export function formatDuration(s: number): string {
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (!h) return `${m}m`;
  return m ? `${h}h${m}m` : `${h}h`;
}

/** Uptime and countdown text: minutes are enough, the first minute reads `<1m`. */
export function duration(s: number): string {
  if (s < 60) return '<1m';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
}

/** Thrown with a message that already names the problem; the caller adds the tunnel. */
export class ParamError extends Error {}

/** Checks and normalizes a raw value for the param's type. */
export function parseValue(spec: Pick<ParamSpec, 'options'> & { type: ParamType }, raw: unknown): Value {
  switch (spec.type) {
    case 'port': {
      const n = Number(raw);
      if (raw === '' || !Number.isInteger(n) || n < 1 || n > 65535) throw new ParamError(`${String(raw)} is not a valid port (1-65535)`);
      return n;
    }
    case 'number': {
      const n = Number(raw);
      if (raw === '' || !Number.isFinite(n)) throw new ParamError(`${String(raw)} is not a number`);
      return n;
    }
    case 'boolean':
      if (typeof raw === 'boolean') return raw;
      if (raw === 'true' || raw === 'false') return raw === 'true';
      throw new ParamError(`${String(raw)} is not true or false`);
    case 'choice': {
      const options = (spec.options ?? []).map(String);
      if (!options.includes(String(raw))) throw new ParamError(`"${String(raw)}" is not one of: ${options.join(', ')}`);
      return String(raw);
    }
    case 'duration':
      if (toSeconds(raw as Value) === undefined) throw new ParamError(`"${String(raw)}" is not a duration, use e.g. 90, 45m, 1h30m`);
      return String(raw);
    default:
      return String(raw);
  }
}

/** The text a value puts into a command. */
export function commandText(p: Param, v: Value): string {
  if (p.type === 'duration') return String(toSeconds(v) ?? 0);
  if (p.type === 'boolean') return p.flag !== undefined ? (v ? p.flag : '') : String(v);
  return String(v);
}

/** Replaces ${name} for every declared param; anything else (shell variables) stays. */
export function interpolate(template: string, params: Param[], values: Record<string, Value>): string {
  let out = template;
  for (const p of params) {
    const text = commandText(p, values[p.name] ?? current(p));
    // An empty value takes the space before it along, so an off flag leaves no gap.
    if (text === '') out = out.split(` \${${p.name}}`).join('');
    out = out.split(`\${${p.name}}`).join(text);
  }
  return out;
}
