/**
 * Pure timer-face presentation values shared by DOM and canvas renderers.
 * Keeping these calculations outside either renderer prevents view-layer coupling.
 */
import { MINUTE, type Ms, type Snapshot } from "./timer";

const SEGMENT_COUNT = 12;

/** @returns whole minutes rounded up, `"<1"` below a minute, or `"0"` at zero. */
export function formatMinutes(remaining: Ms): string {
  if (remaining === 0) return "0";
  if (remaining < MINUTE) return "<1";
  return String(Math.ceil(remaining / MINUTE));
}

/**
 * @returns the number of lit segments in 0..12; 0 without a baseline, with
 * `ceil` keeping one lit until the very end.
 */
export function litSegments(snap: Snapshot): number {
  if (snap.baseline === 0) return 0;
  return Math.min(
    SEGMENT_COUNT,
    Math.max(0, Math.ceil((1 - snap.progress) * SEGMENT_COUNT)),
  );
}
