# gtun v2 — typed tunnels + plugins + log workspace

Design spec. Approved in brainstorming 2026-07-16.

## Goal

Keep the current two-panel TUI concept, raise terminal DX on three fronts:

1. **Typed tunnels + plugins** — a `plugin:` field pulls in a plugin that supplies
   command scaffolding, ready detection, per-line log processing and key-bound
   actions, so per-tunnel boilerplate written by hand today comes from the type.
2. **Log workspace** — the log panel gains scrollback, follow toggle and search,
   turning it from a truncated tail into something you can actually read back.
3. **A flagship built-in type** — `cloud-sql-proxy`, doubling as the reference
   plugin.

Everything is additive and backward compatible: `plugin:` is optional; an existing
config with a raw `command:` runs unchanged.

## Non-goals (v2)

- No out-of-process / declarative plugin formats. Plugins are in-process JS only.
- No auto-restart, port-in-use detection, session restore, combined `∑ all` log,
  wrap toggle, timestamps. Deferred; not in this cut.
- No extra built-in types beyond `cloud-sql-proxy`.

## Plugin architecture

### What a plugin is

A plugin is an ES module (`.mjs`) that default-exports a `Plugin` object (or an
array of them). Plugins live in `~/.config/gtun/plugins/` (respecting
`$XDG_CONFIG_HOME`). Built-in types ship compiled inside gtun and register under
the same registry.

Chosen over declarative-YAML and out-of-process-executable approaches because the
runtime is already Node and per-line processing in JS is the point.

### The `Plugin` interface

Shipped as a public TS type so authors get autocomplete
(`import type { Plugin } from '@smoliji/gtun'`).

```ts
export interface Plugin {
  /** Type name referenced by `plugin:` in the config. */
  name: string;

  /** Build the shell command from the config entry + resolved port —
   *  what you'd otherwise write by hand in `command:`. */
  command(ctx: TunnelContext): string;

  /** Default local port when the config omits one. */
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
  name: string;                     // tunnel name from config
  port: number;                     // current (possibly edited) local port
  config: Record<string, unknown>;  // raw config entry — plugin reads its own fields
  facts: Record<string, string>;    // facts recorded via annotations so far
}

export interface LogLine {
  text: string;
  stream: 'out' | 'err' | 'sys';
}

export interface LineAnnotation {
  level?: 'ok' | 'warn' | 'error' | 'info'; // semantic -> color
  text?: string;                             // replace displayed text
  hide?: boolean;                            // drop the line from the log
  set?: Record<string, string>;              // record facts shown in the header
}

export interface Action {
  key: string;   // single key while the tunnel is selected
  label: string; // shown in the status bar / actions hint
  /** Do the thing. Return a string -> gtun runs it via `sh -c` and echoes it
   *  into the log; return { exec, notify }; or do it in JS and return void. */
  run(ctx: TunnelContext): string | ActionResult | void;
}

export interface ActionResult {
  exec?: string;   // shell command to run via sh -c
  notify?: string; // status-bar toast
}
```

### Action execution model ("both")

When a mapped key is pressed on the selected tunnel, gtun calls `run(ctx)`:

- returns a **string** -> run it via `sh -c`, echo the command into the tunnel log
- returns **`{ exec, notify }`** -> run `exec` (if any), flash `notify` (if any)
- returns **void** -> the plugin already did its work in JS

Action-spawned commands are one-shot side effects (clipboard, open a client),
not tracked as tunnels. Errors surface as a `sys` error line + a status toast.

### The flagship built-in: `cloud-sql-proxy`

```js
export default {
  name: 'cloud-sql-proxy',
  defaultPort: 5432,
  command: ({ config, port }) => `cloud-sql-proxy ${config.instance} --port ${port}`,
  ready: /Listening on|ready for new connections/i,

  onLine(line) {
    const m = /Listening on (\S+)/.exec(line.text);
    if (m) return { level: 'ok', set: { addr: m[1] } };
    if (/\b(error|refused|denied)\b/i.test(line.text)) return { level: 'error' };
    if (/^\s*$/.test(line.text)) return { hide: true };
  },

  actions: [
    { key: 'y', label: 'copy psql',
      run: ({ port }) => `printf 'psql "host=127.0.0.1 port=${port}"' | pbcopy` },
    { key: 'o', label: 'open client',
      run: ({ port }) => `open 'mysql://127.0.0.1:${port}'` },
  ],
};
```

Config using it:

```yaml
tunnels:
  - name: userapi-sql
    plugin: cloud-sql-proxy
    instance: box-now-production:europe-west1:userapi-db
    port: 5432
```

## How gtun applies a type

- **Registry / loading.** On startup gtun builds a registry: built-in types
  first, then scans `~/.config/gtun/plugins/*.mjs` and dynamically imports each,
  registering by `name`. A plugin that throws on import is disabled with a
  visible message; it does not bring down the TUI. A user plugin may override a
  built-in of the same name (documented).
- **Config resolution.** `validateTunnel` accepts `type` (optional string). When
  present, the plugin must exist in the registry, else `ConfigError`. `command`
  becomes optional when a `type` is given (the plugin supplies it); an explicit
  `command` in the config still wins over the plugin's. `port` falls back to the
  plugin's `defaultPort`. Unknown extra keys (e.g. `instance`) are preserved and
  passed to the plugin as `config`.
