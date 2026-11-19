// Verifies the Beeper's gesture-gated lifecycle against a stub AudioContext:
// mute/no-context no-ops, single lazy creation, resume on suspend, one-time close,
// and the MediaStream mirror of the beep.
import { describe, expect, it, vi, type Mock } from "vitest";
import { Beeper, type AudioHost } from "../src/audio";

class StubContext {
  static instances: StubContext[] = [];
  state: AudioContextState = "running";
  currentTime = 0;
  readonly destination = {};
  readonly track = { stop: vi.fn() };
  readonly stream = { getTracks: () => [this.track] };
  readonly streamDestination = { stream: this.stream, connect: vi.fn() };
  readonly gains: { connect: Mock }[] = [];
  readonly oscillators: { start: number[]; stop: number[] }[] = [];
  resume = vi.fn(() => Promise.resolve());
  close = vi.fn(() => Promise.resolve());

  constructor() {
    StubContext.instances.push(this);
  }

  createOscillator() {
    const record: { start: number[]; stop: number[] } = { start: [], stop: [] };
    this.oscillators.push(record);
    return {
      type: "",
      frequency: { value: 0 },
      connect: vi.fn(),
      start: (t: number) => record.start.push(t),
      stop: (t: number) => record.stop.push(t),
    };
  }

  createGain() {
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    };
    this.gains.push(gain);
    return gain;
  }

  createMediaStreamDestination() {
    return this.streamDestination;
  }
}

/**
 * The stub implements only the AudioContext members the Beeper calls, so it is cast once
 * here, at the test boundary, rather than reproducing the full Web Audio interface.
 */
const StubCtor = StubContext as unknown as NonNullable<
  AudioHost["AudioContext"]
>;

function makeWin(host: AudioHost = { AudioContext: StubCtor }): AudioHost {
  StubContext.instances = [];
  return host;
}

describe("Beeper", () => {
  it("is a no-op before unlock", () => {
    const beeper = new Beeper(makeWin());
    beeper.beep();
    expect(StubContext.instances).toHaveLength(0);
  });

  it("creates the context once across repeated unlocks", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    beeper.unlock();
    expect(StubContext.instances).toHaveLength(1);
  });

  it("resumes a suspended context on unlock", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    expect(ctx).toBeDefined();
    if (!ctx) return;
    ctx.state = "suspended";
    beeper.unlock();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  it("resumes an interrupted context (iOS backgrounding) on unlock", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    if (!ctx) throw new Error("no context");
    // "interrupted" is WebKit-specific and absent from the DOM lib's state union.
    Reflect.set(ctx, "state", "interrupted");
    beeper.unlock();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
  });

  it("does not throw when resume rejects", async () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    if (!ctx) throw new Error("no context");
    ctx.state = "suspended";
    ctx.resume.mockRejectedValueOnce(new Error("no gesture"));
    expect(() => {
      beeper.unlock();
    }).not.toThrow();
    await Promise.resolve();
  });

  it("plays three scheduled tones when unmuted", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    beeper.beep();
    const ctx = StubContext.instances[0];
    expect(ctx?.oscillators).toHaveLength(3);
    expect(
      ctx?.oscillators.every(
        (o) => o.start.length === 1 && o.stop.length === 1,
      ),
    ).toBe(true);
  });

  it("stays silent while muted and sounds again after unmuting", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    beeper.setMuted(true);
    expect(beeper.muted).toBe(true);
    beeper.beep();
    expect(StubContext.instances[0]?.oscillators).toHaveLength(0);
    beeper.setMuted(false);
    beeper.beep();
    expect(StubContext.instances[0]?.oscillators).toHaveLength(3);
  });

  it("uses the webkit-prefixed constructor when AudioContext is missing", () => {
    const beeper = new Beeper(makeWin({ webkitAudioContext: StubCtor }));
    beeper.unlock();
    expect(StubContext.instances).toHaveLength(1);
  });

  it("degrades gracefully without any AudioContext", () => {
    const win = makeWin({ AudioContext: undefined });
    const beeper = new Beeper(win);
    expect(() => {
      beeper.unlock();
      beeper.beep();
      beeper.dispose();
    }).not.toThrow();
  });

  it("survives a throwing constructor", () => {
    const Throwing = vi.fn(() => {
      throw new Error("too many contexts");
    });
    const beeper = new Beeper(makeWin({ AudioContext: Throwing }));
    expect(() => {
      beeper.unlock();
      beeper.beep();
    }).not.toThrow();
  });

  it("closes the context exactly once and ignores later use", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    beeper.dispose();
    beeper.dispose();
    expect(ctx?.close).toHaveBeenCalledTimes(1);
    beeper.unlock();
    beeper.beep();
    expect(StubContext.instances).toHaveLength(1);
    expect(ctx?.oscillators).toHaveLength(0);
  });

  it("returns null from captureStream before unlock", () => {
    const beeper = new Beeper(makeWin());
    expect(beeper.captureStream()).toBeNull();
    expect(StubContext.instances).toHaveLength(0);
  });

  it("returns the same stream on repeated captureStream calls", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const first = beeper.captureStream();
    expect(first).not.toBeNull();
    expect(beeper.captureStream()).toBe(first);
  });

  it("returns null from captureStream after dispose", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    beeper.dispose();
    expect(beeper.captureStream()).toBeNull();
  });

  it("connects gains to the stream destination only after captureStream", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    beeper.beep();
    expect(ctx?.gains.every((g) => g.connect.mock.calls.length === 1)).toBe(
      true,
    );

    beeper.captureStream();
    beeper.beep();
    expect(ctx?.gains).toHaveLength(6);
    for (const gain of ctx?.gains.slice(3) ?? []) {
      expect(gain.connect).toHaveBeenCalledWith(ctx?.streamDestination);
      expect(gain.connect).toHaveBeenCalledWith(ctx?.destination);
    }
  });

  it("stops stream tracks on dispose", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    beeper.captureStream();
    const ctx = StubContext.instances[0];
    beeper.dispose();
    expect(ctx?.track.stop).toHaveBeenCalledTimes(1);
  });

  it("resumes a non-running context before beeping", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    if (!ctx) throw new Error("no context");
    ctx.state = "suspended";
    beeper.beep();
    expect(ctx.resume).toHaveBeenCalledTimes(1);
    expect(ctx.oscillators).toHaveLength(3);
  });

  it("does not resume a running context before beeping", () => {
    const beeper = new Beeper(makeWin());
    beeper.unlock();
    const ctx = StubContext.instances[0];
    beeper.beep();
    expect(ctx?.resume).not.toHaveBeenCalled();
  });
});
