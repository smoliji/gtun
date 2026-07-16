import type { LineAnnotation, Plugin } from '../../types.js';

/** Leading Go-log timestamp cloud-sql-proxy prints on every line. */
const TIMESTAMP = /^\d{4}\/\d{2}\/\d{2} (\d{2}:\d{2}:\d{2}) /;

const plugin: Plugin = {
  name: 'cloud-sql-proxy',
  defaultPort: 5432,
  command: ({ config, port }) =>
    `cloud-sql-proxy${config.privateIp ? ' --private-ip' : ''} ${String(config.instance)} --port ${port}`,
  ready: /Listening on|ready for new connections/i,

  onLine(line) {
    if (/^\s*$/.test(line.text)) return { hide: true };
    const base: LineAnnotation = {};
    const ts = TIMESTAMP.exec(line.text);
    if (ts) {
      // The date repeats on every line and says nothing within a session's
      // tail — keep just the time, rendered dim to separate it from the message.
      base.text = `${ts[1]} ${line.text.slice(ts[0].length)}`;
      base.dimPrefix = ts[1]!.length + 1;
    }
    const m = /Listening on (\S+)/.exec(line.text);
    if (m) return { ...base, level: 'ok', set: { addr: m[1] } };
    if (/\b(error|refused|denied)\b/i.test(line.text)) return { ...base, level: 'error' };
    return ts ? base : undefined;
  },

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