- **Command build.** `resolveCommand` asks the plugin for the command string when
  a type is set, otherwise uses the literal `command` as today. `${port}`
  substitution still applies to the resulting string, so plugins and raw configs
  behave the same.
- **Ready detection.** A plugin `ready` (regex or predicate) takes the place of
  `readyPattern`. An explicit `readyPattern` in the config still wins.
- **Per-line pipeline.** Each line from stdout/stderr passes through the plugin's
  `onLine` before being stored. The returned annotation sets the line's level
  (color), optional rewritten text, hide flag, and merges `set` facts into the
  tunnel's `facts`. `onLine` runs in a try/catch; a throw keeps the raw line.
- **Facts.** `facts` render in the log panel header:
  `Log — userapi-sql · 127.0.0.1:5432`.
- **Actions.** Action keys fire while the list is focused (a tunnel is selected)
  and are listed in the status bar. They must not collide with reserved keys —
  list nav/control (`s r e a x q j k` + arrows) or the log-workspace keys
  (`Tab l / f n N g G h` + Esc); a colliding action key is dropped with a warning.

## Log workspace

The log panel gains a focus/scroll model. Two focus targets: the tunnel list
(default, today's behavior) and the log panel.

- **Focus.** `Tab` (or `l`) moves focus into the log; `Tab` again (or `Esc`,
  `h`) back to the list. Focus is shown in the panel border/title.
- **Scrollback.** With the log focused: `j`/`k` and `↑`/`↓` scroll a line,
  `PgUp`/`PgDn` (or `Ctrl-U`/`Ctrl-D`) a page, `g`/`G` to top/bottom. The log
  buffer already caps at 500 lines; scrolling windows over it.
- **Follow.** Follow (auto-scroll to newest) is on by default and while at the
  bottom. Scrolling up suspends follow; `G` or `f` re-enables it. Header shows
  `▶ follow` / `⏸ follow`.
- **Search.** `/` opens a search input; typing filters to a live regex
  (case-insensitive). `Enter` locks it, `n`/`N` jump between matches (match is
  centered), matches are highlighted. `Esc` clears. Search composes with the
  plugin's `hide` (hidden lines stay hidden).

New keys only apply when the log is focused, so list navigation is unchanged when
the list is focused. The status bar switches its hint set by focus target.

## Component boundaries

- `src/types.ts` — add `Plugin`, `TunnelContext`, `LogLine` (moves here from
  tunnel.ts or re-exported), `LineAnnotation`, `Action`, `ActionResult`; extend
  `TunnelConfig` with optional `type` and passthrough fields.
- `src/plugins/` — new. `index.ts` (registry: load built-ins + scan user dir,
  isolate failures), `builtin/cloud-sql-proxy.ts` (flagship). Public type surface
  re-exported for authors.
- `src/config.ts` — `type` validation, plugin-aware `resolveCommand`, defaults
  from the plugin.
- `src/tunnel.ts` — run `onLine` in the data path; store per-line level + facts;
  keep annotations attached to `LogLine`.
- `src/ui/App.tsx` — focus state (list vs log), route keys by focus, expose
  plugin actions, wire search state.
- `src/ui/LogPanel.tsx` — scroll window, follow indicator, search box + match
  highlight, facts in header, per-line level colors.
- `src/ui/TunnelList.tsx` — unchanged except it no longer owns all keys.

## Error handling

- Plugin import failure -> disabled, `sys`-level message in a startup notice /
  the affected tunnel's log; other plugins and the TUI continue.
- `onLine` / `ready` / `run` throwing -> caught; line kept raw / ready falls back
  / action reports the error as a toast + `sys` line.
- `type` referencing an unknown plugin -> `ConfigError` at load (fail fast, like
  today's config errors).
- Action key colliding with a core key -> dropped, warned once.

## Testing

- **Config:** `type` resolves command + defaultPort; explicit `command`/`port`/
  `readyPattern` override the plugin; unknown `type` errors; passthrough fields
  reach `config`.
- **Plugin registry:** built-ins load; a throwing user plugin is isolated; user
  plugin overrides a built-in by name.
- **onLine pipeline:** level/color, text rewrite, hide, facts accumulation;
  throwing `onLine` keeps the raw line.
- **cloud-sql-proxy:** command shape, ready regex, the three onLine rules, action
  strings.
- **Log workspace (ink-testing-library):** focus toggles key routing; scroll
  windows the buffer; follow suspends on scroll-up and resumes on `G`; `/`
  filters and `n`/`N` move the match.
- **Actions:** string -> exec + echo; `{notify}` -> toast; void -> no exec;
  colliding key dropped.

## Docs

- README: `plugin:` config section, the `cloud-sql-proxy` example, log workspace
  keys, and a "writing a plugin" section pointing at the shipped type.
- Ship `examples/plugins/cloud-sql-proxy.mjs`-style reference (the built-in is
  the canonical example) and the `Plugin` TS type in the published package.
- CHANGELOG entry.
