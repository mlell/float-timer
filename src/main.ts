/**
 * Entry point of the floating timer PWA: composes store, ticker, beeper, the
 * float manager (owner of the face's placement) and the float control. Owns no
 * logic of its own, only the wiring and the single time source.
 */
import { Beeper } from "./audio";
import { bindFloatControl } from "./float/control";
import { isDocPipSupported } from "./float/docpip";
import { FloatManager } from "./float/manager";
import { isVideoPipSupported, VideoPip } from "./float/videopip";
import { registerOffline } from "./offline";
import { Ticker } from "./scheduler";
import { createStore } from "./store";
import { epoch } from "./timer";
import { mountFace } from "./view";

function required<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) {
    throw new Error(`Missing #${id} in index.html`);
  }
  return el;
}

const host = required("app", HTMLElement);
const floatButton = required("float-toggle", HTMLButtonElement);
const floatStatus = required("float-status", HTMLElement);
const updateButton = required("update-now", HTMLButtonElement);

const store = createStore(() => epoch(Date.now()));
const beeper = new Beeper();

// Intentionally never disposed: these live exactly as long as the page, and the
// browser reclaims listeners, frames and the media element on unload. Disposing on
// `pagehide` would also break back/forward-cache restores (`event.persisted`).
const ticker = new Ticker(store);
const floating = new FloatManager(
  host,
  (h) => mountFace(h, store, beeper, floatButton),
  ticker,
  window,
  new VideoPip(store, document, beeper),
);
bindFloatControl(
  floatButton,
  floatStatus,
  floating,
  isDocPipSupported() || isVideoPipSupported(),
);
store.onComplete(() => {
  beeper.beep();
});

const showUpdate = (): void => {
  updateButton.hidden = false;
};
updateButton.addEventListener("click", () => {
  updateButton.disabled = true;
  void navigator.serviceWorker.ready.then((registration) => {
    const worker = registration.waiting;
    if (worker === null) {
      updateButton.disabled = false;
      return;
    }
    const reload = (): void => {
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener("controllerchange", reload, {
      once: true,
    });
    worker.postMessage({ type: "SKIP_WAITING" });
  });
});
void registerOffline(() => {
  showUpdate();
});
