import type { Frame, SessionStatus, SourceInfo } from "../types";
import { ReplayTransport } from "./replay";
import { TauriTransport, isTauri } from "./tauri";

export interface TransportHandlers {
  onFrame(frame: Frame): void;
  onStatus(status: SessionStatus): void;
  /** A new run started: drop everything from the previous one. */
  onReset(): void;
}

/** Where frames come from: the Rust backend, or a recording in the browser. */
export interface Transport {
  readonly kind: "tauri" | "replay";
  /** Start (or restart) the meeting from the beginning. */
  start(handlers: TransportHandlers): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  sources(): Promise<SourceInfo[]>;
  dispose(): void;
}

export function createTransport(): Transport {
  if (isTauri()) return new TauriTransport();
  const speed = Number(new URLSearchParams(window.location.search).get("speed"));
  return new ReplayTransport(Number.isFinite(speed) && speed > 0 ? speed : 1);
}
