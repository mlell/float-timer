// Verifies gesture priming, playback-session setup, mute behavior and cleanup.
import { describe, expect, it, vi } from "vitest";
import { Beeper, type AudioHost } from "../src/audio";

function makeMedia() {
  const element = {
    src: "",
    currentTime: 5,
    volume: 1,
    play: vi.fn(() => Promise.resolve()),
    pause: vi.fn(),
  };
  const release = vi.fn();
  const factory = { create: vi.fn(() => ({ element, release })) };
  return { element, release, factory };
}

describe("Beeper", () => {
  it("primes one media element during unlock", async () => {
    const { element, factory } = makeMedia();
    const volumes: number[] = [];
    element.play.mockImplementation(() => {
      volumes.push(element.volume);
      return Promise.resolve();
    });
    const beeper = new Beeper({}, factory);

    beeper.unlock();
    beeper.unlock();
    await Promise.resolve();

    expect(factory.create).toHaveBeenCalledTimes(1);
    expect(volumes).toEqual([0]);
    expect(element.pause).toHaveBeenCalledTimes(1);
    expect(element.volume).toBe(1);
    expect(element.currentTime).toBe(0);
  });

  it("requests Safari playback audio when available", () => {
    const { factory } = makeMedia();
    const session = { type: "ambient" };
    const host = { navigator: { audioSession: session } } satisfies AudioHost;
    new Beeper(host, factory).unlock();
    expect(session.type).toBe("playback");
  });

  it("plays the same element for every beep", async () => {
    const { element, factory } = makeMedia();
    const beeper = new Beeper({}, factory);
    beeper.unlock();
    await Promise.resolve();
    element.play.mockClear();
    element.currentTime = 9;

    beeper.beep();

    expect(element.pause).toHaveBeenCalledTimes(2);
    expect(element.play).toHaveBeenCalledTimes(1);
    expect(element.currentTime).toBe(0);
    expect(element.volume).toBe(1);
  });

  it("does not play while muted", () => {
    const { element, factory } = makeMedia();
    const beeper = new Beeper({}, factory);
    beeper.unlock();
    element.play.mockClear();
    beeper.setMuted(true);

    beeper.beep();

    expect(element.play).not.toHaveBeenCalled();
  });

  it("degrades gracefully when media creation or playback fails", async () => {
    const beeper = new Beeper(
      {},
      {
        create: () => {
          throw new Error("no audio");
        },
      },
    );
    expect(() => {
      beeper.unlock();
      beeper.beep();
    }).not.toThrow();

    const { element, factory } = makeMedia();
    element.play.mockRejectedValueOnce(new Error("blocked"));
    expect(() => {
      new Beeper({}, factory).unlock();
    }).not.toThrow();
    await Promise.resolve();
  });

  it("releases the element once and ignores later use", () => {
    const { element, release, factory } = makeMedia();
    const beeper = new Beeper({}, factory);
    beeper.unlock();
    beeper.dispose();
    beeper.dispose();
    beeper.beep();

    expect(release).toHaveBeenCalledTimes(1);
    expect(element.play).toHaveBeenCalledTimes(1);
  });
});
