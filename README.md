<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-dark.svg">
    <img src="assets/wordmark-light.svg" alt="gtun" width="156">
  </picture>
</p>

gtun runs the tunnels listed in a YAML file and shows their state and logs in
one terminal window. A tunnel is any long-running shell command: a `gcloud` IAP
tunnel, `cloud-sql-proxy`, an SSH forward.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-light.svg">
    <img alt="gtun screenshot" src="assets/demo-light.svg" width="876">
  </picture>
  <br>
  <sub>Rendered by <a href="assets/demo/make.sh">assets/demo/make.sh</a> · <a href="https://smoliji.github.io/gtun/">interactive demo</a></sub>
</p>

## Install

gtun needs Node 22 or newer. The package is on GitHub Packages, which requires a
GitHub token with `read:packages` even for public packages:

```sh
echo "@smoliji:registry=https://npm.pkg.github.com" >> ~/.npmrc
echo "//npm.pkg.github.com/:_authToken=YOUR_GITHUB_TOKEN" >> ~/.npmrc
npm install -g @smoliji/gtun
```

Or from a clone, with pnpm:

```sh
pnpm install && pnpm build && pnpm link --global
```

`pnpm dev examples/simple/gtun.config.yaml` runs it without building. That
config only starts local processes (it uses `python3` and `sleep`).

## Config

```yaml
tunnels:
  - name: orders-db
    group: acme
    command: cloud-sql-proxy acme-prod:europe-west1:orders-db --port ${port}
    port: 5432
    readyPattern: "Listening on|ready for new connections"
    env:
      GOOGLE_APPLICATION_CREDENTIALS: /path/to/key.json
```

`gtun path/to/config.yaml` uses that file. Without an argument gtun looks for
`gtun.config.yaml` or `gtun.yaml` in the current directory and then in
`~/.config/gtun/`. The file is read once at startup.

Only `name` and `command` are required. The command runs through `sh -c` in its
own process group. Stopping a tunnel sends SIGTERM to the group, then SIGKILL if
it is still alive after four seconds, and quitting gtun stops every tunnel first.

A tunnel is `◐` connecting until a log line matches `readyPattern`, a
case-insensitive regex, and then `●` up. Without a pattern it counts as up after
1.5 seconds alive. Exit code 0 ends in `✓` done, any other exit in `✗` error.

`port` is the local port the tunnel listens on. gtun refuses to start a tunnel
whose port is used by another running tunnel. `S` stops that one and starts the
new one.

`group` sorts tunnels into sections of the list; tunnels without one go to
`default`. The last 500 log lines of each tunnel are kept.

### Params

`${port}` above is a param. `params` declares more of them:

```yaml
  - name: stage-redis
    command: 'gcloud compute ssh ${vm} --zone=${zone} --ssh-flag="-N -L ${port}:10.0.0.7:6379"'
    port: 6379
    params:
      vm: { label: Jump host, default: jumper }
      zone: { type: choice, options: [europe-west3-a, europe-west3-c], default: europe-west3-c }

  - name: caffeinate
    command: caffeinate -u -t ${awake}
    params:
      awake: { type: duration, default: 1h, presets: [30m, 1h, 2h], countdown: true }
```

Params show in the right panel and can be edited there. An edit lasts until gtun
quits, the file is not rewritten. If the edit changes the command of a running
tunnel, the tunnel restarts.

The types are `string` (the default), `number`, `port`, `boolean`, `choice` and
`duration`. A `choice` takes one of its `options`. A `duration` is written as
`90`, `45m` or `1h30m` and reaches the command in seconds; `presets` are the
values the editor steps through and `countdown: true` shows the time left while
the tunnel is up. A `boolean` with `flag: --verbose` puts that text into the
command when on and nothing when off. Without `flag` it puts `true` or `false`.

Every param needs a value, either `default` or a key of the same name on the
tunnel, the way `port: 6379` is set above. Booleans default to false. The list
shows the port next to the tunnel name; `primary: true` on a param shows that
one instead.

Only declared params are substituted. `$HOME` or `${HOME}` reach the shell as
written.

[`examples/`](examples/) has configs for raw `gcloud`, an SSH jump host and
plugins.

## Keys

`↑` `↓` select a tunnel, `Enter` starts or stops it, `r` restarts it. `a` starts
all tunnels, skipping those whose port is taken, and `x` stops all. `→` goes to
the params and `Tab` from there to the log, where `/` filters lines and `f`
toggles follow. `c` opens the config file in its default app. `q` quits. `?`
lists the rest.

The mouse selects, starts and stops with a double click, and scrolls. Because
gtun captures the mouse, selecting text needs `Shift` or `Option` held,
depending on the terminal.

## Plugins

A plugin supplies the command and ready check for one kind of tunnel, so the
config only names what differs. `cloud-sql-proxy` is built in:

```yaml
tunnels:
  - name: orders-db
    plugin: cloud-sql-proxy
    instance: acme-prod:europe-west1:orders-db
    port: 5433
```

`instance` is required. `port` defaults to 5432 and `privateIp: true` adds
`--private-ip`. The plugin shortens the timestamps in the log and colors error
lines. It adds two keys: `y` copies a `psql` command for the tunnel (`mysql` on
port 3306) and `o` opens a `postgres://` or `mysql://` URL. Both include `user`
if the tunnel sets it, and both call macOS commands (`pbcopy`, `open`).

`command` and `readyPattern` set on the tunnel take precedence over the plugin.

Your own plugins are `.mjs` or `.js` files in `~/.config/gtun/plugins/`. Each
default-exports a plugin or an array of them:

```js
export default {
  name: 'port-forward',
  params: {
    target: { label: 'Target' },
    remote: { type: 'number', label: 'Remote port', default: 80 },
    port: { type: 'port', default: 8080 },
  },
  command: ({ params }) => `kubectl port-forward ${params.target} ${params.port}:${params.remote}`,
  ready: /Forwarding from/,
  onLine: (line) => (/error/i.test(line.text) ? { level: 'error' } : undefined),
  actions: [{ key: 'o', label: 'open', run: ({ port }) => `open http://127.0.0.1:${port}` }],
};
```

`name` and `command` are required. `ready` is a regex or a function of the line.
`onLine` sees every log line and can return a color level (`ok`, `warn`,
`error`, `info`), replacement text, or `hide: true`. An action is a key that
works while the tunnel is selected. Its `run` returns a shell command for gtun
to run, or does the work itself and returns nothing. Keys gtun already uses are
ignored. The `Plugin` type ships with the package: with `@smoliji/gtun`
installed where the editor can resolve it, `/** @type {import('@smoliji/gtun').Plugin} */`
on the export gives autocomplete.

A plugin with the name of a built-in replaces it. A file that fails to import is
reported when gtun starts.

[`examples/plugin/plugins/mock-service.mjs`](examples/plugin/plugins/mock-service.mjs)
is a plugin that needs nothing installed.

---

CI runs on Node 22, 24 and 26. [Changelog](CHANGELOG.md)
