import Dexie from "./vendor/dexie.mjs";

// Device credentials never enter the financial database, exports or recovery copies.
Dexie.debug = false;
const device = new Dexie("MyMoneyDevice");
device.version(1).stores({ preferences: "id", navigation: "token,expires" });
const table = device.preferences;
const iterations = 600000;
export const intervals = [1, 2, 5, 10, 15, 30];
export const random = (length = 32) =>
  crypto.getRandomValues(new Uint8Array(length));
const fresh = () => ({
  id: "security",
  revision: crypto.randomUUID(),
  enabled: true,
  minutes: 5,
  privacy: false,
  attempts: 0,
  until: 0,
});
export async function readSecurity() {
  return device.transaction("rw", table, async () => {
    let s = await table.get("security");
    if (!s) {
      s = fresh();
      await table.add(s);
    }
    if (
      typeof s.enabled !== "boolean" ||
      !intervals.includes(s.minutes) ||
      !s.revision
    )
      throw Error("Invalid device settings");
    return s;
  });
}
async function derive(pin, salt) {
  if (!/^\d{6}$/.test(pin) || typeof pin !== "string")
    throw Error("Enter exactly six digits.");
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(pin),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", iterations, salt },
      key,
      256,
    ),
  );
}
export function equal(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function update(expected, fn) {
  return device.transaction("rw", table, async () => {
    const s = await table.get("security");
    if (!s || s.revision !== expected.revision)
      throw Error("Device settings changed. Reload to continue.");
    const result = fn(s);
    await table.put(s);
    return result;
  });
}
export async function verifyPIN(expected, pin) {
  if (!expected.enabled || !expected.verifier) throw Error("PIN is not set.");
  const now = Date.now();
  if (expected.until > now) return { ok: false, until: expected.until };
  const candidate = await derive(pin, expected.salt);
  // Derivation runs outside IndexedDB. Serialize the decision and counters across tabs.
  return update(expected, (s) => {
    const time = Date.now();
    if (s.until > time) return { ok: false, until: s.until };
    if (equal(candidate, s.verifier)) {
      s.attempts = 0;
      s.until = 0;
      return { ok: true, state: s };
    }
    s.attempts++;
    if (s.attempts >= 5)
      s.until = time + Math.min(900000, 30000 * 2 ** (s.attempts - 5));
    return {
      ok: false,
      until: s.until,
      remaining: Math.max(0, 5 - s.attempts),
    };
  });
}
export async function configure(expected, action, value, current) {
  if (expected.enabled && expected.verifier) {
    const auth = await verifyPIN(expected, current);
    if (!auth.ok) return auth;
  } else if (action !== "pin") throw Error("Set a PIN first.");
  if (action === "passkey" && value) value = await value();
  const salt = action === "pin" ? random(16) : null;
  const verifier = salt ? await derive(value, salt) : null;
  return update(expected, (s) => {
    if (action === "pin")
      Object.assign(s, {
        enabled: true,
        salt,
        verifier,
        iterations,
        attempts: 0,
        until: 0,
      });
    else if (action === "disable") {
      delete s.passkey;
      delete s.salt;
      delete s.verifier;
      delete s.iterations;
      s.enabled = false;
    } else if (action === "passkey") {
      if (value) s.passkey = value;
      else delete s.passkey;
    } else if (action === "minutes" && intervals.includes(value))
      s.minutes = value;
    else throw Error("Invalid setting.");
    s.revision = crypto.randomUUID();
    return { ok: true, state: s };
  });
}
export function setPrivacy(s, value) {
  return update(s, (current) => {
    current.privacy = !!value;
    return current;
  });
}
export function passkeySuccess(s) {
  return update(s, (current) => {
    current.until = 0;
    current.attempts = 0;
    return current;
  });
}
export const expired = (last, minutes, now = Date.now()) =>
  now < last || now - last >= minutes * 60000;

// A null destination is a rotating tab grant. Explicit reload grants stay
// bound to a single path (e.g. when changing the privacy setting).
export async function grantNavigation(s, destination) {
  return device.transaction("rw", table, device.navigation, async () => {
    const current = await table.get("security");
    if (current.revision !== s.revision)
      throw Error("Security settings changed.");
    const token = crypto.randomUUID();
    await device.navigation.where("expires").belowOrEqual(Date.now()).delete();
    await device.navigation.add({
      token,
      destination,
      revision: s.revision,
      expires: Date.now() + (destination === null ? s.minutes * 60000 : 10000),
    });
    return token;
  });
}
export async function touchTab(token, state, activity) {
  if (!token) return;
  await device.transaction("rw", device.navigation, async () => {
    const grant = await device.navigation.get(token);
    if (
      grant?.destination === null &&
      grant.revision === state.revision &&
      grant.expires > activity
    ) {
      await device.navigation.update(token, {
        expires: activity + state.minutes * 60000,
      });
    }
  });
}
export function revokeTab(token) {
  return device.navigation.delete(token);
}

export function clearDeviceSettings() {
  return device.transaction("rw", device.tables, async () => {
    for (const store of device.tables) await store.clear();
  });
}
export async function consumeNavigation(s, destination, token) {
  if (!token || !s.verifier) return false;
  return device.transaction("rw", table, device.navigation, async () => {
    const grant = await device.navigation.get(token);
    await device.navigation.delete(token);
    return (
      !!grant &&
      grant.destination === destination &&
      grant.expires > Date.now() &&
      grant.expires <= Date.now() + s.minutes * 60000 &&
      grant.revision === s.revision &&
      (await table.get("security")).revision === s.revision
    );
  });
}
