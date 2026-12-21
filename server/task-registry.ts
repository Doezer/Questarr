import { storage } from "./storage.js";
import { notifyUser } from "./socket.js";
import { igdbLogger } from "./logger.js";
import { isShuttingDown, markShuttingDown, resetShuttingDown } from "./shutdown-state.js";

export type TaskTrigger = "schedule" | "manual" | "startup";
export type TaskResult = "success" | "error" | "skipped";

/** A task's run() may resolve with this to report that it had nothing to do. */
export interface TaskSkipOutcome {
  skipped: true;
  message: string;
}

export function isTaskSkipOutcome(value: unknown): value is TaskSkipOutcome {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { skipped?: unknown }).skipped === true &&
    typeof (value as { message?: unknown }).message === "string"
  );
}

export interface TaskDefinition {
  name: string;
  title: string;
  description: string;
  intervalMs: number;
  /** Run once shortly after startup, before the first interval elapses. */
  runOnStartup?: boolean;
  run: (trigger?: TaskTrigger) => Promise<unknown>;
}

export interface TaskStatus {
  name: string;
  title: string;
  description: string;
  intervalMs: number;
  running: boolean;
  lastStartedAt: number | null;
  lastFinishedAt: number | null;
  lastDurationMs: number | null;
  lastResult: TaskResult | null;
  lastError: string | null;
  /** Why the last run was skipped (set only when lastResult is "skipped"). */
  lastMessage: string | null;
  lastTrigger: TaskTrigger | null;
  nextRunAt: number | null;
}

type PersistedState = Pick<
  TaskStatus,
  | "lastStartedAt"
  | "lastFinishedAt"
  | "lastDurationMs"
  | "lastResult"
  | "lastError"
  | "lastMessage"
  | "lastTrigger"
>;

interface Entry {
  def: TaskDefinition;
  state: TaskStatus;
  timer: NodeJS.Timeout | null;
}

export const STARTUP_DELAY_MS = 10_000;
const CONFIG_KEY_PREFIX = "task_state:";
const MAX_ERROR_LENGTH = 500;

const entries = new Map<string, Entry>();

function emptyState(def: TaskDefinition): TaskStatus {
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    intervalMs: def.intervalMs,
    running: false,
    lastStartedAt: null,
    lastFinishedAt: null,
    lastDurationMs: null,
    lastResult: null,
    lastError: null,
    lastMessage: null,
    lastTrigger: null,
    nextRunAt: null,
  };
}

export function registerTask(def: TaskDefinition): void {
  const existing = entries.get(def.name);
  if (existing?.timer) clearTimeout(existing.timer);
  entries.set(def.name, { def, state: emptyState(def), timer: null });
}

export function getTaskStatuses(): TaskStatus[] {
  return [...entries.values()].map((e) => ({ ...e.state }));
}

export function getTaskStatus(name: string): TaskStatus | undefined {
  const entry = entries.get(name);
  return entry ? { ...entry.state } : undefined;
}

function schedule(entry: Entry, delayMs: number): void {
  if (isShuttingDown()) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.state.nextRunAt = Date.now() + delayMs;
  entry.timer = setTimeout(() => {
    void executeTask(entry.def.name, "schedule");
  }, delayMs);
  // Never keep the process alive just for a task timer.
  entry.timer.unref?.();
}

async function persist(entry: Entry): Promise<void> {
  const {
    lastStartedAt,
    lastFinishedAt,
    lastDurationMs,
    lastResult,
    lastError,
    lastMessage,
    lastTrigger,
  } = entry.state;
  const payload: PersistedState = {
    lastStartedAt,
    lastFinishedAt,
    lastDurationMs,
    lastResult,
    lastError,
    lastMessage,
    lastTrigger,
  };
  try {
    await storage.setSystemConfig(CONFIG_KEY_PREFIX + entry.def.name, JSON.stringify(payload));
  } catch (err) {
    igdbLogger.warn({ err, task: entry.def.name }, "Failed to persist task state");
  }
}

async function restore(entry: Entry): Promise<void> {
  try {
    const raw = await storage.getSystemConfig(CONFIG_KEY_PREFIX + entry.def.name);
    if (!raw) return;
    Object.assign(entry.state, JSON.parse(raw) as Partial<PersistedState>);
  } catch (err) {
    igdbLogger.warn({ err, task: entry.def.name }, "Failed to restore task state");
  }
}

