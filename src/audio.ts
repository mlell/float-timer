/**
 * Completion audio through one gesture-primed media element.
 *
 * A media element is used for every output mode because iPad Safari can
 * suspend Web Audio when Safari is backgrounded, including while video PiP is
 * visible. Completion remains optional: visual state is authoritative.
 */
import { renderBeepWav, type TonePattern } from "./wav";

/** The optional Safari playback-session surface used by `Beeper`. */
export interface AudioHost {
  readonly navigator?: {
    readonly userAgent?: string;
    readonly audioSession?: {
      type: string;
    };
  };
}

/** The slice of `HTMLAudioElement` needed by the beep output. */
export interface BeepElement {
  src: string;
  currentTime: number;
  volume: number;
  load?(): void;
  /** Older WebKit and jsdom may return no promise from `play()`. */
  play(): Promise<void> | undefined;
  pause(): void;
}

/** Creates the media element and its object URL; injectable for tests. */
export interface MediaElementFactory {
  create(wav: Uint8Array<ArrayBuffer>): {
    element: BeepElement;
    release(): void;
  };
}

function browserMediaElementFactory(): MediaElementFactory {
  return {
    create(wav) {
      const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
      const element = new Audio(url);
      element.preload = "auto";
      return {
        element,
        release: () => {
          element.pause();
          URL.revokeObjectURL(url);
        },
      };
    },
  };
}

/** Completion pattern shared with the generated WAV renderer. */
const PATTERN: TonePattern = {
  frequencyHz: 800,
  gain: 0.3,
  toneSeconds: 0.2,
  gapSeconds: 0.1,
  count: 3,
  rampSeconds: 0.01,
};

/**
 * Starts playback and runs `done` after either outcome. Sound is optional, so
 * unsupported promise behavior and playback rejection are intentionally hidden.
 */
function settle(element: BeepElement, done: () => void): void {
  try {
    const result = element.play();
    if (result === undefined) done();
    else result.then(done, done);
  } catch {
    done();
  }
}

export class Beeper {
  private readonly win: AudioHost;
  private isMuted = false;
  private disposed = false;
  private readonly mediaFactory: MediaElementFactory;
  private media: { element: BeepElement; release(): void } | null = null;

  constructor(
    win: AudioHost = window,
    mediaFactory: MediaElementFactory = browserMediaElementFactory(),
  ) {
    this.win = win;
    this.mediaFactory = mediaFactory;
  }

  get muted(): boolean {
    return this.isMuted;
  }

  setMuted(muted: boolean): void {
    this.isMuted = muted;
  }

  /**
   * Must be called from a user-gesture handler. It primes the same element
   * used by later timer callbacks and requests Safari's playback session when
   * the browser exposes that API.
   */
  unlock(): void {
    if (this.disposed) return;
    this.setPlaybackAudioSession();
    this.primeMediaElement();
  }

  private setPlaybackAudioSession(): void {
    const session = this.win.navigator?.audioSession;
    if (session !== undefined) session.type = "playback";
  }

  /**
   * iOS allows later programmatic playback after an element was played inside
   * a user gesture. Silent priming grants that permission without a blip.
   */
  private primeMediaElement(): void {
    if (this.media !== null) return;
    try {
      this.media = this.mediaFactory.create(renderBeepWav(PATTERN));
    } catch {
      return;
    }
    const element = this.media.element;
    element.volume = 0;
    const restore = (): void => {
      element.pause();
      element.currentTime = 0;
      element.volume = 1;
    };
    settle(element, restore);
  }

  /** Plays the generated completion pattern through the shared element. */
  beep(): void {
    if (this.isMuted || this.disposed) return;
    const element = this.media?.element;
    if (element === undefined) return;
    element.pause();
    element.currentTime = 0;
    element.volume = 1;
    settle(element, () => undefined);
  }

  /** Releases the media element and object URL; safe to call repeatedly. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.media?.release();
    this.media = null;
  }
}
