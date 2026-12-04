/**
 * Entry point of the floating timer PWA: composes store, ticker, beeper, the
 * float manager (owner of the face's placement) and the float control. Owns no
 * timer rules of its own; gates startup on release selection, then wires the single time source.
 */
import { Beeper } from "./audio";
import { bindFloatControl } from "./float/control";
import { isDocPipSupported } from "./float/docpip";
import { FloatManager } from "./float/manager";
import { isVideoPipSupported, VideoPip } from "./float/videopip";
import { activateUpdate, registerOffline } from "./offline";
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

const showUpdate = (): void => {
  updateButton.hidden = false;
};
updateButton.addEventListener("click", () => {
  updateButton.disabled = true;
  void navigator.serviceWorker.ready
    .then(async (registration) => {
      const worker = registration.waiting;
      if (worker !== null) await activateUpdate(worker);
    })
    .catch((error: unknown) => {
      console.warn("Could not activate the app update", error);
    })
    .finally(() => {
      updateButton.disabled = false;
    });
});

floatStatus.textContent = "Checking for updates...";
if (await registerOffline(showUpdate)) {
  floatStatus.textContent = "";
  const store = createStore(() => epoch(Date.now()));
  const beeper = new Beeper();

  // Keep page-lifetime resources through back/forward-cache restores; pagehide is not disposal.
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
}
