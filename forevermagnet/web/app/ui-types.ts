import type { ConnectionSettings } from "./gateway.ts";

export type Pane = "board" | "draft" | "lookup" | "archive" | "workspace";
export type CopyTarget = "share" | "donation" | "workspace";
export type Copy = (value: string, kind: CopyTarget) => Promise<boolean>;
export type OpenArchive = (input: string | File) => Promise<void>;
export interface RecentArchive { signature: string; name: string; bytes: number; pieces: number }
export interface ConnectionActions {
  onSaveConnections(values: ConnectionSettings, signal: AbortSignal): Promise<boolean>;
  onResetConnections(): boolean;
}
