/**
 * Shared types - used by both extension and webview
 * This file must NOT import any Node.js or VS Code modules
 */

// App language types
export const validLanguages = ["rust", "c"] as const;
export type AppLanguage = (typeof validLanguages)[number];

// Task types
type CustomTaskFunction = () => void;
export type ExecBuilder = () => string | [string, CustomTaskFunction];

export type TaskState = "enabled" | "disabled" | "unavailable";
export type BehaviorWhenAllTargetsSelected = "enable" | "disable" | "executeForEveryTarget";

export interface TaskSpec {
  group?: string;
  name: string;
  label?: string;
  toolTip?: string;
  icon?: string;
  builder: ExecBuilder;
  // Returns false when the current app cannot run the task. The task is then unavailable.
  isSupported?: () => boolean;
  dependsOn?: ExecBuilder;
  state: TaskState;
  allSelectedBehavior: BehaviorWhenAllTargetsSelected;
  mainCommand?: boolean;
}

// Container types
export enum DevImageStatus {
  running = "running",
  syncing = "syncing",
  stopped = "stopped",
}
