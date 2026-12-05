/** The renderer's one door to the main process: typed `window.manga`, and `call` for commands that throw on failure. */
import type {
  AgentStreamEvent,
  BuildInfo,
  Channel,
  SpeechEvent,
  SpeechRequest,
  SpeechStreamPushRequest,
  SpeechStreamStartRequest,
} from "@manga/contracts";
import { announceCommand } from "./lists-changed.ts";

export type CommandResult<T = Record<string, unknown>> = {
  status: "ok" | "error";
  value?: T;
  error?: { code: string; message: string; retryable?: boolean; details?: unknown };
};

export type HostState = {
  layout: {
    channel: string;
    pointerPath: string;
    partitions: Record<string, string>;
    overrides?: Record<string, string>;
    appRoot?: string;
    filesRoot?: string;
    writable: boolean;
    recovery: string;
    /** The move from where earlier versions kept the profile, when this start made or tried it. */
    upgrade?: { state: "migrated" | "failed"; from: string; to: string; reason?: string };
  };
  writable: boolean;
  vaultAvailable: boolean;
  packaged?: boolean;
  appVersion?: string;
  buildInfo?: BuildInfo;
  /** The window has its icon in the notification area (Windows), so its close button can put it there (A-136). */
  tray?: boolean;
};

/** `defaultPath` only says where the dialog opens; the choice itself is still the person's. */
export type PickRequest = { mode: "file" | "directory"; filter?: "book" | "comic" | "video" | "subtitle" | "image" | "audio" | "package" | "plugin" | "torrent" | "any"; defaultPath?: string };
export type PickResult = { pathHandle: string; name: string; mode: "file" | "directory" };

export type Notice = { topic: string; payload: Record<string, unknown> };

/** What the floating recording box shows; the main window publishes it, the box only displays it. */
export type OverlayState = {
  phase: "recording" | "stopping";
  elapsedMs: number;
  level: number;
  retention: "keep" | "discard";
  mode: "hold" | "toggle";
  label: string;
  strings: { recording: string; stopping: string; stop: string; keep: string; discard: string; hold: string; toggle: string; mic?: string };
};

export type WindowControlsState = { controls: boolean; maximized: boolean };

export interface MangaHost {
  /** Build channel supplied synchronously by preload from launch metadata, available before `state()` resolves. */
  readonly channel?: Channel;
  /** The app window can open its tool windows as windows of their own (A-149); without it they are drawn inside the page. */
  readonly popouts?: boolean;
  /** Tool windows must stay inactive without calling `focus()` (tests, test installation identities, and `--manga-smoke`). */
  readonly popoutsInactive?: boolean;
  command(payload: { commandId: string; idempotencyKey: string; input: unknown }): Promise<CommandResult>;
  state(): Promise<HostState>;
  chooseDirectory(): Promise<string | null>;
  choosePath(): Promise<string | null>;
  chooseAudio(): Promise<string | null>;
  pick?(request: PickRequest): Promise<PickResult | null>;
  onNotice?(listener: (notice: Notice) => void): () => void;
  stashSecret(value: string): Promise<string | null>;
  reveal(id: string): Promise<CommandResult>;
  /** Whether the page draws the window's buttons (not on macOS, which keeps its own) and whether the window is maximized now. */
  windowState?(): Promise<WindowControlsState>;
  /** Minimize, maximize or restore, and close: all the page can ask of the window. Answers the window's state afterwards. */
  windowAction?(action: "minimize" | "toggle-maximize" | "close"): Promise<WindowControlsState>;
  /** Told when the window is maximized or restored, by whatever means. Returns an unsubscribe function. */
  onWindowState?(listener: (state: WindowControlsState) => void): () => void;
  /** The main process asks for the saves that wait (the tabs and layouts of each context) before the window closes; the page answers when they are done. */
  onSaveNow?(listener: () => Promise<unknown>): () => void;
  /** Leaves the application; the title bar's menu offers it. */
  quit?(): Promise<void>;
  /** Only pages on the allow list open, in the system browser. */
  openExternal?(url: string): Promise<boolean>;
  /** Reading aloud (计划 4.7): PCM comes back through `onSpeech` in pieces, then the end or the failure. */
  speak?(id: string, request: Omit<SpeechRequest, "voice"> & { voice?: string }): void;
  stopSpeaking?(id: string): void;
  onSpeech?(listener: (message: SpeechEvent) => void): () => void;
  /** Optional WebSocket streaming TTS hooks wired by the desktop main/preload bridge. */
  speechStreamStart?(id: string, request: SpeechStreamStartRequest): void;
  speechStreamPush?(id: string, request: SpeechStreamPushRequest): void;
  speechStreamFinish?(id: string): void;
  speechStreamStop?(id: string): void;
  /** Optional real-time agent stream channel wired by the desktop main/preload bridge. */
  onAgentStream?(listener: (event: AgentStreamEvent) => void): () => void;
  /** Optional helper to turn a dropped/pasted File into a validated main-process pathHandle. */
  stashAttachment?(input: { name: string; mimeType?: string; bytes: Uint8Array }): Promise<{ pathHandle: string; name: string; mimeType?: string } | null>;
  overlay?: {
    publish(state: OverlayState | null): void;
    onStop(listener: () => void): () => void;
  };
}

