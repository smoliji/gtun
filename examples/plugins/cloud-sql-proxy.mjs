// Reference gtun plugin. This mirrors the built-in `cloud-sql-proxy` type as an
// authoring example — copy it into ~/.config/gtun/plugins/ (respecting
// $XDG_CONFIG_HOME) and adapt it. A user plugin of the same `name` overrides the
// built-in.
//
// Default-export a Plugin object, or an array of them. The `Plugin` type ships
// with the package for editor autocomplete:

/** @type {import('@smoliji/gtun').Plugin} */
const plugin = {
  name: 'cloud-sql-proxy',

  // Used when the config omits `port`.
  defaultPort: 5432,

  // Build the command from the config entry + resolved port. `instance` is a
  // passthrough field read straight off the raw config.
  command: ({ config, port }) => `cloud-sql-proxy ${config.instance} --port ${port}`,

  // Flip the tunnel to `up` when a line matches. A predicate works too.
  ready: /Listening on|ready for new connections/i,

  // Runs for every log line before it is stored. Return an annotation to color,
  // rewrite or hide the line, or record a fact shown in the log header.
  onLine(line) {
    const m = /Listening on (\S+)/.exec(line.text);
    if (m) return { level: 'ok', set: { addr: m[1] } };
    if (/\b(error|refused|denied)\b/i.test(line.text)) return { level: 'error' };
    if (/^\s*$/.test(line.text)) return { hide: true };
  },

  // Keys available while this tunnel is selected. Returning a string runs it via
  // `sh -c` and echoes it to the log; return { exec, notify } or nothing instead.
  actions: [
    {
      key: 'y',
      label: 'copy psql',
      run: ({ port }) => `printf 'psql "host=127.0.0.1 port=${port}"' | pbcopy`,
    },
    {
      key: 'o',
      label: 'open client',
      run: ({ port }) => `open 'mysql://127.0.0.1:${port}'`,
    },
  ],
};

export default plugin;
