import type { Frame, SourceInfo } from "../types";
import type { Transport, TransportHandlers } from "./index";

/**
 * Meeting time of frame `i`. A frame without a chunk (decay during silence)
 * takes the time of its decay event, or else of the frame before it.
 */
export function frameTime(frames: readonly Frame[], i: number): number {
  for (let k = i; k >= 0; k--) {
    const frame = frames[k]!;
    if (frame.chunk) return frame.chunk.t_ms;
    for (const event of frame.events) if (event.type === "Decay") return event.t_ms;
  }
  return 0;
}

/**
 * Index one past the last frame that is due at `elapsedMs`.
 * Frames are ordered by time.
 */
export function dueUntil(frames: readonly Frame[], cursor: number, elapsedMs: number): number {
  let i = cursor;
  while (i < frames.length && frameTime(frames, i) <= elapsedMs) i++;
  return i;
}

/** A meeting clock that can be paused and runs at a multiple of real time. */
export class PlaybackClock {
  private base = 0;
  private startedAt: number | null = null;

  constructor(private readonly speed: number) {}

  start(now: number): void {
    this.base = 0;
    this.startedAt = now;
  }

  pause(now: number): void {
    if (this.startedAt === null) return;
    this.base = this.elapsed(now);
    this.startedAt = null;
  }

  resume(now: number): void {
    if (this.startedAt === null) this.startedAt = now;
  }

  get running(): boolean {
    return this.startedAt !== null;
  }

  elapsed(now: number): number {
    return this.startedAt === null ? this.base : this.base + (now - this.startedAt) * this.speed;
  }
}

const BROWSER_REASON = "브라우저 미리보기에서는 사용할 수 없습니다. 데스크톱 앱에서 확인하세요.";

/**
 * Browser preview without the Tauri shell.
 *
 * It does not run the engine. It replays `fixtures/demo-session.json`, the
 * frames the Rust engine produced for the built-in meeting.
 */
export class ReplayTransport implements Transport {
  readonly kind = "replay" as const;
  private frames: Frame[] | null = null;
  private cursor = 0;
  private timer: number | null = null;
  private clock: PlaybackClock;
  private handlers: TransportHandlers | null = null;

  constructor(speed = 1) {
    this.clock = new PlaybackClock(speed);
  }

  async start(handlers: TransportHandlers): Promise<void> {
    this.handlers = handlers;
    if (!this.frames) {
      const module = await import("../fixtures/demo-session.json");
      this.frames = module.default as Frame[];
    }
    this.cursor = 0;
    handlers.onReset();
    this.clock.start(performance.now());
    handlers.onStatus("running");
    this.schedule();
  }

  async pause(): Promise<void> {
    this.clock.pause(performance.now());
    this.cancel();
    this.handlers?.onStatus("paused");
  }

  async resume(): Promise<void> {
    if (!this.frames || this.cursor >= this.frames.length) return;
    this.clock.resume(performance.now());
    this.handlers?.onStatus("running");
    this.schedule();
  }

  async sources(): Promise<SourceInfo[]> {
    return [
      { id: "simulated", name: "시뮬레이터(내장 회의)", available: true, reason: null },
      { id: "mic", name: "마이크", available: false, reason: BROWSER_REASON },
      { id: "whisper", name: "로컬 STT(Whisper)", available: false, reason: BROWSER_REASON },
      { id: "cloud", name: "클라우드 STT", available: false, reason: BROWSER_REASON },
    ];
  }

  dispose(): void {
    this.cancel();
    this.handlers = null;
  }

  private cancel(): void {
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.cancel();
    this.timer = window.setTimeout(() => this.tick(), 40);
  }

  private tick(): void {
    const { frames, handlers } = this;
    if (!frames || !handlers || !this.clock.running) return;
    const until = dueUntil(frames, this.cursor, this.clock.elapsed(performance.now()));
    for (let i = this.cursor; i < until; i++) handlers.onFrame(frames[i]!);
    this.cursor = until;
    if (this.cursor >= frames.length) {
      this.clock.pause(performance.now());
      handlers.onStatus("ended");
      return;
    }
    this.schedule();
  }
}