declare global {
  interface Window {
    manga: MangaHost;
  }
}

export const uid = (): string => crypto.randomUUID();

/** Command results cross the IPC boundary, so a list is only trusted after an array check. */
export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

export class CommandError extends Error {
  code: string;
  retryable: boolean;
  details: unknown;
  constructor(error: { code?: string; message?: string; retryable?: boolean; details?: unknown } | undefined) {
    super(error?.message ?? "command failed");
    this.name = "CommandError";
    this.code = error?.code ?? "UNKNOWN";
    this.retryable = error?.retryable === true;
    this.details = error?.details;
  }
}

/** Run a command and return its value; a failed command throws a `CommandError` the caller can show. One that changed what the lists show says so. */
export async function call<T = Record<string, unknown>>(commandId: string, input: unknown = {}, options: { key?: string } = {}): Promise<T> {
  const result = await window.manga.command({ commandId, idempotencyKey: options.key ?? uid(), input });
  if (result.status === "error") throw new CommandError(result.error);
  announceCommand(commandId, input);
  return (result.value ?? {}) as T;
}

/** Like `call`, but a failure comes back as a value, for places that render the error themselves. */
export async function attempt<T = Record<string, unknown>>(commandId: string, input: unknown = {}, options: { key?: string } = {}): Promise<{ ok: true; value: T } | { ok: false; error: CommandError }> {
  try {
    return { ok: true, value: await call<T>(commandId, input, options) };
  } catch (error) {
    return { ok: false, error: error instanceof CommandError ? error : new CommandError({ message: error instanceof Error ? error.message : String(error) }) };
  }
}

export const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** A module that is turned off answers with this code; pages show their "turned off" state instead of an error. */
export const isModuleOff = (error: unknown): boolean => error instanceof CommandError && (error.code === "CAPABILITY_UNAVAILABLE" || error.code === "COMMAND_UNAVAILABLE" || error.code === "UNKNOWN_COMMAND");

/**
 * Effective build channel for renderer UI gates: prefers authoritative `host` state (supports dynamic channel switches),
 * falls back to preload's synchronous `window.manga.channel` (prevents startup flash in release builds), and defaults
 * to `"development"` when neither is present (e.g. isolated component unit tests without `build.json`).
 */
export function effectiveChannel(host?: Pick<HostState, "buildInfo" | "layout"> | null): string {
  const fromHost = host?.buildInfo?.channel ?? host?.layout?.channel;
  if (fromHost) return fromHost;
  const fromPreload = typeof window !== "undefined" ? window.manga?.channel : undefined;
  if (fromPreload) return fromPreload;
  return "development";
}

/** Context debug controls (titlebar beetle button, Ctrl+Shift+D, DebugPanel, shortcut row) are enabled outside `release`. */
export function isContextDebugEnabled(host?: Pick<HostState, "buildInfo" | "layout"> | null): boolean {
  return effectiveChannel(host) !== "release";
}
