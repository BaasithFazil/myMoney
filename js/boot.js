import { mountShell } from "./shell.js";
import {
  readSecurity,
  verifyPIN,
  configure,
  passkeySuccess,
  grantNavigation,
  consumeNavigation,
  expired,
  setPrivacy,
} from "./security.js";
import { platformAvailable, authenticate } from "./passkeys.js";
import { registerUpdates } from "./pwa.js";

mountShell();
const $ = (id) => document.getElementById(id);
const workspace = $("workspace");
const page = document.querySelector("script[data-page]").dataset.page;
const pages = [
  "app",
  "transactions",
  "accounts",
  "categories",
  "analytics",
  "goals",
  "data",
  "settings",
];
const tokenKey = "mymoney-navigation";
let state,
  unlocked = false,
  loaded = false,
  lastActivity,
  timer,
  countdown,
  busy = false;
const channel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("mymoney-security")
    : null;
const registration = registerUpdates().catch(() => undefined);
// Never print raw IndexedDB errors (they can include keys or record contents).
function unexpected(event) {
  event.preventDefault();
  const notice = $("deviceError");
  notice.hidden = false;
  notice.textContent =
    "Something went wrong. Check your last change before retrying.";
}
window.addEventListener("unhandledrejection", unexpected);
window.addEventListener("error", unexpected);
const lockForm = $("unlockForm");
const pin = $("unlockPin");
const action = $("unlockButton");
const error = $("unlockError");
const setup = () => state.enabled && !state.verifier;

function blocked(until) {
  clearInterval(countdown);
  const tick = () => {
    const seconds = Math.ceil((until - Date.now()) / 1000);
    action.disabled = seconds > 0;
    if (seconds > 0)
      error.textContent =
        "Too many attempts. Try again in " + seconds + " seconds.";
    else {
      clearInterval(countdown);
      error.textContent = "";
    }
  };
  countdown = setInterval(tick, 1000);
  tick();
}
function failure() {
  workspace.hidden = true;
  workspace.inert = true;
  unlocked = false;
  $("gate").hidden = false;
  lockForm.hidden = true;
  $("gateStatus").textContent =
    "Unable to open MyMoney. Check HTTPS, browser storage and available space, then reload. Do not clear site data.";
}
function lock() {
  unlocked = false;
  clearTimeout(timer);
  for (const field of workspace.querySelectorAll("input[type=password]"))
    field.value = "";
  workspace.hidden = true;
  workspace.inert = true;
  for (const d of workspace.querySelectorAll("dialog[open]")) d.close();
  $("gate").hidden = false;
  lockForm.reset();
  lockForm.hidden = false;
  $("pinAgain").hidden = !setup();
  $("confirmPin").required = setup();
  $("gateTitle").textContent = setup() ? "Create your PIN" : "Unlock MyMoney";
  $("gateStatus").textContent = setup()
    ? "Choose six digits for this device. Your records remain unencrypted. Keep your PIN safe. There is no online reset."
    : "Enter your six-digit PIN.";
  action.textContent = setup() ? "Set PIN and continue" : "Unlock";
  $("usePasskey").hidden = !state.passkey;
  if (state.passkey)
    platformAvailable().then((ok) => {
      $("usePasskey").hidden = !ok;
    });
  error.textContent = "";
  if (state.until > Date.now()) blocked(state.until);
  window.scrollTo(0, 0);
  $("gateTitle").focus({ preventScroll: true });
}
function checkIdle() {
  if (!unlocked || !state.enabled) return;
  if (expired(lastActivity, state.minutes)) lock();
  else {
    clearTimeout(timer);
    timer = setTimeout(
      checkIdle,
      state.minutes * 60000 - (Date.now() - lastActivity) + 1,
    );
  }
}
function activity(event) {
  if (!unlocked || !state.enabled || !event.isTrusted) return;
  if (expired(lastActivity, state.minutes)) {
    if (
      event.cancelable &&
      event.type !== "touchmove" &&
      event.type !== "wheel"
    )
      event.preventDefault();
    event.stopImmediatePropagation();
    lock();
    return;
  }
  lastActivity = Date.now();
}

