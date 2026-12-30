<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
    <img src="assets/wordmark-light.svg" alt="gtun" width="156">
  </picture>
</p>

<p align="center">
  Every tunnel you need today, in one terminal window.<br>
  Start, stop and watch <code>gcloud</code> IAP, <code>cloud-sql-proxy</code>, SSH forwards or any shell command from one YAML file.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-light.svg">
    <img alt="gtun with six tunnels in three groups: two databases up, one connecting, a redis forward off, a failed IAP tunnel and a finished migration job. The selection moves down to the redis forward, → enters its params, ↑ selects the zone, Enter opens it, → picks the next zone and Enter applies it, so the command preview and the list mark the change. ← returns to the list, the selection moves to the failed tunnel and ? opens the key reference. The bar under the window lights each key as it is pressed." src="assets/demo-light.svg" width="876">
  </picture>
  <br>
  <sub>Made-up tunnels, rendered by <a href="assets/demo/make.sh">assets/demo/make.sh</a> · <a href="https://smoliji.github.io/gtun/">interactive demo</a></sub>
</p>

Each tunnel is a shell command with `${port}` (or any other named param) in it,
so gtun needs no wrapper and nothing extra installed. Every tunnel runs in its own process group, and
quitting gtun takes all of them down with their children. Plugins add ready
detection, log coloring and keys for the tools you run every day;
`cloud-sql-proxy` ships built in.

`○` off · `◐` connecting · `●` up · `✓` done · `✗` error

## Try it

You need Node 22 or newer and pnpm. No cloud access is needed: the bundled
example runs a few local processes.

```sh
git clone https://github.com/smoliji/gtun && cd gtun
pnpm install && pnpm dev examples/simple/gtun.config.yaml
```

Move with <kbd>↑</kbd> <kbd>↓</kbd>, press <kbd>Enter</kbd> to start a tunnel, <kbd>→</kbd> to change its params and <kbd>Tab</kbd> to read its log.

## Configure

A config is a list of tunnels. Each one has a `name` and a `command`:

```yaml
tunnels:
  - name: orders-db
    group: acme
    command: cloud-sql-proxy acme-prod:europe-west1:orders-db --port ${port}
    port: 5432
    readyPattern: "Listening on|ready for new connections"
```

- `command` runs through `sh -c`. `${port}` and every other declared param is replaced with its current value; anything else, such as `$HOME`, is left to the shell.
- `port` is optional. It is shorthand for a param of type `port` and is what the list shows next to the name. Only one process can listen on a local port, so starting a second tunnel on a port that another one holds fails right away; <kbd>S</kbd> stops the holder and starts the new one.
- `group` is optional. Tunnels without one fall into `default`. Groups are listed in the order their first tunnel appears in the file.
- `readyPattern` is an optional case-insensitive regex. The first log line it matches flips the tunnel to `● up`. Leave it out and a tunnel counts as up once it has stayed alive for a moment.
- `env` is an optional map of extra environment variables.

### Params

`params` declares named values a command takes. Each shows in the right panel
with its label and default, and can be changed there for the session (the file
is never rewritten). A running tunnel restarts only when the change alters its
command.

```yaml
  - name: stage-redis
    command: 'gcloud compute ssh ${vm} --zone=${zone} --ssh-flag="-N -L ${port}:10.0.0.7:6379"'
    port: 6379
    params:
      vm: { label: Jump host, default: jumper }
      zone: { type: choice, label: Zone, options: [europe-west3-a, europe-west3-c], default: europe-west3-c }

  - name: caffeinate
    command: caffeinate -u -t ${awake}
    params:
      awake: { type: duration, label: Stay awake for, default: 1h, presets: [30m, 1h, 2h], countdown: true }
```

