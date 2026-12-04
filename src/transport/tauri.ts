import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { Frame, SessionStatus, SourceInfo } from "../types";
import type { Transport, TransportHandlers } from "./index";

export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

interface FramePayload {
  run_id: number;
  frame: Frame;
}

interface StatusPayload {
  run_id: number;
  status: SessionStatus;
}

/** Talks to the commands in `src-tauri/src/lib.rs`. */
export class TauriTransport implements Transport {
  readonly kind = "tauri" as const;
  private unlisten: UnlistenFn[] = [];
  private runId = 0;
  private disposed = false;

  async start(handlers: TransportHandlers): Promise<void> {
    if (this.unlisten.length === 0) {
      // Listen before starting so that no frame is missed.
      const offFrame = await listen<FramePayload>("mindpulse://frame", ({ payload }) => {
        if (payload.run_id < this.runId) return;
        if (payload.run_id > this.runId) {
          this.runId = payload.run_id;
          handlers.onReset();
        }
        handlers.onFrame(payload.frame);
      });
      const offStatus = await listen<StatusPayload>("mindpulse://status", ({ payload }) => {
        if (payload.run_id >= this.runId) handlers.onStatus(payload.status);
      });
      if (this.disposed) {
        offFrame();
        offStatus();
        return;
      }
      this.unlisten = [offFrame, offStatus];
    }
    const runId = await invoke<number>("session_start");
    if (runId > this.runId) {
      this.runId = runId;
      handlers.onReset();
    }
    handlers.onStatus("running");
  }

  async pause(): Promise<void> {
    await invoke("session_pause");
  }

  async resume(): Promise<void> {
    await invoke("session_resume");
  }

  sources(): Promise<SourceInfo[]> {
    return invoke<SourceInfo[]>("stt_sources");
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.unlisten) off();
    this.unlisten = [];
    void invoke("session_stop").catch(() => undefined);
  }
}