async function unlock() {
  if (!loaded) {
    if (!pages.includes(page)) throw Error();
    if (page === "settings") {
      const { settings } = await import("./settings.js");
      await settings(state, registration, () => {
        channel?.postMessage("changed");
        location.reload();
      });
    } else await import("./" + page + ".js");
    loaded = true;
  }
  const latest = await readSecurity();
  if (latest.revision !== state.revision || latest.privacy !== state.privacy) {
    location.reload();
    return;
  }
  $("lockNow").hidden = !state.enabled;
  $("privacyToggle").textContent = state.privacy
    ? "Show amounts"
    : "Hide amounts";
  $("privacyToggle").setAttribute("aria-pressed", String(state.privacy));
  $("gate").hidden = true;
  workspace.hidden = false;
  workspace.inert = false;
  unlocked = true;
  lastActivity = Date.now();
  checkIdle();
  if (location.hash === "#schedules") $("schedules")?.scrollIntoView();
}
async function submit(passkey) {
  if (busy || unlocked) return;
  busy = true;
  const entry = pin.value,
    confirm = $("confirmPin").value;
  lockForm.reset();
  error.textContent = "";
  action.disabled = true;
  $("usePasskey").disabled = true;
  let success = false;
  try {
    if (passkey) {
      await authenticate(state.passkey);
      state = await passkeySuccess(state);
    } else {
      const creating = setup();
      if (creating && entry !== confirm) {
        error.textContent = "The PINs do not match.";
        return;
      }
      const result = creating
        ? await configure(state, "pin", entry)
        : await verifyPIN(state, entry);
      if (!result.ok) {
        state.until = result.until;
        if (result.until > Date.now()) blocked(result.until);
        else
          error.textContent =
            "Incorrect PIN. " + result.remaining + " attempts before a delay.";
        return;
      }
      state = result.state;
      if (creating) channel?.postMessage("changed");
    }
    clearInterval(countdown);
    success = true;
    lockForm.hidden = true;
    $("gateStatus").textContent = "Opening MyMoney…";
  } catch {
    error.textContent = passkey
      ? "Passkey unavailable or cancelled. Enter your PIN."
      : "Unable to verify. Reload and try again.";
  } finally {
    busy = false;
    action.disabled = state.until > Date.now();
    $("usePasskey").disabled = false;
  }
  if (success) await unlock().catch(failure);
}
lockForm.onsubmit = (e) => {
  e.preventDefault();
  submit(false);
};
$("usePasskey").onclick = () => submit(true);
$("lockNow").onclick = () => {
  lock();
  channel?.postMessage("lock");
};

async function navigate(url) {
  if (!unlocked) return;
  try {
    if (state.enabled) {
      const token = await grantNavigation(state, url.pathname);
      if (!unlocked) return;
      sessionStorage.setItem(tokenKey, token);
    }
  } catch {
    /* A browser blocking session storage will ask for a fresh PIN. */
  }
  if (unlocked) location.assign(url.href);
}
workspace.addEventListener("click", (e) => {
  const link = e.target.closest("a[href]");
  if (
    !link ||
    !state.enabled ||
    e.defaultPrevented ||
    e.button ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey ||
    e.altKey ||
    link.target ||
    link.download
  )
    return;
  const url = new URL(link.href);
  if (
    url.origin !== location.origin ||
    url.pathname === location.pathname ||
    !url.pathname.endsWith(".html")
  )
    return;
  e.preventDefault();
  navigate(url);
});
$("privacyToggle").onclick = async () => {
  try {
    state = await setPrivacy(state, !state.privacy);
    channel?.postMessage("changed");
    if (state.enabled) {
      const token = await grantNavigation(state, location.pathname);
      if (!unlocked) return;
      try {
        sessionStorage.setItem(tokenKey, token);
      } catch {}
    }
    location.reload();
  } catch {
    failure();
  }
};
if (channel)
  channel.onmessage = ({ data }) => {
    if (data === "changed") location.reload();
    else if (data === "lock" && state?.enabled && unlocked) lock();
  };
for (const event of [
  "pointerdown",
  "keydown",
  "input",
  "wheel",
  "touchmove",
  "click",
])
  document.addEventListener(event, activity, {
    capture: true,
    passive: event === "touchmove" || event === "wheel",
  });
document.addEventListener("visibilitychange", () => {
  document.documentElement.classList.toggle("screened", document.hidden);
  if (!document.hidden) {
    checkIdle();
    if (unlocked)
      readSecurity()
        .then((s) => {
          if (s.revision !== state.revision || s.privacy !== state.privacy)
            location.reload();
        })
        .catch(failure);
  }
});
window.addEventListener("pagehide", () => {
  document.documentElement.classList.add("screened");
  if (unlocked && state.enabled) lock();
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

async function start() {
  if (!window.isSecureContext || !crypto.subtle || window.top !== window.self)
    throw Error();
  state = await readSecurity();
  document.documentElement.classList.toggle("private", state.privacy);
  let token;
  try {
    token = sessionStorage.getItem(tokenKey);
    sessionStorage.removeItem(tokenKey);
  } catch {}
  if (
    !state.enabled ||
    (await consumeNavigation(state, location.pathname, token))
  )
    await unlock();
  else lock();
}
await start().catch(failure);
