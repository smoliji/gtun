import type { LineAnnotation, Plugin, TunnelContext } from '../../types.js';

/** Leading Go-log timestamp cloud-sql-proxy prints on every line. */
const TIMESTAMP = /^\d{4}\/\d{2}\/\d{2} (\d{2}:\d{2}:\d{2}) /;

const plugin: Plugin = {
  name: 'cloud-sql-proxy',
  params: {
    instance: { label: 'Instance' },
    privateIp: { type: 'boolean', label: 'Private IP', default: false },
    port: { type: 'port', label: 'Port', default: 5432, primary: true },
  },
  command: ({ params }) =>
    `cloud-sql-proxy${params.privateIp ? ' --private-ip' : ''} ${String(params.instance)} --port ${String(params.port)}`,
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
      label: 'copy cmd',
      run: (ctx) => {
        const cmd = client(ctx);
        return { exec: `printf %s ${shellQuote(cmd)} | pbcopy`, notify: `copied: ${cmd}` };
      },
    },
    {
      key: 'o',
      label: 'open client',
      run: (ctx) => {
        const url = `${mysql(ctx) ? 'mysql' : 'postgres'}://${user(ctx) ? `${user(ctx)}@` : ''}127.0.0.1:${ctx.port}`;
        return { exec: `open ${shellQuote(url)}`, notify: `opening ${url}` };
      },
    },
  ],
};

/** The proxy does not know the engine; 3306 is the MySQL convention, anything else is Postgres. */
const mysql = (ctx: TunnelContext) => ctx.port === 3306;
const user = (ctx: TunnelContext) => {
  const u = ctx.params.user ?? ctx.config.user;
  return u === undefined ? undefined : String(u);
};

function client(ctx: TunnelContext): string {
  const u = user(ctx);
  if (mysql(ctx)) return `mysql -h 127.0.0.1 -P ${ctx.port}${u ? ` -u ${u}` : ''}`;
  return `psql "host=127.0.0.1 port=${ctx.port}${u ? ` user=${u}` : ''}"`;
}

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

export default plugin;
