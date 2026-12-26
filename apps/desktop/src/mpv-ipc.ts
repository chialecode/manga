export type MpvTrack = {
  id: number;
  type: "audio" | "sub";
  streamIndex: number | null;
  codec: string;
  language: string | null;
  title: string | null;
  external?: boolean;
  default: boolean;
  selected: boolean;
};

export type MpvFallbackReason = "none" | "init_no_shared_texture" | "import_failed" | "send_failed";

export type MpvTelemetry = {
  backend: string;
  sharedTexture: boolean;
  crossAdapterBridge: boolean;
  fallbackReason: MpvFallbackReason;
  adapter: string;
  hwdec: string;
  cacheSec: number | null;
  avsyncMs: number | null;
  voDrop: number;
  decDrop: number;
  voDelay: number;
  pipelineDrop: number;
  sendErrors: number;
  frameGapP95Ms: number | null;
  frameGapMaxMs: number | null;
  renderWidth: number;
  renderHeight: number;
  audioCodec: string;
  ao: string;
};

export type MpvState =
  | { kind: "loaded"; duration: number; width: number; height: number }
  | { kind: "time" | "restart"; seconds: number; seekSeq?: number }
  | { kind: "buffer"; seconds: number }
  | { kind: "paused" | "ended"; value: boolean }
  | { kind: "seeking"; value: boolean; seekSeq?: number }
  | { kind: "frames"; dropped: number }
  | { kind: "telemetry"; telemetry: MpvTelemetry }
  | { kind: "tracks"; tracks: MpvTrack[] }
  | { kind: "error"; message: string };

export type MpvCommand =
  | { kind: "pause" | "mute"; value: boolean }
  | { kind: "seek"; value: number; seq?: number }
  | { kind: "rate" | "volume"; value: number }
  | { kind: "audio" | "subtitle" | "secondary"; value: number | null }
  | { kind: "sidecar"; url: string }
  | { kind: "style"; font: "sans" | "serif" | "kai"; sizePct: number; outline: boolean; standard: boolean; inside: boolean; liftPct: number }
  | { kind: "resize"; width: number; height: number }
  | { kind: "picture"; subtitles: boolean }
  | { kind: "frameReceived" | "close" };

export type MpvResult = number | { png: Uint8Array; subtitleText: string; secondaryText: string } | null;

export interface MpvBridge {
  open(id: string, url: string, initial: { rate: number; volume: number; muted: boolean }): Promise<void>;
  control(id: string, command: MpvCommand): Promise<MpvResult>;
  onState(listener: (id: string, state: MpvState) => void): () => void;
  attach(id: string, selector: string, onFrame: (seconds: number | null) => void): () => void;
}

declare global {
  interface Window { mangaMpv?: MpvBridge }
}