/**
 * Runs a task unless it is already running. Resolves once the run is over; the next run is
 * scheduled interval-after-finish, so a slow run can never overlap itself.
 */
export async function executeTask(
  name: string,
  trigger: TaskTrigger
): Promise<"started" | "already_running" | "unknown_task" | "stopped"> {
  const run = runTask(name, trigger);
  const tracked = run.then(
    () => undefined,
    () => undefined
  );
  inFlight.add(tracked);
  try {
    return await run;
  } finally {
    inFlight.delete(tracked);
  }
}

/** Runs currently in flight, so shutdown can let them finish before the database closes. */
const inFlight = new Set<Promise<void>>();

/** Resolves "drained" once every running task is over, or "timeout" after `timeoutMs`. */
export async function waitForRunningTasks(timeoutMs: number): Promise<"drained" | "timeout"> {
  if (inFlight.size === 0) return "drained";
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref?.();
  });
  try {
    const drain = (async () => {
      while (inFlight.size > 0) await Promise.all([...inFlight]);
      return "drained" as const;
    })();
    return await Promise.race([drain, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function runTask(
  name: string,
  trigger: TaskTrigger
): Promise<"started" | "already_running" | "unknown_task" | "stopped"> {
  const entry = entries.get(name);
  if (!entry) return "unknown_task";
  if (entry.state.running) return "already_running";
  if (isShuttingDown()) return "stopped";

  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  entry.state.running = true;
  entry.state.nextRunAt = null;
  entry.state.lastStartedAt = Date.now();
  entry.state.lastTrigger = trigger;
  try {
    notifyUser("task:started", { name, startedAt: entry.state.lastStartedAt, trigger });
  } catch (err) {
    igdbLogger.warn({ err, task: name }, "Failed to notify task start");
  }

  const startedAt = entry.state.lastStartedAt;
  try {
    const outcome = await entry.def.run(trigger);
    if (isTaskSkipOutcome(outcome)) {
      entry.state.lastResult = "skipped";
      entry.state.lastMessage = outcome.message.slice(0, MAX_ERROR_LENGTH);
    } else {
      entry.state.lastResult = "success";
      entry.state.lastMessage = null;
    }
    entry.state.lastError = null;
  } catch (err) {
    entry.state.lastResult = "error";
    entry.state.lastMessage = null;
    entry.state.lastError = (err instanceof Error ? err.message : String(err)).slice(
      0,
      MAX_ERROR_LENGTH
    );
    igdbLogger.error({ err, task: name }, "Scheduled task failed");
  }
  entry.state.running = false;
  entry.state.lastFinishedAt = Date.now();
  entry.state.lastDurationMs = entry.state.lastFinishedAt - startedAt;
  schedule(entry, entry.def.intervalMs);
  await persist(entry);
  try {
    notifyUser("task:finished", { ...entry.state });
  } catch (err) {
    igdbLogger.warn({ err, task: name }, "Failed to notify task end");
  }
  return "started";
}

/** Starts every registered task: startup tasks after a short delay, the rest on their interval. */
export async function startTaskScheduler(): Promise<void> {
  for (const entry of entries.values()) {
    if (entry.timer) clearTimeout(entry.timer);
    await restore(entry);
    if (entry.def.runOnStartup) {
      entry.state.nextRunAt = Date.now() + STARTUP_DELAY_MS;
      entry.timer = setTimeout(() => {
        void executeTask(entry.def.name, "startup");
      }, STARTUP_DELAY_MS);
      entry.timer.unref?.();
    } else {
      schedule(entry, entry.def.intervalMs);
    }
  }
}

/** Test helper: forget every task and cancel their timers. */
export function resetTaskRegistry(): void {
  for (const entry of entries.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  entries.clear();
  resetShuttingDown();
}

/** Cancels every pending task timer so no new run starts while the process shuts down. */
export function stopTaskScheduler(): void {
  markShuttingDown();
  for (const entry of entries.values()) {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  }
}

/** True once shutdown has begun and no task may start any more. */
export function isTaskSchedulerStopped(): boolean {
  return isShuttingDown();
}