| Type       | Value                       | Edited with                       | In the command                |
| ---------- | --------------------------- | --------------------------------- | ----------------------------- |
| `string`   | any text (the default type) | typing                            | as written                    |
| `number`   | a number                    | digits, `←` `→` step by one       | as written                    |
| `port`     | 1–65535                     | digits, `←` `→` step by one       | as written                    |
| `boolean`  | `true` / `false`            | `Space` or `←` `→`                | `flag:` text when on, else nothing (`true`/`false` without a flag) |
| `choice`   | one of `options`            | `←` `→`, or `1`–`9`               | as written                    |
| `duration` | `90`, `45m`, `1h30m`        | `←` `→` through `presets`, typing | seconds                       |

`label` names the param in the panel, `default` is its value (a top-level key of
the same name, like `port: 5432`, sets it too). `primary: true` picks the param
the list shows; without it the list shows the port, or the only param.
`countdown: true` on a duration shows the time left while the tunnel is up.

gtun looks for `gtun.config.yaml` (or `gtun.yaml`) in the current directory, then
in `~/.config/gtun/`. Or just pass a path: `gtun path/to/config.yaml`.

More scenarios (raw `gcloud`, an SSH jump box, plugins) live in
[`examples/`](examples/).

## Keys

| Key             | Action                                                  |
| --------------- | ------------------------------------------------------- |
| `↑` `↓` `j` `k` | move selection                                          |
| `Enter` / `s`   | start or stop the tunnel                                |
| `S`             | force start: stop the tunnel that holds the port first  |
| `r`             | restart                                                 |
| `a` / `x`       | start all (skipping held ports) / stop all              |
| `→` `l` `Tab`   | into the params                                         |
| `c`             | open the config file in its default app                 |
| `?`             | all keys                                                |
| `q` / `Ctrl-C`  | quit (stops every tunnel first)                         |

In the params, `↑` `↓` move between fields and `Enter` opens one. Change the
value, then `Enter` applies it and you are back to moving; `Esc` cancels.
`Ctrl-R` puts the configured value back. `←` or `Esc` returns to the list, `Tab`
goes on to the log. Changed values are marked with `*`.

The mouse works too: click to select, double-click to start or stop, click a
param to select it and again to edit it, wheel to move or scroll. Hold `Shift`
(or `Option`/`Alt`, depending on your terminal) to select text natively instead.

<details>
<summary><b>Log</b>: scrollback, follow and search</summary>

<br>

`Tab` from the params (or from a tunnel without params) focuses the log; `Esc`,
`←` or `Tab` hand it back to the list.

| Key                             | Action                                |
| ------------------------------- | ------------------------------------- |
| `j` `k` `↑` `↓`                 | scroll a line                         |
| `PgUp` `PgDn` `Ctrl-U` `Ctrl-D` | scroll a page                         |
| `g` / `G`                       | jump to top / bottom                  |
| `f`                             | toggle follow (auto-scroll to newest) |
| `/`                             | filter the log (case-insensitive)     |
| `Esc`                           | clear the filter, or return to the list |

Follow stays on while you're sitting at the bottom of the log. Scroll up and it
pauses; `G` or `f` turns it back on. The panel shows `▶ following`, or a yellow
`⏸ paused` while it's suspended. In search, type to filter live and press `Enter`
to keep the filter while you scroll.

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
    port: 5433   # optional, defaults to 5432
```

The built-in `cloud-sql-proxy` plugin declares three params: `instance`,
`privateIp` (adds `--private-ip`) and `port` (default 5432). It marks the tunnel
up on the listening line, colors errors, trims and dims the log timestamps, and
binds `y` (copy a `psql`, or `mysql` on port 3306, invocation) and `o` (open a
client) while the tunnel is selected. Plugin keys show up in the footer and
can't clobber the keys above.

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
  params: {                               // shown and edited in the right panel
    instance: { label: 'Instance' },
    port: { type: 'port', label: 'Port', default: 5432 },
  },
  command: (ctx) => `cloud-sql-proxy ${ctx.params.instance} --port ${ctx.params.port}`,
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

Tested on Node 22, 24 and 26 · [Changelog](CHANGELOG.md)

</sub></div>
