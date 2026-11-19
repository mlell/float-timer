/**
 * Audio: completion beep through Web Audio, owned by a single `Beeper`.
 *
 * Responsibilities:
 * - Create/resume the `AudioContext` lazily from a user gesture, because
 *   browsers keep contexts created outside a gesture in the "suspended" state
 *   (autoplay policy:
 *   https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Best_practices#autoplay_policy).
 *   The completion itself usually fires from a timer callback, which is not a
 *   gesture, so the context must already be running by then.
 * - Own the mute preference and make `beep()` a silent no-op when muted or when
 *   audio is unavailable; completion stays visible either way (see `view.ts`).
 * - Mirror the beep into a MediaStream (`captureStream()`) so a muted `<video>`
 *   in Picture-in-Picture can carry it as an audio track; iPad Safari suspends
 *   the page's own context while the PiP window is shown, but media elements keep playing.
 * - Release the context and its stream tracks in an idempotent `dispose()`.
 */

// Webkit-prefixed constructor still exists on older Safari.
type AudioContextCtor = new () => AudioContext;
/** The only part of `Window` the Beeper needs; structural so tests and other windows (PiP) can supply it. */
export interface AudioHost {
  readonly AudioContext?: AudioContextCtor | undefined;
  readonly webkitAudioContext?: AudioContextCtor | undefined;
}

/** Classtimer's original completion tone: 800 Hz sine, gain 0.3. */
const FREQUENCY_HZ = 800;
const GAIN = 0.3;
const BEEP_SECONDS = 0.2;
const BEEP_GAP_SECONDS = 0.1;
const BEEP_COUNT = 3;
/** Short ramp at both ends prevents the audible click of an abruptly started/stopped oscillator. */
const RAMP_SECONDS = 0.01;

/**
 * Asks the browser to run a context that is not running. Checks `!== "running"`
 * rather than `=== "suspended"` because iOS Safari reports "interrupted" after
 * backgrounding, which also needs a resume. resume() rejects outside a user gesture;
 * the next gesture retries, so the rejection is not actionable.
 */
function resumeIfNotRunning(ctx: AudioContext): void {
  if (ctx.state !== "running") ctx.resume().catch(() => undefined);
}

export class Beeper {
  private readonly win: AudioHost;
  private context: AudioContext | null = null;
  private destination: MediaStreamAudioDestinationNode | null = null;
  private isMuted = false;
  private disposed = false;

  constructor(win: AudioHost = window) {
    this.win = win;
  }

  get muted(): boolean {
    return this.isMuted;
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
  }

  /**
   * Must be called from a user-gesture handler. Creates the context on first call
   * and resumes it on later calls (it may have been suspended by the browser).
   * Does nothing when `AudioContext` is unavailable or after `dispose()`.
   */
  unlock(): void {
    if (this.disposed) return;
    if (this.context === null) {
      const Ctor = this.win.AudioContext ?? this.win.webkitAudioContext;
      if (Ctor === undefined) return;
      try {
        this.context = new Ctor();
      } catch {
        // Construction can throw when the browser limits the number of contexts; sound is optional.
        return;
      }
    }
    resumeIfNotRunning(this.context);
  }

  /**
   * Returns the single shared MediaStream with one audio track that carries the beep
   * tones, or null when unavailable (before `unlock()`, after `dispose()`, or when the
   * browser lacks `createMediaStreamDestination`). Never creates the context itself,
   * because context creation must stay inside a user gesture.
   */
  captureStream(): MediaStream | null {
    if (this.disposed) return null;
    const ctx = this.context;
    if (ctx === null) return null;
    if (this.destination === null) {
      // Older browsers may lack the factory; the beep then simply stays on the speakers.
      if (typeof ctx.createMediaStreamDestination !== "function") return null;
      try {
        this.destination = ctx.createMediaStreamDestination();
      } catch {
        return null;
      }
    }
    return this.destination.stream;
  }

  /**
   * Plays the completion pattern (three short tones). No-op while muted, before
   * `unlock()`, or when audio is unavailable.
   */
  beep(): void {
    const ctx = this.context;
    if (this.isMuted || ctx === null || this.disposed) return;
    // A context suspended by the browser would queue the tones until the page returns
    // to the foreground.
    resumeIfNotRunning(ctx);

    const start = ctx.currentTime;
    for (let i = 0; i < BEEP_COUNT; i++) {
      const t0 = start + i * (BEEP_SECONDS + BEEP_GAP_SECONDS);
      const t1 = t0 + BEEP_SECONDS;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = "sine";
      oscillator.frequency.value = FREQUENCY_HZ;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(GAIN, t0 + RAMP_SECONDS);
      gain.gain.setValueAtTime(GAIN, t1 - RAMP_SECONDS);
      gain.gain.linearRampToValueAtTime(0, t1);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      if (this.destination !== null) gain.connect(this.destination);
      oscillator.start(t0);
      oscillator.stop(t1);
    }
  }

  /** Closes the context; safe to call repeatedly. Later `unlock()`/`beep()` calls are no-ops. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const ctx = this.context;
    this.context = null;
    // Stopping the tracks ends the PiP video's audio; the stream itself is garbage once unreferenced.
    for (const track of this.destination?.stream.getTracks() ?? [])
      track.stop();
    this.destination = null;
    // close() rejects if the context is already closed; teardown must not surface that.
    ctx?.close().catch(() => undefined);
  }
}
