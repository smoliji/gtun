# gtun

A two-panel terminal UI to launch, stop and watch tunnels from a single YAML
config. Each tunnel is just a command: `gcloud` IAP tunnels, `cloud-sql-proxy`,
SSH forwards, anything. Quitting shuts every tunnel down.

```
┌ Tunnels ──────────────────────┐┌ Log — orders-db ────────────────────┐
│ ● orders-db             :5432 ││ $ cloud-sql-proxy …:orders-db       │
│ ◐ analytics-pg          :5433 ││ Listening on 127.0.0.1:5432         │
│ ○ cache-redis           :6379 ││ ready for new connections           │
└───────────────────────────────┘└─────────────────────────────────────┘
 ↑↓/jk move · s start/stop · r restart · e port · a all · x stop all · tab/→ log · q quit
```

Status: `○ off`, `◐ connecting`, `● up`, `✗ error`.

## Install

Published to GitHub Packages as `@smoliji/gtun`. Point the scope at the GitHub
registry and authenticate with a GitHub token (a classic PAT with `read:packages`
works), then install globally:

```sh
echo "@smoliji:registry=https://npm.pkg.github.com" >> ~/.npmrc
echo "//npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN" >> ~/.npmrc

npm install -g @smoliji/gtun   # puts `gtun` on your PATH
```

### From source

```sh
pnpm install
pnpm build
pnpm link --global   # optional: puts `gtun` on your PATH
```

Or run without building:

```sh
pnpm dev ./examples/simple/gtun.config.yaml
```

## Usage

```sh
gtun [config]            # positional path
gtun --config <path>     # or explicit flag
gtun                     # auto-detect gtun.config.yaml / gtun.yaml in CWD,
                         # then in ~/.config/gtun/ (or $XDG_CONFIG_HOME/gtun/)
```

## Keys

| Key            | Action                              |
| -------------- | ----------------------------------- |
| `↑`/`↓` `j`/`k`| move selection                      |
| `s` / `Enter`  | start or stop the selected tunnel   |
| `r`            | restart the selected tunnel         |
| `e`            | edit local port (restarts if running; Enter confirm, Esc cancel) |
| `a`            | start all tunnels                   |
| `x`            | stop all tunnels                    |
| `Tab` / `l` / `→` | focus the log panel (see below)  |
| `q` / `Ctrl-C` | quit (stops every tunnel first)     |

The mouse works too: click a tunnel to select it, double-click to start/stop
it, click the log panel to focus it, and the wheel scrolls the log (over the
list it moves the selection). Mouse reporting claims clicks for the TUI — hold
`Shift` (or `Option`/`Alt`, depending on the terminal) to select text natively.

A plugin tunnel may add its own action keys while it is selected (e.g. the
built-in `cloud-sql-proxy` adds `y` copy psql and `o` open client). They show up
in the status bar and never override the keys above.

### Log workspace

The log panel has its own focus. `Tab` (or `l` / `→`) moves focus into it, `Tab`
again (or `Esc` / `h` / `←`) returns to the list. These keys apply only while
the log is focused, so list navigation is unchanged otherwise.

| Key                        | Action                              |
| -------------------------- | ----------------------------------- |
| `j`/`k` `↑`/`↓`            | scroll a line                       |
| `PgUp`/`PgDn` `Ctrl-U`/`Ctrl-D` | scroll a page                  |
| `g` / `G`                  | jump to top / bottom                |
| `f`                        | toggle follow (auto-scroll to newest) |
| `/`                        | search (regex, case-insensitive)    |
| `n` / `N`                  | next / previous match               |
| `Esc`                      | clear search, or return to the list |

Follow is on by default and while the view is at the bottom; scrolling up
suspends it, `G` or `f` resumes it. The header shows `▶ following`, or a yellow
`⏸ paused` while suspended.
In search, type to filter live, `Enter` locks the query, then `n`/`N` jump
between highlighted matches; hidden lines (see plugins) stay hidden.

