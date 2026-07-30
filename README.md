<div align="center">

# gtun

**Every tunnel in one place, one keystroke away.**

A two-panel terminal UI for the tunnels you juggle every day: `gcloud` IAP,
`cloud-sql-proxy`, SSH forwards, whatever you can run from a shell. Start them,
stop them, watch their logs. Quit gtun and every tunnel goes down with it.

</div>

```
╭───────────────────────╮╭────────────────────────────────────────────────────────────╮
│ Tunnels               ││ Log — orders-db                                ▶ following │
│                       ││                                                            │
│ ● orders-db     :5432 ││ $ cloud-sql-proxy acme-prod:eu-west1:orders-db --port 5432 │
│ ◐ analytics-pg  :5433 ││ Listening on 127.0.0.1:5432                                │
│ ○ cache-redis   :6379 ││ ready for new connections                                  │
│ ✓ migrate-job   :5000 ││                                                            │
│ ✗ legacy-api    :8080 ││                                                            │
╰───────────────────────╯╰────────────────────────────────────────────────────────────╯
 ↑↓/jk move · s start/stop · r restart · e port · a all · x stop all · tab/→ log · q quit
```

<div align="center"><sub>

`○ off` · `◐ connecting` · `● up` · `✓ done` · `✗ error`

</sub></div>

<div align="center">

