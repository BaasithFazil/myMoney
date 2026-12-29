import { configure, intervals } from "./security.js";
import { platformAvailable, enroll } from "./passkeys.js";
import { storageStatus, requestStorage, version } from "./pwa.js";

export async function mount(root, { state, registration, changed }) {
  const $ = (id) => root.querySelector("#" + id);
  const form = $("securityForm"),
    action = $("securityAction"),
    message = $("securityError");
  const available = await platformAvailable();
  $("securityStatus").textContent = state.enabled
    ? "PIN enabled · Locks after " + state.minutes + " min of inactivity."
    : "Lock disabled. Anyone with access to this browser can open MyMoney.";
  $("biometricInfo").textContent = state.passkey
    ? "Passkey registered. Removing it here leaves any credential in your device password manager."
    : available
      ? "Use a passkey with Face ID, Touch ID or device verification. Your PIN remains available."
      : "Platform passkeys are unavailable here. Use your PIN.";
  for (const option of [...action.options]) {
    if (
      (!state.enabled && option.value !== "pin") ||
      (option.value === "passkey" && !available && !state.passkey)
    )
      option.remove();
    else if (option.value === "passkey" && state.passkey)
      option.textContent = "Remove passkey";
    else if (option.value === "pin" && !state.enabled)
      option.textContent = "Set PIN";
  }
  for (const n of intervals)
    $("lockMinutes").append(
      new Option(n + " min", n, false, n === state.minutes),
    );
  $("oldPin").disabled = $("currentLabel").hidden = !state.enabled;
  action.onchange = () => {
    $("newFields").disabled = $("newFields").hidden = action.value !== "pin";
    $("timeoutLabel").hidden = action.value !== "minutes";
    for (const field of form.querySelectorAll("input")) field.value = "";
    message.textContent = "";
  };
  action.onchange();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const choice = action.value;
    if (choice === "pin" && $("newPin").value !== $("newAgain").value) {
      message.textContent = "PINs do not match.";
      return;
    }
    if (
      choice === "disable" &&
      !confirm(
        "Remove the PIN and passkey lock? This device will open without authentication.",
      )
    )
      return;
    const button = $("saveSecurity");
    if (button.disabled) return;
    button.disabled = true;
    const value =
      choice === "minutes"
        ? Number($("lockMinutes").value)
        : choice === "passkey"
          ? state.passkey
            ? null
            : enroll
          : $("newPin").value;
    const old = $("oldPin").value;
    for (const field of form.querySelectorAll("input")) field.value = "";
    try {
      const result = await configure(state, choice, value, old);
      if (result.ok) {
        changed();
        return;
      }
      if (result.until > Date.now()) {
        location.reload();
        return;
      }
      message.textContent =
        "Incorrect PIN. " + result.remaining + " attempts before a delay.";
    } catch {
      message.textContent =
        "Change cancelled or unavailable. Your existing settings remain in effect.";
    } finally {
      button.disabled = false;
    }
  };
  $("version").textContent = "MyMoney " + version;
  $("persistence").textContent = await storageStatus();
  $("persist").disabled = !navigator.storage?.persist;
  $("persist").onclick = async () => {
    $("persistence").textContent = await requestStorage();
  };
  const status = $("workerStatus");
  status.textContent = "Checking offline availability…";
  registration.then((reg) => {
    status.textContent = reg?.waiting
      ? "Update ready."
      : reg?.active
        ? "Offline cache installed."
        : reg
          ? "Installing offline files…"
          : "Offline installation unavailable.";
    $("checkUpdate").disabled = !reg;
    if (reg && !reg.active)
      navigator.serviceWorker.ready.then(() => {
        status.textContent = "Offline cache installed.";
      });
    $("checkUpdate").onclick = async () => {
      try {
        await reg.update();
        status.textContent = reg.waiting
          ? "Update ready."
          : reg.installing
            ? "Downloading update…"
            : "No new update found.";
      } catch {
        status.textContent = "Unable to check. Try again online.";
      }
    };
  });
}
