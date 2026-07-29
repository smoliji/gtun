// A small custom gtun plugin. A plugin turns a short config entry into a command
// and teaches gtun how to read the output. This one fakes a local service so it
// runs with no cloud. Copy it into ~/.config/gtun/plugins/ to use it; the
// `Plugin` type ships with the package for editor autocomplete.

/** @type {import('@smoliji/gtun').Plugin} */
const plugin = {
  name: 'mock-service',

  // Local port when the config omits one.
  defaultPort: 8080,

  // Build the command from the config entry + resolved port. `service` is a
  // passthrough field read straight off the config.
  command: ({ config, port }) => `echo "${config.service} listening on ${port}"; sleep 100000`,

  // Flip the tunnel to `up` when a line matches.
  ready: /listening on/,

  // Color any line that mentions an error.
  onLine: (line) => (/error/i.test(line.text) ? { level: 'error' } : undefined),

  // A key available while this tunnel is selected. A string result runs via
  // `sh -c`.
  actions: [{ key: 'o', label: 'open', run: ({ port }) => `open http://127.0.0.1:${port}` }],
};

export default plugin;
