/**
 * Paints timer snapshots onto the canvas consumed by video PiP.
 * Token lookup and unchanged-snapshot suppression stay local to this renderer.
 */
import { TEXT } from "../texts";
import { formatMinutes, litSegments } from "../face-model";
import type { Snapshot } from "../timer";

const SIZE = 320;
const SEGMENTS = 12;

/** @returns a canvas painter that skips unchanged snapshots unless forced. */
export function createCanvasRenderer(
  canvas: HTMLCanvasElement,
  doc: Document,
): { render(snapshot: Snapshot, force?: boolean): void } {
  canvas.width = SIZE;
  canvas.height = SIZE;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("Canvas rendering unavailable");
  const ctx = context;
  const style = doc.defaultView?.getComputedStyle(doc.documentElement);
  if (style === undefined)
    throw new Error("Canvas rendering requires a browsing context");
  const color = (name: string): string => style.getPropertyValue(name).trim();
  let previous = "";

  function render(snapshot: Snapshot, force = false): void {
    const lit = litSegments(snapshot);
    const label = formatMinutes(snapshot.remaining);
    const key = `${String(lit)}:${label}:${snapshot.status}`;
    if (!force && previous === key) return;
    previous = key;

    ctx.fillStyle = color("--color-bg");
    ctx.fillRect(0, 0, SIZE, SIZE);
    for (let i = 0; i < SEGMENTS; i++) {
      ctx.strokeStyle =
        snapshot.status === "done"
          ? color("--color-done")
          : color(i < lit ? "--color-segment-on" : "--color-segment-off");
      ctx.lineWidth = 26;
      ctx.beginPath();
      const start = -Math.PI / 2 + (i * Math.PI) / 6;
      ctx.arc(160, 160, 112, start, start + 23 / 50);
      ctx.stroke();
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = color("--color-text");
    ctx.font = `bold 64px ${color("--font-family")}`;
    ctx.fillText(label, 160, 148);
    ctx.font = `18px ${color("--font-family")}`;
    if (snapshot.status === "done") {
      ctx.fillStyle = color("--color-done");
      ctx.fillText(TEXT.timesUp, 160, 198);
    } else if (snapshot.status === "paused") {
      ctx.fillText(TEXT.paused, 160, 198);
    }
  }

  return { render };
}
