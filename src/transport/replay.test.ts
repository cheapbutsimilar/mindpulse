import { describe, expect, it } from "vitest";
import type { Frame } from "../types";
import { PlaybackClock, dueUntil } from "./replay";

const frame = (t_ms: number): Frame => ({
  chunk: { id: t_ms, t_ms, speaker: "A", text: "", confidence: 1 },
  events: [],
});

describe("dueUntil", () => {
  const frames = [frame(300), frame(700), frame(700), frame(1200)];

  it("releases frames whose time has come, in order", () => {
    expect(dueUntil(frames, 0, 0)).toBe(0);
    expect(dueUntil(frames, 0, 300)).toBe(1);
    expect(dueUntil(frames, 1, 800)).toBe(3);
    expect(dueUntil(frames, 3, 5000)).toBe(4);
    expect(dueUntil(frames, 4, 5000)).toBe(4);
  });
});

describe("PlaybackClock", () => {
  it("does not advance while paused and honours speed", () => {
    const clock = new PlaybackClock(2);
    expect(clock.running).toBe(false);
    clock.start(1000);
    expect(clock.elapsed(1500)).toBe(1000);
    clock.pause(1500);
    expect(clock.running).toBe(false);
    expect(clock.elapsed(9000)).toBe(1000);
    clock.resume(9000);
    expect(clock.elapsed(9250)).toBe(1500);
    clock.start(10_000);
    expect(clock.elapsed(10_000)).toBe(0);
  });
});
