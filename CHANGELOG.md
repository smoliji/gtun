# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versioning: [SemVer](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-31

### Added

- Named, typed params: `params:` declares values a command takes as `${name}`
  (string, number, port, boolean, choice, duration), each with a label and a
  default. They show in the right panel and are changed there for the session;
  a running tunnel restarts only when its command changes.
- Groups: `group:` sorts tunnels into sections, in the order a group first
  appears; tunnels without one fall into `default`.
- Port clash protection: starting a tunnel on a port another running tunnel
  holds fails right away, `S` stops the holder and starts the new one, and
  start all skips such tunnels.
- `c` opens the config file in the desktop's default app for it.
- Help card on `?`, a header with counts per status, uptime and countdowns in
  the list, and a preview of the command a param change would run.
- Tunnel plugins: a `plugin:` field pulls command, ready detection, per-line log
  processing and key-bound actions from an in-process plugin, so per-tunnel
  boilerplate written by hand comes from the plugin instead. Plugins are `.mjs`
  modules in `~/.config/gtun/plugins/` (or `$XDG_CONFIG_HOME/gtun/plugins/`); a
  failing plugin is disabled without taking down the app.
- Built-in `cloud-sql-proxy` plugin: supplies the command from an `instance`
  (plus optional `privateIp: true` for `--private-ip`), ports default to 5432,
  marks the tunnel up on the listening line, colors errors, trims log
  timestamps to just the time and dims them, hides blank lines, and adds
  `y` (copy psql) / `o` (open client) actions.
- Log workspace: focus the log panel (`Tab`/`l`/`→`) for scrollback (`j`/`k`,
  `PgUp`/`PgDn`, `g`/`G`), a follow toggle (`f`) that auto-scrolls to newest, and
  a case-insensitive line filter (`/`).
- Mouse support: click a tunnel to select it, double-click to start/stop it,
  click the log panel to focus it, wheel scrolls the log (over the list it
  moves the selection).
- Plugins can dim part of a log line via `LineAnnotation.dimPrefix` — rendered
  in a gray tuned to the terminal background, detected on startup via an OSC 11
  query (mid-gray fallback when the terminal doesn't answer, e.g. under tmux).
- `done` status for tunnels that exit cleanly (code 0), shown as a green `✓`.
- Look for the config in `~/.config/gtun/` (or `$XDG_CONFIG_HOME/gtun/`) when none
  is given and the current directory has none.
- Project page under `docs/` (served via GitHub Pages) with a clickable, static
  recreation of the TUI and a light/dark theme that follows the system.

### Changed

- `port` is optional: a tunnel without one (a login command, `caffeinate`)
  needs no fake port. The port is edited in the params panel (`→`) instead of
  with `e`, and the log search filters lines instead of jumping between matches.
- The `cloud-sql-proxy` plugin declares its params (`instance`, `privateIp`,
  `port`), `y` copies a `mysql` command on port 3306, and `o` opens `postgres://`
  or `mysql://` by port. Plugins get the values as `ctx.params`.
- Rewrote the README: a wordmark and an animated demo rendered from gtun's own
  UI (`assets/demo/make.sh`, checked in CI), a link to the demo page, and shorter
  prose that leaves the full key list to `?`.
- Reorganized `examples/` into one config per scenario (`gcloud`, `gcloud-raw`,
  `gcloud-ssh`, `plugin`, `simple`), with a minimal self-contained plugin under
  `examples/plugin/`.
- Supported on every current Node.js LTS line: 22, 24 and 26. Built with Ink 8
  and TypeScript 7.

### Fixed

- A plugin file that fails to load shows as an error toast on start and in the
  "unknown plugin" error, instead of being skipped silently.
- `import type { Plugin } from '@smoliji/gtun'` resolves: the package now ships
  type declarations.
- Terminal rendering and resize artifacts: render on the alternate screen, keep a
  line of headroom below the frame, and window the tunnel list so it never
  outgrows the terminal.
- Resizing the terminal no longer leaves pieces of the old frame above the new
  one: gtun wipes the screen on resize, redraws from the top, and the panels now
  fill the full terminal height.

## [0.1.0] - 2026-06-22

### Added

- TUI to launch, stop, restart and watch tunnels from a YAML config.
- CI and release to GitHub Packages (`@smoliji/gtun`).

[Unreleased]: https://github.com/smoliji/gtun/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/smoliji/gtun/releases/tag/v0.2.0
[0.1.0]: https://github.com/smoliji/gtun/releases/tag/v0.1.0
