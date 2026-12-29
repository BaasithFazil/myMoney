export const version = "11.0.1";
export async function storageStatus() {
  try {
    if (!navigator.storage?.persisted) return "Status unavailable";
    return (await navigator.storage.persisted())
      ? "Persistent storage granted"
      : "Best-effort storage";
  } catch {
    return "Status unavailable";
  }
}
export async function requestStorage() {
  try {
    if (!navigator.storage?.persist)
      return "Storage requests unavailable in this browser.";
    return (await navigator.storage.persist())
      ? "Persistent storage granted."
      : "Persistence declined. Keep a separate backup.";
  } catch {
    return "Unable to request storage. Keep a separate backup.";
  }
}
export async function registerUpdates() {
  if (!("serviceWorker" in navigator)) return;
  const sw = navigator.serviceWorker;
  const registration = await sw.register("./sw.js", { updateViaCache: "none" });
  const banner = document.getElementById("updateNotice");
  const apply = document.getElementById("updateApp");
  const notify = () => {
    if (registration.waiting && sw.controller) banner.hidden = false;
  };
  let applying = false;
  const alreadyControlled = !!sw.controller;
  sw.addEventListener("controllerchange", () => {
    // Other tabs keep their current forms open until the user reloads.
    if (applying) location.reload();
    else if (alreadyControlled && sw.controller) {
      banner.hidden = false;
    }
  });
  function watch() {
    const worker = registration.installing;
    worker?.addEventListener("statechange", () => {
      if (worker.state === "installed" && sw.controller) banner.hidden = false;
    });
  }
  registration.addEventListener("updatefound", watch);
  watch();
  notify();
  apply.onclick = () => {
    if (
      !confirm(
        "Reload MyMoney now? Save any open forms first. Your stored records will stay on this device.",
      )
    )
      return;
    applying = true;
    if (registration.waiting)
      registration.waiting.postMessage({ type: "ACTIVATE_UPDATE" });
    else location.reload();
  };
  let checked = Date.now();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - checked > 3600000) {
      checked = Date.now();
      registration.update().catch(() => {});
    }
  });
  return registration;
}