## Config

See the [`examples/`](examples/) directory — one config per scenario (`gcloud`,
`gcloud-raw`, `gcloud-ssh`, `plugin`, `simple`). Each tunnel has a
`name`, a `command` and a local `port`:

```yaml
tunnels:
  - name: orders-db
    command: cloud-sql-proxy acme-prod:europe-west1:orders-db --port ${port}
    port: 5432
    readyPattern: "Listening on|ready for new connections"
```

- `command` runs via `sh -c`; `${port}` is replaced with the current local port.
- `readyPattern` (optional regex, case-insensitive) is matched against each log
  line to flip the tunnel to `up`. Without it, the tunnel is `up` once it has
  stayed alive briefly.
- `env` (optional) adds environment variables for the process.

Tunnels spawn in their own process group, so child processes (e.g. gcloud's
helpers) are killed cleanly on stop/quit.

### Plugin tunnels

A `plugin:` field pulls the command, ready detection, log coloring and action
keys from a plugin, so you configure the tunnel by its fields instead of writing
the command by hand:

```yaml
tunnels:
  - name: orders-db
    plugin: cloud-sql-proxy
    instance: acme-prod:europe-west1:orders-db
    port: 5432   # optional — cloud-sql-proxy defaults to 5432
```

The built-in `cloud-sql-proxy` plugin builds
`cloud-sql-proxy <instance> --port <port>` (`privateIp: true` adds
`--private-ip`), flips the tunnel to `up` on the listening line, records the
listen address into the log header, colors errors, hides blank lines, and adds
`y` (copy a psql invocation) and `o` (open a client) actions. Log timestamps are
trimmed to just the time (the date repeats on every line) and rendered in a gray
tuned to the terminal background — gtun asks the terminal for its background
color on startup (OSC 11) and falls back to a mid gray when it gets no answer.

`plugin:` is optional and additive — a tunnel with a raw `command:` and no `plugin:`
runs exactly as before. When both are present the explicit `command:` wins;
likewise an explicit `readyPattern:` overrides the plugin's ready check, and
`port:` overrides the plugin's default. Extra keys like `instance:` are passed
through to the plugin.

## Writing a plugin

A plugin is an ES module (`.mjs`) in `~/.config/gtun/plugins/` (respecting
`$XDG_CONFIG_HOME`) that default-exports a `Plugin` object, or an array of them.
gtun scans that directory on startup and registers each by `name`; a user plugin
may override a built-in of the same name. A plugin that throws on import is
disabled with a visible message and the rest of the app keeps running.

The `Plugin` type is published with the package, so authors get autocomplete:

```ts
import type { Plugin } from '@smoliji/gtun';

export interface Plugin {
  name: string;                         // referenced by `plugin:` in the config
  command(ctx: TunnelContext): string;  // the command you'd otherwise hand-write
  defaultPort?: number;                 // used when the config omits `port`
  ready?: RegExp | ((line: string, ctx: TunnelContext) => boolean);
  onLine?(line: LogLine, ctx: TunnelContext): LineAnnotation | void;
  actions?: Action[];                   // key -> action while the tunnel is selected
}
```

`onLine` runs for every log line before it is stored; return a `LineAnnotation`
to set a level (color), rewrite or hide the text, or record `set` facts shown in
the log header. An `Action` returns a string (run via `sh -c`, echoed to the
log), `{ exec, notify }`, or nothing (the action did its work in JS). Action
keys that collide with a reserved key are dropped with a warning.

The built-in `cloud-sql-proxy` is the canonical example. For a minimal
self-contained one, see
[`examples/plugin/plugins/mock-service.mjs`](examples/plugin/plugins/mock-service.mjs)
and its [config](examples/plugin/gtun.config.yaml) — a small plugin that fakes a
local service, so it runs offline. Drop the file into `~/.config/gtun/plugins/`
and adapt it.
