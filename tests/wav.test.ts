// Verifies the WAV container layout and that the rendered tone pattern has audible
// tones, silent gaps and click-free ends, since the file is the only beep that iPad
// plays while Picture-in-Picture is shown.
import { describe, expect, it } from "vitest";
import { renderBeepWav, type TonePattern } from "../src/wav";

const PATTERN: TonePattern = {
  frequencyHz: 800,
  gain: 0.3,
  toneSeconds: 0.2,
  gapSeconds: 0.1,
  count: 3,
  rampSeconds: 0.01,
};
const RATE = 22050;

function sampleAt(view: DataView, seconds: number): number {
  return view.getInt16(44 + Math.round(seconds * RATE) * 2, true);
}

function peak(view: DataView, from: number, to: number): number {
  let max = 0;
  for (let t = from; t < to; t += 1 / RATE) {
    max = Math.max(max, Math.abs(sampleAt(view, t)));
  }
  return max;
}

describe("renderBeepWav", () => {
  const bytes = renderBeepWav(PATTERN);
  const view = new DataView(bytes.buffer);

  it("writes a mono 16-bit PCM RIFF header with consistent sizes", () => {
    const text = (o: number): string =>
      String.fromCharCode(...bytes.slice(o, o + 4));
    expect(text(0)).toBe("RIFF");
    expect(text(8)).toBe("WAVE");
    expect(text(12)).toBe("fmt ");
    expect(text(36)).toBe("data");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(RATE);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(4, true)).toBe(bytes.length - 8);
    expect(view.getUint32(40, true)).toBe(bytes.length - 44);
  });

  it("lasts three tones plus two gaps", () => {
    const seconds = (bytes.length - 44) / 2 / RATE;
    expect(seconds).toBeCloseTo(0.8, 2);
  });

  it("is audible in tones, silent in gaps, and capped at the gain", () => {
    for (const start of [0, 0.3, 0.6]) {
      expect(peak(view, start + 0.05, start + 0.15)).toBeGreaterThan(
        0.25 * 32767,
      );
    }
    for (const start of [0.2, 0.5]) {
      expect(peak(view, start + 0.01, start + 0.09)).toBe(0);
    }
    expect(peak(view, 0, 0.79)).toBeLessThanOrEqual(Math.round(0.3 * 32767));
  });

  it("starts each tone from silence to avoid a click", () => {
    expect(sampleAt(view, 0)).toBe(0);
    expect(Math.abs(sampleAt(view, 0.3))).toBe(0);
  });
});
