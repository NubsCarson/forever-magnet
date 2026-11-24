import type { ConnectionSettings } from "./gateway.ts";

export type Pane = "board" | "add" | "draft" | "convert" | "lookup" | "archive" | "workspace";
export type OpenArchive = (input: string) => Promise<void>;
export interface ConnectionActions {
  onSaveConnections(values: ConnectionSettings, signal: AbortSignal): Promise<boolean>;
  onResetConnections(): boolean;
}
