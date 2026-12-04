/**
 * Video PiP fallback: renders store snapshots into a captured canvas and routes
 * native playback controls to the timer.
 * Owns playback, background refreshes, browser-close listeners and stream cleanup.
 * Keeps playback prepared after an activation failure so the next click can
 * request PiP synchronously, without consuming its gesture in video.play().
 * Carries only the canvas video track. Completion audio is played by the
 * independently primed media element owned by `Beeper`.
 */
import type { Store } from "../store";
import type { Snapshot } from "../timer";
import { createCanvasRenderer } from "./canvasrenderer";
import type { DocPipFailure } from "./docpip";

const CAPTURE_FPS = 4;
const REFRESH_MS = 250;

interface PipVideo extends HTMLVideoElement {
  webkitSupportsPresentationMode?(mode: string): boolean;
  webkitSetPresentationMode?(mode: string): void;
  readonly webkitPresentationMode?: string;
}

export type VideoPipResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: DocPipFailure };

/** Lifecycle used by FloatManager; video mode never moves the interactive page face. */
export interface VideoPipController {
  open(onClose: () => void): Promise<VideoPipResult>;
  close(): void;
  dispose(): void;
}

/** Gesture-time unlock surface for completion playback. */
export interface BeepSource {
  /** Unlocks completion playback from the Float click or confirmed PiP controls. */
  unlock(): void;
}

function supportsPip(doc: Document, video: PipVideo): boolean {
  return (
    (doc.pictureInPictureEnabled &&
      typeof video.requestPictureInPicture === "function") ||
    // Safari's media-specific eligibility probe returns false before playback.
    typeof video.webkitSetPresentationMode === "function"
  );
}

/** @returns whether canvas capture and either standard or Safari video PiP are available. */
export function isVideoPipSupported(doc: Document = document): boolean {
  return (
    typeof doc.createElement("canvas").captureStream === "function" &&
    supportsPip(doc, doc.createElement("video"))
  );
}

type SessionState = "needs-playback" | "prepared" | "in-pip";

interface Session {
  readonly video: PipVideo;
  readonly stopObserving: () => void;
  readonly releaseMedia: () => void;
  state: SessionState;
}

interface StreamLease {
  readonly video: PipVideo;
  readonly release: () => void;
}

/** @returns an attached, muted video lease containing only the canvas capture track. */
function buildStream(canvas: HTMLCanvasElement, doc: Document): StreamLease {
  const video: PipVideo = doc.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  video.muted = true;
  video.setAttribute("aria-hidden", "true");
  video.className = "float-video";

  let tracks: readonly MediaStreamTrack[] = [];
  try {
    // Keep the video attached and laid out: Safari can reject PiP for display:none media.
    doc.body.append(video);
    const stream = canvas.captureStream(CAPTURE_FPS);
    tracks = stream.getTracks();
    // Completion audio remains on Beeper's independent media element.
    video.srcObject = stream;
  } catch (error) {
    video.srcObject = null;
    video.remove();
    for (const track of tracks) track.stop();
    throw error;
  }

  let released = false;
  return {
    video,
    release: () => {
      if (released) return;
      released = true;
      video.pause();
      video.srcObject = null;
      for (const track of tracks) track.stop();
      video.remove();
    },
  };
}

/**
 * @returns one idempotent boundary for timer subscription, refresh timer, and
 * browser/video listeners associated with a prepared session.
 */
function bindSessionListeners(
  video: PipVideo,
  win: Window,
  store: Store,
  render: (snapshot: Snapshot, force?: boolean) => void,
  getState: () => SessionState,
  onUnlock: () => void,
  onLeave: () => void,
): () => void {
  const onPresentationChange = (): void => {
    if (
      getState() === "in-pip" &&
      video.webkitPresentationMode !== "picture-in-picture"
    ) {
      onLeave();
    }
  };
  // Preparation must not start the countdown; only entered PiP controls are timer actions.
  const onPlay = (): void => {
    if (getState() !== "in-pip") return;
    onUnlock();
    store.dispatch({ type: "start" });
  };
  const onPause = (): void => {
    if (getState() !== "in-pip") return;
    onUnlock();
    store.dispatch({ type: "pause" });
  };

  let unsubscribe = (): void => undefined;
  let interval: number | null = null;
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    if (interval !== null) win.clearInterval(interval);
    unsubscribe();
    video.removeEventListener("play", onPlay);
    video.removeEventListener("pause", onPause);
    video.removeEventListener("leavepictureinpicture", onLeave);
    video.removeEventListener(
      "webkitpresentationmodechanged",
      onPresentationChange,
    );
    win.removeEventListener("pagehide", onLeave);
  };

  try {
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("leavepictureinpicture", onLeave);
    video.addEventListener(
      "webkitpresentationmodechanged",
      onPresentationChange,
    );
    win.addEventListener("pagehide", onLeave);
    unsubscribe = store.subscribe(render);
    // Hidden tabs stop rAF; periodic reconciliation keeps the captured timer current.
    interval = win.setInterval(() => {
      store.dispatch({ type: "reconcile" });
      // Supply frames when the visible minute label is unchanged to keep video live.
      render(store.getSnapshot(), true);
    }, REFRESH_MS);
  } catch (error) {
    release();
    throw error;
  }
  return release;
}

export class VideoPip implements VideoPipController {
  private session: Session | null = null;
  private onClose: (() => void) | null = null;
  private readonly exiting = new Set<PipVideo>();

  constructor(
    private readonly store: Store,
    private readonly doc: Document = document,
    private readonly audio: BeepSource | null = null,
  ) {}

