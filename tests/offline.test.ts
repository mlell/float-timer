// Verify that offline registration and update failures never interrupt timer use.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerOffline } from "../src/offline";

const update = vi.fn(() => Promise.resolve());
class WorkerStub extends EventTarget {
  state: ServiceWorkerState = "installed";
  postMessage = vi.fn(() => {
    registration.waiting = null;
    serviceWorker.controller = this;
    serviceWorker.dispatchEvent(new Event("controllerchange"));
  });

  transition(state: ServiceWorkerState): void {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
}

class RegistrationStub extends EventTarget {
  update = update;
  waiting: WorkerStub | null = null;
  installing: WorkerStub | null = null;
}

let registration: RegistrationStub;
const register = vi.fn(() => Promise.resolve(registration));
let serviceWorker: EventTarget & {
  register: typeof register;
  controller: WorkerStub | null;
};
let events: EventTarget;
const reload = vi.fn();

beforeEach(() => {
  registration = new RegistrationStub();
  serviceWorker = Object.assign(new EventTarget(), {
    register,
    controller: new WorkerStub(),
  });
  events = new EventTarget();
  vi.stubGlobal("window", Object.assign(events, { location: { reload } }));
  vi.stubGlobal("location", new URL("https://example.com/timer/"));
  vi.stubGlobal("navigator", {
    onLine: true,
    serviceWorker,
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("registers beside the bundle and checks while connected and on reconnection", async () => {
  await registerOffline();
  expect(register).toHaveBeenCalledWith(
    new URL("../src/service-worker.js", import.meta.url),
    { updateViaCache: "none" },
  );
  expect(update).toHaveBeenCalledOnce();
  events.dispatchEvent(new Event("online"));
  expect(update).toHaveBeenCalledTimes(2);
});

it("activates a waiting release before startup and reloads instead of starting the old app", async () => {
  const waiting = new WorkerStub();
  registration.waiting = waiting;
  const onUpdateReady = vi.fn();

  await expect(registerOffline(onUpdateReady)).resolves.toBe(false);

  expect(waiting.postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  expect(reload).toHaveBeenCalledOnce();
  expect(onUpdateReady).not.toHaveBeenCalled();
});

it("waits for the network check before allowing the cached app to start", async () => {
  let finish = (): void => {};
  update.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const started = vi.fn();
  const startup = registerOffline().then(started);
  await vi.waitFor(() => {
    expect(update).toHaveBeenCalledOnce();
  });
  expect(started).not.toHaveBeenCalled();
  finish();
  await startup;
  expect(started).toHaveBeenCalledWith(true);
  expect(reload).not.toHaveBeenCalled();
});

it("waits for the complete release download before activating it", async () => {
  const worker = new WorkerStub();
  worker.state = "installing";
  registration.installing = worker;
  const startup = registerOffline();
  await vi.waitFor(() => {
    expect(update).toHaveBeenCalledOnce();
  });
  expect(worker.postMessage).not.toHaveBeenCalled();
  registration.waiting = worker;
  registration.installing = null;
  worker.transition("installed");
  await expect(startup).resolves.toBe(false);
  expect(reload).toHaveBeenCalledOnce();
});

it("falls back to the cached release when installation fails", async () => {
  const worker = new WorkerStub();
  worker.state = "installing";
  registration.installing = worker;
  const startup = registerOffline();
  await vi.waitFor(() => {
    expect(update).toHaveBeenCalledOnce();
  });
  registration.installing = null;
  worker.transition("redundant");
  await expect(startup).resolves.toBe(true);
  expect(reload).not.toHaveBeenCalled();
});

it("offers updates discovered after startup without reloading the running app", async () => {
  const onUpdateReady = vi.fn();
  await expect(registerOffline(onUpdateReady)).resolves.toBe(true);
  const worker = new WorkerStub();
  worker.state = "installing";
  registration.installing = worker;
  registration.dispatchEvent(new Event("updatefound"));
  registration.waiting = worker;
  worker.transition("installed");
  expect(onUpdateReady).toHaveBeenCalledOnce();
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("does not reload an already running tab when another tab activates an update", async () => {
  await registerOffline();
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  expect(reload).not.toHaveBeenCalled();
});

it("skips unsupported browsers", async () => {
  vi.stubGlobal("navigator", {});
  await registerOffline();
  expect(register).not.toHaveBeenCalled();
});

it("leaves downloaded standalone files usable without a service worker", async () => {
  vi.stubGlobal("location", new URL("file:///timer.html"));
  await registerOffline();
  expect(register).not.toHaveBeenCalled();
});

it("handles registration failures without rejecting", async () => {
  const error = new Error("Storage denied");
  register.mockRejectedValueOnce(error);
  await expect(registerOffline()).resolves.toBe(true);
  expect(console.warn).toHaveBeenCalledWith(
    "Offline caching is unavailable",
    error,
  );
  events.dispatchEvent(new Event("online"));
  expect(update).not.toHaveBeenCalled();
});

it("handles failed update checks without an unhandled rejection", async () => {
  const error = new Error("Network unavailable");
  update.mockRejectedValueOnce(error);
  await registerOffline();
  events.dispatchEvent(new Event("online"));
  await Promise.resolve();
  expect(console.warn).toHaveBeenCalledWith(
    "Could not check for an offline app update",
    error,
  );
});

it("tries the network even when the connectivity hint says offline, then uses the cached app", async () => {
  vi.stubGlobal("navigator", { onLine: false, serviceWorker });
  update.mockRejectedValueOnce(new Error("Offline"));
  await expect(registerOffline()).resolves.toBe(true);
  expect(update).toHaveBeenCalledOnce();
  expect(reload).not.toHaveBeenCalled();
});

it("falls back without reloading if activating an update fails", async () => {
  const worker = new WorkerStub();
  worker.postMessage.mockImplementationOnce(() => {
    worker.transition("redundant");
  });
  registration.waiting = worker;
  await expect(registerOffline()).resolves.toBe(true);
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  expect(reload).not.toHaveBeenCalled();
});

it("starts the cached app after a stalled registration and only offers its late update", async () => {
  vi.useFakeTimers();
  let finish = (): void => {};
  register.mockImplementationOnce(
    () =>
      new Promise<RegistrationStub>((resolve) => {
        finish = () => {
          resolve(registration);
        };
      }),
  );
  const onUpdateReady = vi.fn();
  const startup = registerOffline(onUpdateReady);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(startup).resolves.toBe(true);
  const worker = new WorkerStub();
  registration.waiting = worker;
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(onUpdateReady).toHaveBeenCalledOnce();
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("starts the cached app after a stalled network check and never reloads on late completion", async () => {
  vi.useFakeTimers();
  let finish = (): void => {};
  update.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const startup = registerOffline();
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(startup).resolves.toBe(true);
  registration.waiting = new WorkerStub();
  serviceWorker.controller = new WorkerStub();
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(registration.waiting.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("starts the cached app after a stalled download and offers its eventual completion", async () => {
  vi.useFakeTimers();
  const worker = new WorkerStub();
  worker.state = "installing";
  registration.installing = worker;
  const onUpdateReady = vi.fn();
  const startup = registerOffline(onUpdateReady);
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(startup).resolves.toBe(true);
  registration.waiting = worker;
  registration.installing = null;
  worker.transition("installed");
  expect(onUpdateReady).toHaveBeenCalledOnce();
  expect(worker.postMessage).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

it("starts the cached app after stalled activation and removes the late reload listener", async () => {
  vi.useFakeTimers();
  const worker = new WorkerStub();
  worker.postMessage.mockImplementationOnce(() => {});
  registration.waiting = worker;
  const startup = registerOffline();
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(startup).resolves.toBe(true);
  expect(worker.postMessage).toHaveBeenCalledOnce();
  serviceWorker.controller = worker;
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(reload).not.toHaveBeenCalled();
});

it("reloads a still-starting old document if another tab already activated the update", async () => {
  let finish = (): void => {};
  update.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const startup = registerOffline();
  await vi.waitFor(() => {
    expect(update).toHaveBeenCalledOnce();
  });
  serviceWorker.controller = new WorkerStub();
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  finish();
  await expect(startup).resolves.toBe(false);
  expect(reload).toHaveBeenCalledOnce();
});
