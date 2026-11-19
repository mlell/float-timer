/**
 * WAV synthesis: renders the completion tone pattern into a PCM WAV file.
 *
 * Responsibility: provide the beep as plain bytes so it can be played through an
 * `<audio>` element. Media elements keep playing while iPad Safari shows
 * Picture-in-Picture, whereas the page's `AudioContext` is suspended then.
 * Pure and DOM-free, so it is unit-testable and independent of any audio API.
 */

/** Shape of the pattern: the same tones `Beeper` schedules through Web Audio. */
export interface TonePattern {
  readonly frequencyHz: number;
  readonly gain: number;
  readonly toneSeconds: number;
  readonly gapSeconds: number;
  readonly count: number;
  /** Fade at both ends of each tone; prevents audible clicks. */
  readonly rampSeconds: number;
}

const SAMPLE_RATE = 22050;
const BYTES_PER_SAMPLE = 2;
const HEADER_BYTES = 44;
const PCM_MAX = 32767;

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** @returns the envelope amplitude (0..gain) at `t` seconds into a tone of the given length. */
function envelope(t: number, pattern: TonePattern): number {
  const { toneSeconds, rampSeconds, gain } = pattern;
  const fade = Math.min(t, toneSeconds - t, rampSeconds) / rampSeconds;
  return gain * Math.max(0, Math.min(1, fade));
}

/**
 * @returns the bytes of a mono 16-bit PCM WAV file at 22.05 kHz holding `count`
 * sine tones separated by silent gaps, ending right after the last tone.
 */
export function renderBeepWav(pattern: TonePattern): Uint8Array<ArrayBuffer> {
  const period = pattern.toneSeconds + pattern.gapSeconds;
  const totalSeconds = (pattern.count - 1) * period + pattern.toneSeconds;
  const samples = Math.ceil(totalSeconds * SAMPLE_RATE);
  const dataBytes = samples * BYTES_PER_SAMPLE;
  const buffer = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, HEADER_BYTES - 8 + dataBytes, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * BYTES_PER_SAMPLE, true);
  view.setUint16(32, BYTES_PER_SAMPLE, true);
  view.setUint16(34, 8 * BYTES_PER_SAMPLE, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples; i++) {
    const time = i / SAMPLE_RATE;
    const inTone = time % period;
    const value =
      inTone < pattern.toneSeconds
        ? Math.sin(2 * Math.PI * pattern.frequencyHz * time) *
          envelope(inTone, pattern)
        : 0;
    view.setInt16(
      HEADER_BYTES + i * BYTES_PER_SAMPLE,
      Math.round(value * PCM_MAX),
      true,
    );
  }
  return new Uint8Array(buffer);
}
