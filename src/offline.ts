// Select a complete release before startup and offer later updates without interrupting timers.
/** Return whether the current document can start, rather than being replaced by an update. */
export async function registerOffline(
  onUpdateReady?: () => void,
): Promise<boolean> {
  if (
    !["https:", "http:"].includes(location.protocol) ||
    !("serviceWorker" in navigator)
  ) {
    return true;
  }

  const startup = new AbortController();
  const initialController = navigator.serviceWorker.controller;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const prepare = async (): Promise<boolean> => {
    try {
      const registration = await navigator.serviceWorker.register(
        new URL("./service-worker.js", import.meta.url),
        { updateViaCache: "none" },
      );
      let notifiedWorker: ServiceWorker | null = null;
      const notifyIfWaiting = (): void => {
        const worker = registration.waiting;
        if (
          !startup.signal.aborted ||
          worker === null ||
          worker === notifiedWorker
        )
          return;
        notifiedWorker = worker;
        onUpdateReady?.();
      };
      startup.signal.addEventListener("abort", notifyIfWaiting, { once: true });
      let observedWorker: ServiceWorker | null = null;
      const watchInstallation = (): void => {
        const worker = registration.installing;
        if (worker === null || worker === observedWorker) return;
        observedWorker = worker;
        const installed = (): void => {
          if (worker.state === "installed") notifyIfWaiting();
          if (worker.state !== "installing")
            worker.removeEventListener("statechange", installed);
        };
        worker.addEventListener("statechange", installed);
        installed();
      };
      registration.addEventListener("updatefound", watchInstallation);
      watchInstallation();
      const checkForUpdate = async (): Promise<void> => {
        try {
          await registration.update();
        } catch (error: unknown) {
          console.warn("Could not check for an offline app update", error);
        }
      };
      window.addEventListener("online", () => {
        void checkForUpdate();
      });
      notifyIfWaiting();
      startup.signal.throwIfAborted();

      // A real request, not navigator.onLine, decides whether the deployment is reachable.
      await checkForUpdate();
      startup.signal.throwIfAborted();
      const worker = registration.installing;
      if (worker?.state === "installing") {
        await new Promise<void>((resolve) => {
          const installed = (): void => {
            if (worker.state === "installing" && !startup.signal.aborted)
              return;
            worker.removeEventListener("statechange", installed);
            startup.signal.removeEventListener("abort", installed);
            resolve();
          };
          worker.addEventListener("statechange", installed);
          startup.signal.addEventListener("abort", installed, { once: true });
          installed();
        });
      }
      startup.signal.throwIfAborted();
      // Another starting tab may have already activated the release we were waiting for.
      if (
        initialController !== null &&
        navigator.serviceWorker.controller !== initialController
      ) {
        window.location.reload();
        return false;
      }
      const waiting = registration.waiting;
      if (waiting !== null) {
        await activateUpdate(waiting, startup.signal);
        return false;
      }
      return true;
    } catch (error: unknown) {
      // Storage restrictions or offline first visits must not prevent timer use.
      if (!startup.signal.aborted)
        console.warn("Offline caching is unavailable", error);
      return true;
    }
  };

  try {
    // Bound startup even when a reachable network silently stalls rather than rejecting.
    return await Promise.race([
      prepare(),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => {
          resolve(true);
        }, 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    // A completed startup is terminal: late downloads may offer an update, never reload.
    startup.abort();
  }
}

/** Resolve after the updated worker takes control and a replacement navigation is requested. */
export async function activateUpdate(
  worker: ServiceWorker,
  signal?: AbortSignal,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      navigator.serviceWorker.removeEventListener("controllerchange", changed);
      worker.removeEventListener("statechange", failed);
      signal?.removeEventListener("abort", aborted);
    };
    const changed = (): void => {
      cleanup();
      resolve();
    };
    const failed = (): void => {
      if (worker.state !== "redundant") return;
      cleanup();
      reject(new Error("App update activation failed"));
    };
    const aborted = (): void => {
      cleanup();
      reject(new Error("App update activation cancelled"));
    };
    navigator.serviceWorker.addEventListener("controllerchange", changed);
    worker.addEventListener("statechange", failed);
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted === true) {
      aborted();
      return;
    }
    try {
      worker.postMessage({ type: "SKIP_WAITING" });
    } catch (error: unknown) {
      cleanup();
      reject(
        new Error("Could not request app update activation", { cause: error }),
      );
    }
  });
  window.location.reload();
}