  /** @returns success once PiP opens, or a failure allowing the page to explain a retry. */
  async open(onClose: () => void): Promise<VideoPipResult> {
    // Keep media priming in the Float click's user activation before the first
    // await; Safari may reject later programmatic playback otherwise.
    this.audio?.unlock();
    if (!isVideoPipSupported(this.doc)) {
      return { ok: false, reason: "unsupported" };
    }
    this.onClose = onClose;
    try {
      const session = this.session ?? this.prepare();
      if (session.state === "needs-playback") {
        await session.video.play();
        if (this.session !== session) return { ok: false, reason: "error" };
        session.state = "prepared";
      }
      const video = session.video;
      if (
        this.doc.pictureInPictureEnabled &&
        typeof video.requestPictureInPicture === "function"
      ) {
        await video.requestPictureInPicture();
      } else {
        if (
          video.webkitSupportsPresentationMode?.("picture-in-picture") === false
        ) {
          this.close();
          return { ok: false, reason: "unsupported" };
        }
        await this.requestSafariPip(session);
      }
      if (this.session !== session) {
        this.exit(video);
        return { ok: false, reason: "error" };
      }
      session.state = "in-pip";
      return { ok: true };
    } catch (error) {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        return { ok: false, reason: "no-activation" };
      }
      this.close();
      return { ok: false, reason: "error" };
    }
  }

  /** Releases capture and rendering, and exits only this timer's video PiP. */
  close(): void {
    const session = this.session;
    this.session = null;
    this.onClose = null;
    if (session === null) return;
    session.stopObserving();
    try {
      // Keep the stream attached until both PiP APIs have accepted the exit request.
      this.exit(session.video);
    } finally {
      session.releaseMedia();
    }
  }

  private exit(video: PipVideo): void {
    if (this.doc.pictureInPictureElement === video) {
      void this.doc.exitPictureInPicture().catch(() => undefined);
    } else if (
      video.webkitPresentationMode === "picture-in-picture" &&
      !this.exiting.has(video)
    ) {
      const win = this.doc.defaultView;
      if (win === null) return;
      this.exiting.add(video);
      let attempts = 0;
      let timeout: number | null = null;
      const cleanup = (): void => {
        if (timeout !== null) win.clearTimeout(timeout);
        video.removeEventListener("webkitpresentationmodechanged", onChange);
        this.exiting.delete(video);
      };
      const onChange = (): void => {
        if (video.webkitPresentationMode === "inline") cleanup();
      };
      const retry = (): void => {
        if (video.webkitPresentationMode !== "picture-in-picture") {
          cleanup();
          return;
        }
        try {
          video.webkitSetPresentationMode?.("inline");
        } catch {
          cleanup();
          return;
        }
        onChange();
        attempts++;
        if (!this.exiting.has(video) || attempts >= 30) cleanup();
        else timeout = win.setTimeout(retry, 100);
      };
      // WebKit can ignore inline requests until its native entry animation ends,
      // even after announcing PiP. Retain bounded cleanup until exit is confirmed.
      video.addEventListener("webkitpresentationmodechanged", onChange);
      retry();
    }
  }

  /** Releases an open or prepared session; safe to call repeatedly. */
  dispose(): void {
    this.close();
  }

  private requestSafariPip(session: Session): Promise<void> {
    const win = this.doc.defaultView;
    if (win === null)
      return Promise.reject(new Error("Missing browsing context"));
    const video = session.video;
    return new Promise((resolve, reject) => {
      let finished = false;
      const cleanup = (): void => {
        finished = true;
        win.clearTimeout(timeout);
        video.removeEventListener("webkitpresentationmodechanged", onChange);
      };
      const onChange = (): void => {
        if (finished || video.webkitPresentationMode !== "picture-in-picture")
          return;
        // WebKit queues entry without returning a promise. Keep this observer
        // separate from session cleanup so a cancelled request cannot enter orphaned PiP.
        if (this.session !== session) this.exit(video);
        else session.state = "in-pip";
        cleanup();
        resolve();
      };
      const timeout = win.setTimeout(() => {
        onChange();
        if (finished) return;
        cleanup();
        // The prefixed setter can silently decline entry after play() consumes activation.
        reject(
          new DOMException("PiP entry was not confirmed", "NotAllowedError"),
        );
      }, 1500);
      video.addEventListener("webkitpresentationmodechanged", onChange);
      try {
        video.webkitSetPresentationMode?.("picture-in-picture");
        onChange();
      } catch (error) {
        cleanup();
        reject(
          error instanceof Error || error instanceof DOMException
            ? error
            : new Error("Safari PiP entry failed", { cause: error }),
        );
      }
    });
  }

  private prepare(): Session {
    const win = this.doc.defaultView;
    if (win === null) throw new Error("Video PiP requires a browsing context");
    const canvas = this.doc.createElement("canvas");
    const renderer = createCanvasRenderer(canvas, this.doc);
    const media = buildStream(canvas, this.doc);
    let releaseListeners = (): void => undefined;
    const session: Session = {
      video: media.video,
      state: "needs-playback",
      stopObserving: () => {
        releaseListeners();
      },
      releaseMedia: media.release,
    };
    const onLeave = (): void => {
      const notify = this.onClose;
      this.close();
      notify?.();
    };
    try {
      releaseListeners = bindSessionListeners(
        media.video,
        win,
        this.store,
        (snapshot, force) => {
          renderer.render(snapshot, force);
        },
        () => session.state,
        () => this.audio?.unlock(),
        onLeave,
      );
      renderer.render(this.store.getSnapshot());
      this.session = session;
      return session;
    } catch (error) {
      session.stopObserving();
      session.releaseMedia();
      throw error;
    }
  }
}
