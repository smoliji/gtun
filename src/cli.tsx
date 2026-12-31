#!/usr/bin/env node
import React from 'react';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { render } from 'ink';
import { ConfigError, DEFAULT_CONFIG_NAMES, loadConfig, resolveConfigPath } from './config.js';
import { loadPlugins } from './plugins/index.js';
import { TunnelManager } from './tunnel.js';
import { App } from './ui/App.js';
import { disableMouseReporting, enableMouseReporting } from './ui/mouse.js';
import { wipeOnResize } from './ui/resize.js';
import { detectTheme } from './ui/theme.js';

const HELP = `gtun — launch, stop and watch GCP tunnels from a YAML config

Usage:
  gtun [config]
  gtun --config <path>

Defaults: looks for gtun.config.yaml or gtun.yaml in the current directory,
then in ~/.config/gtun/ (or $XDG_CONFIG_HOME/gtun/).

Keys:
  ↑↓ / j k   move                 enter / s  start or stop
  S          force start: stop the tunnel that holds the port first
  r          restart              a / x      start all / stop all
  → / tab    into the params: ↑↓ field, enter edit, enter apply, ← back
  tab        on to the log: scroll, f follow, / search
  c          open the config file
  ?          all keys             q / Ctrl-C quit (stops every tunnel first)

Mouse: click selects, double-click starts or stops, wheel scrolls.
`;

function configHomeDir(): string {
  const base = process.env.XDG_CONFIG_HOME || resolve(homedir(), '.config');
  return resolve(base, 'gtun');
}

function fail(msg: string): never {
  process.stderr.write(`gtun: ${msg}\n`);
  process.exit(1);
}

// Run the TUI on the terminal's alternate screen so Ink owns a clean,
// full-height canvas. Without this, anything already on screen (e.g. the
// `pnpm start` banner) pushes the frame past the bottom row; the terminal
// scrolls, Ink's in-place redraw lands off by a line, and every re-render
// cascades a fresh copy down the screen.
function enterAltScreen(): void {
  if (process.stdout.isTTY) process.stdout.write('\x1b[?1049h\x1b[H');
  enableMouseReporting();
}

function leaveAltScreen(): void {
  disableMouseReporting();
  if (process.stdout.isTTY) process.stdout.write('\x1b[?1049l');
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(HELP);
    return;
  }

  const configHome = configHomeDir();
  let path: string;
  try {
    const found = resolveConfigPath(argv, { cwd: process.cwd(), configHome });
    if (!found) {
      fail(
        `No config given and none of ${DEFAULT_CONFIG_NAMES.join(', ')} ` +
          `found in ${process.cwd()} or ${configHome}.`,
      );
    }
    path = found;
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    throw err;
  }

  const registry = await loadPlugins();
  let manager: TunnelManager;
  try {
    const config = loadConfig(path, registry);
    manager = new TunnelManager(config.tunnels, registry);
  } catch (err) {
    if (err instanceof ConfigError) fail(err.message);
    fail(`failed to load ${path}: ${(err as Error).message}`);
  }

  // Ask for the background color before Ink takes over the terminal, so the
  // timestamp gray can adapt to a light or dark theme.
  const theme = await detectTheme();

  enterAltScreen();
  if (process.stdout.isTTY) wipeOnResize(process.stdout);
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  const shown = path.startsWith(homedir()) ? `~${path.slice(homedir().length)}` : path;
  const { waitUntilExit } = render(<App manager={manager} theme={theme} configPath={shown} configFile={path} version={version} pluginErrors={registry.errors} />, {
    exitOnCtrlC: false,
  });

  // Last-resort cleanup if the process is terminated outside the TUI.
  const hardStop = () => {
    manager.shutdown();
    leaveAltScreen();
    process.exit(0);
  };
  process.on('SIGTERM', hardStop);
  process.on('SIGHUP', hardStop);

  waitUntilExit().then(() => {
    manager.shutdown();
    leaveAltScreen();
    process.exit(0);
  });
}

main().catch((err) => fail((err as Error).message));