**[▶ Try the interactive demo](https://smoliji.github.io/gtun/)**

</div>

- **One screen.** Every tunnel's status and its log, side by side.
- **Just a command.** A tunnel is a shell line with `${port}` in it. No wrapper process, nothing extra to install.
- **Clean shutdown.** Each tunnel runs in its own process group, so quitting takes the whole tree down with it.
- **Plugins** for the tools you run constantly. `cloud-sql-proxy` ships built in.

## Quick start

You don't need any cloud access to try it. The bundled demo runs a few local
processes so you can poke at the UI right away:

```sh
git clone https://github.com/smoliji/gtun && cd gtun
pnpm install && pnpm dev examples/simple/gtun.config.yaml
```

Move with `↑↓`, press `s` to start a tunnel, `Tab` to drop into its log.

## Configure

A config is a list of tunnels. Each one has a `name`, a `command` and a local `port`:

```yaml
tunnels:
  - name: orders-db
    command: cloud-sql-proxy acme-prod:europe-west1:orders-db --port ${port}
    port: 5432
    readyPattern: "Listening on|ready for new connections"
```

- `command` runs through `sh -c`. `${port}` is replaced with the current local port, which you can change live with `e`.
- `readyPattern` is an optional case-insensitive regex. The first log line it matches flips the tunnel to `● up`. Leave it out and a tunnel counts as up once it has stayed alive for a moment.
- `env` is an optional map of extra environment variables.

gtun looks for `gtun.config.yaml` (or `gtun.yaml`) in the current directory, then
in `~/.config/gtun/`. Or just pass a path: `gtun path/to/config.yaml`.

More scenarios (raw `gcloud`, an SSH jump box, plugins) live in
[`examples/`](examples/).

## Keys

| Key             | Action                                |
| --------------- | ------------------------------------- |
| `↑` `↓` `j` `k` | move selection                        |
| `s` / `Enter`   | start or stop the tunnel              |
| `r`             | restart                               |
| `e`             | edit local port (restarts if running) |
| `a` / `x`       | start all / stop all                  |
| `Tab` `l` `→`   | focus the log panel                   |
| `q` / `Ctrl-C`  | quit (stops every tunnel first)       |

The mouse works too: click to select, double-click to start or stop, click the
log to focus it, wheel to scroll. Hold `Shift` (or `Option`/`Alt`, depending on
your terminal) to select text natively instead.

<details>
<summary><b>Log workspace</b>: scrollback, follow and search inside the log panel</summary>

<br>

`Tab` (or `l` / `→`) moves focus into the log. `Tab` again (or `Esc` / `h` /
`←`) hands it back to the list. These keys only do anything while the log is
focused, so list navigation is untouched otherwise.

| Key                             | Action                                |
| ------------------------------- | ------------------------------------- |
| `j` `k` `↑` `↓`                 | scroll a line                         |
| `PgUp` `PgDn` `Ctrl-U` `Ctrl-D` | scroll a page                         |
| `g` / `G`                       | jump to top / bottom                  |
| `f`                             | toggle follow (auto-scroll to newest) |
| `/`                             | search (regex, case-insensitive)      |
| `n` / `N`                       | next / previous match                 |
| `Esc`                           | clear search, or return to the list   |

Follow stays on while you're sitting at the bottom of the log. Scroll up and it
pauses; `G` or `f` turns it back on. The header shows `▶ following`, or a yellow
`⏸ paused` while it's suspended. In search, type to filter live, press `Enter` to
lock the query, then walk between matches with `n`/`N`.

</details>

## Plugins

A `plugin:` field pulls the command, ready detection, log coloring and action
keys out of a plugin, so you describe a tunnel with a few fields instead of
hand-writing the command:

```yaml
tunnels:
  - name: orders-db
    plugin: cloud-sql-proxy
    instance: acme-prod:europe-west1:orders-db
    port: 5432   # optional, defaults to 5432
```

The built-in `cloud-sql-proxy` plugin builds the command from `instance` (set
`privateIp: true` to add `--private-ip`), marks the tunnel up on the listening
line, colors errors, trims and dims the log timestamps, and binds `y` (copy a
psql invocation) and `o` (open a client) while the tunnel is selected. Plugin
keys show up in the status bar and can't clobber the keys above.

`plugin:` is additive. A tunnel with a plain `command:` behaves exactly as it did
before, and anything you set explicitly (`command:`, `readyPattern:`, `port:`)
wins over the plugin's version.

<details>
<summary><b>Writing a plugin</b>: one typed <code>.mjs</code> module</summary>

<br>

Drop an ES module into `~/.config/gtun/plugins/` (it respects `$XDG_CONFIG_HOME`)
that default-exports a `Plugin`, or an array of them. gtun scans the directory at
startup and registers each by `name`. A user plugin can shadow a built-in of the
same name, and one that throws while importing is disabled with a visible message
instead of taking the whole app down. The `Plugin` type ships with the package,
so you get autocomplete:

```ts
import type { Plugin } from '@smoliji/gtun';

export default {
  name: 'cloud-sql-proxy',                // referenced by `plugin:` in the config
  command: (ctx) => `cloud-sql-proxy ${ctx.config.instance} --port ${ctx.port}`,
  defaultPort: 5432,                      // used when the config omits `port`
  ready: /Listening on/,                  // RegExp, or (line, ctx) => boolean
  onLine: (line, ctx) => { /* color, rewrite, hide, or record a header fact */ },
  actions: [/* key -> action while the tunnel is selected */],
} satisfies Plugin;
```

`onLine` runs on every log line before it's stored. Return a `LineAnnotation` to
set a color level, rewrite or hide the text, or record a fact for the log header.
An `Action` returns a shell string (gtun runs it through `sh -c` and echoes it),
an `{ exec, notify }` object, or nothing at all when it already did its work in
JS.

The built-in `cloud-sql-proxy` is the reference implementation. For something
minimal that runs offline, copy
[`examples/plugin/plugins/mock-service.mjs`](examples/plugin/plugins/mock-service.mjs)
into `~/.config/gtun/plugins/` and hack on it.

</details>

## Install

Published to GitHub Packages as `@smoliji/gtun`. Point the scope at the registry,
authenticate with a GitHub token (a classic PAT with `read:packages` does the
job), then install it globally:

```sh
echo "@smoliji:registry=https://npm.pkg.github.com" >> ~/.npmrc
echo "//npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN" >> ~/.npmrc

npm install -g @smoliji/gtun   # puts `gtun` on your PATH
```

From source: `pnpm install && pnpm build && pnpm link --global`.

---

<div align="center"><sub>

Requires Node ≥ 22 · [Changelog](CHANGELOG.md)

</sub></div>
