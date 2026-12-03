// Register offline caching, surface waiting releases, and check on reconnection.
export async function registerOffline(
  onUpdateReady?: () => void,
): Promise<void> {
  if (
    !["https:", "http:"].includes(location.protocol) ||
    !("serviceWorker" in navigator)
  ) {
    return;
  }

  try {
    const registration = await navigator.serviceWorker.register(
      new URL("./service-worker.js", import.meta.url),
      { updateViaCache: "none" },
    );
    let notifiedWorker: ServiceWorker | null = null;
    const notifyIfWaiting = (): void => {
      const worker = registration.waiting;
      if (worker === null || worker === notifiedWorker) return;
      notifiedWorker = worker;
      onUpdateReady?.();
    };
    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (worker === null) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed") notifyIfWaiting();
      });
    });
    notifyIfWaiting();

    const checkForUpdate = (): void => {
      void registration.update().catch((error: unknown) => {
        console.warn("Could not check for an offline app update", error);
      });
    };
    window.addEventListener("online", checkForUpdate);
    if (navigator.onLine) checkForUpdate();
  } catch (error: unknown) {
    // Storage restrictions or offline first visits must not prevent timer use.
    console.warn("Offline caching is unavailable", error);
  }
}
