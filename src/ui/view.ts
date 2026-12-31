import type { Param, Value } from '../params.js';
import type { StoredLine } from '../tunnel.js';
import type { TunnelStatus } from '../types.js';

/** What the screen reads from a tunnel; the real Tunnel provides it. */
export interface TunnelView {
  readonly name: string;
  readonly group: string;
  /** Plugin name, shown next to the tunnel name. */
  readonly kind?: string;
  readonly actions: readonly { key: string; label: string }[];
  readonly status: TunnelStatus;
  readonly params: Param[];
  readonly startedAt?: number;
  readonly exitedAt?: number;
  readonly exitCode?: number;
  readonly pid?: number;
  /** Seconds left of a countdown duration while up. */
  readonly left?: number;
  readonly stopping: boolean;
  /** Why the last start was refused, e.g. a held port. */
  readonly refused?: string;
  readonly willRun: string;
  readonly log: readonly StoredLine[];
}

/** The detail panel has two stops: the parameter rows and the log. */
export type Focus = 'list' | 'params' | 'log';

export interface LogView {
  /** First shown line when not following. */
  top: number;
  follow: boolean;
  query: string;
  search: 'off' | 'input' | 'locked';
}

export interface Edit {
  field: string;
  buffer: Value;
  values: Record<string, Value>;
  /** False while moving between fields; true once enter opened the active field. */
  editing: boolean;
  /** The value is selected, so the first keystroke replaces it. */
  selected?: boolean;
  /** Validation message shown next to the field. */
  error?: string;
  /** Name of the tunnel that holds the typed port. */
  heldBy?: string;
  /** Resolved command with the pending values, and the part that changed. */
  preview: string;
  changed: string;
  restarts: boolean;
}

export interface Toast {
  text: string;
  /** Keys in the text, drawn bold. */
  keys?: [string, string][];
  tone?: 'warn' | 'error' | 'ok';
}

export interface View {
  focus: Focus;
  selected: string;
  edit?: Edit;
  log: LogView;
  /** Replaces the footer for a few seconds. */
  toast?: Toast;
  help?: boolean;
}

export interface Palette {
  muted: string;
  border: string;
  timestamp: string;
}
