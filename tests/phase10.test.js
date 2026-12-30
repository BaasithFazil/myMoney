import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import {
  readSecurity,
  verifyPIN,
  configure,
  expired,
  grantNavigation,
  consumeNavigation,
  touchTab,
  revokeTab,
  setPrivacy,
} from "../js/security.js";
import { enroll, authenticate } from "../js/passkeys.js";
import { db } from "../js/db.js";
import { makeBackup, snapshot } from "../js/backup.js";
import { formatMoney } from "../js/privacy.js";
import { registerUpdates, requestStorage, storageStatus } from "../js/pwa.js";
const read = (file) => readFileSync(file, "utf8");
const pages = readdirSync(".").filter((f) => f.endsWith(".html"));
const scope = "https://example.org/MyMoney/";
const pin = "064201";
let state;
test("all page entry points are closed by default and load only the shared gate", () => {
  assert.equal(pages.length, 8);
  for (const file of pages) {
    const doc = new JSDOM(read(file)).window.document;
    assert(doc.querySelector("#workspace[hidden][inert] main"));
    assert.equal(doc.querySelectorAll("script").length, 1);
    assert(
      doc.querySelector('script[type=module][src="./js/boot.js"][data-page]'),
    );
    assert.match(
      doc.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
      /form-action 'none'/,
    );
    assert(doc.querySelector('link[rel="apple-touch-icon"]'));
    for (const url of doc.querySelectorAll("[src],[href]")) {
      const link = url.getAttribute("href") || url.getAttribute("src");
      assert.equal(new URL(link, scope).origin, "https://example.org");
    }
  }
});
test("PIN setup, salted verification and credential isolation", async () => {
  state = await readSecurity();
  assert.equal(state.verifier, undefined);
  for (const p of ["abc123", "12345", "1234567", "１２３４５６"])
    await assert.rejects(configure(state, "pin", p));
  state = (await configure(state, "pin", pin)).state;
  assert.equal(state.iterations, 600000);
  assert.equal(state.salt.length, 16);
  assert.equal(state.verifier.length, 32);
  assert.equal((await verifyPIN(state, pin)).ok, true);
  const changed = (await configure(state, "pin", pin, pin)).state;
  assert.notDeepEqual(changed.salt, state.salt);
  assert.notDeepEqual(changed.verifier, state.verifier);
  state = changed;
  const json = JSON.stringify(makeBackup(await snapshot(db)));
  assert.doesNotMatch(json, /verifier|passkey|salt|MyMoneyDevice/);
});
test("concurrent failed attempts persist and delays increase across reloads", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  await Promise.all(
    Array.from({ length: 5 }, () => verifyPIN(state, "999999")),
  );
  const blocked = await readSecurity();
  assert.equal(blocked.attempts, 5);
  assert.equal(blocked.until - Date.now(), 30000);
  assert.equal((await verifyPIN(state, pin)).ok, false);
  assert.equal((await configure(state, "disable", null, pin)).ok, false);
  t.mock.timers.tick(30001);
  const next = await verifyPIN(state, "222222");
  assert.equal(next.until - Date.now(), 60000);
  t.mock.timers.tick(60001);
  state = (await verifyPIN(state, pin)).state;
  assert.equal(state.attempts, 0);
});
test("PIN change, disable, stale state and configurable inactivity", async () => {
  const old = state;
  assert.equal((await configure(state, "pin", "123456", "123456")).ok, false);
  state = (await configure(state, "pin", "123456", pin)).state;
  await assert.rejects(verifyPIN(old, pin));
  assert.equal((await verifyPIN(state, pin)).ok, false);
  assert.equal((await configure(state, "disable", null, pin)).ok, false);
  state = (await configure(state, "minutes", 1, "123456")).state;
  assert.equal(expired(0, state.minutes, 59999), false);
  assert.equal(expired(0, state.minutes, 60000), true);
  assert.equal(expired(100, state.minutes, 0), true);
  state = (await configure(state, "disable", null, "123456")).state;
  assert.equal(state.enabled, false);
  assert.equal(state.verifier, undefined);
  state = (await configure(state, "pin", pin)).state;
});
test("same-tab grants expire, are bound to a destination and are single use", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const target = "/MyMoney/data.html";
  const token = await grantNavigation(state, target);
  assert.equal(await consumeNavigation(state, target, token), true);
  assert.equal(await consumeNavigation(state, target, token), false);
  assert.equal(
    await consumeNavigation(state, "/", await grantNavigation(state, target)),
    false,
  );
  const stale = await grantNavigation(state, target);
  t.mock.timers.tick(10001);
  assert.equal(await consumeNavigation(state, target, stale), false);
});
test("local ES256 passkey enrolment and signed challenge verification", async () => {
  globalThis.location = new URL(scope);
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const hash = (b) => createHash("sha256").update(b).digest();
  const rawId = Buffer.from("unique-id");
  const authData = Buffer.concat([
    hash(location.hostname),
    Buffer.from([5, 0, 0, 0, 1]),
  ]);
  let user,
    wrongOrigin = false;
  const client = (request, type) =>
    Buffer.from(
      JSON.stringify({
        type,
        origin: wrongOrigin ? "https://other.example" : location.origin,
        challenge: Buffer.from(request.challenge).toString("base64url"),
      }),
    );
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: {
      create: async ({ publicKey: q }) => {
        user = q.user.id;
        const data = Buffer.concat([
          authData,
          Buffer.alloc(17),
          Buffer.from([rawId.length]),
          rawId,
        ]);
        data[32] |= 64;
        return {
          rawId,
          response: {
            clientDataJSON: client(q, "webauthn.create"),
            getAuthenticatorData: () => data,
            getPublicKeyAlgorithm: () => -7,
            getPublicKey: () =>
              publicKey.export({ format: "der", type: "spki" }),
          },
        };
      },
      get: async ({ publicKey: q }) => {
        const clientDataJSON = client(q, "webauthn.get");
        const signature = sign(
          "sha256",
          Buffer.concat([authData, hash(clientDataJSON)]),
          privateKey,
        );
        return {
          rawId,
          response: {
            clientDataJSON,
            signature,
            authenticatorData: authData,
            userHandle: user,
          },
        };
      },
    },
  });
  state = (await configure(state, "passkey", enroll, pin)).state;
  await authenticate(state.passkey);
  wrongOrigin = true;
  await assert.rejects(authenticate(state.passkey));
  wrongOrigin = false;
  authData[32] = 1;
  await assert.rejects(authenticate(state.passkey));
  assert.equal((await verifyPIN(state, pin)).ok, true);
  state = (await configure(state, "passkey", null, pin)).state;
  assert.equal(state.passkey, undefined);
});
test("offline release caches only public assets and activates on request", async () => {
  const events = {},
    stored = new Map(),
    deletions = [];
  let skips = 0;
  const cache = {
    addAll: async (reqs) => {
      for (const req of reqs) {
        const file = req.url.slice(scope.length) || "index.html";
        stored.set(req.url, readFileSync(file));
      }
    },
    match: async (r) => stored.get(r.url),
  };
  const self = {
    registration: { scope },
    addEventListener: (type, fn) => (events[type] = fn),
    skipWaiting: async () => skips++,
    clients: { claim: async () => {} },
  };
  const caches = {
    open: async () => cache,
    keys: async () => ["unrelated", "mymoney-shell-v12-" + scope],
    delete: async (key) => deletions.push(key),
  };
  vm.runInNewContext(read("sw.js"), {
    self,
    caches,
    URL,
    Request,
    fetch() {
      throw Error("unexpected network access");
    },
  });
  let result;
  const waitUntil = (p) => {
    result = p;
  };
  events.install({ waitUntil });
  await result;
  assert.equal(skips, 0);
  for (const file of [
    ...pages,
    "js/security.js",
    "js/vendor/dexie.mjs",
    "icons/maskable-512.png",
  ]) {
    result = null;
    events.fetch({
      request: new Request(scope + file),
      respondWith: waitUntil,
    });
    assert.deepEqual(await result, readFileSync(file));
  }
  for (const url of ["unlisted.json", "index.html?key=1", "../outside.html"]) {
    events.fetch({
      request: new Request(new URL(url, scope)),
      respondWith: () => assert.fail("unexpected cache access"),
    });
  }
  events.message({
    data: { type: "ACTIVATE_UPDATE" },
    source: { url: scope + "index.html" },
    waitUntil,
  });
  await result;
  assert.equal(skips, 1);
  events.activate({ waitUntil });
  await result;
  assert.deepEqual(deletions, ["mymoney-shell-v12-" + scope]);
});
test("app modules have no financial upload or console logging paths; icons match manifest sizes", () => {
  for (const file of readdirSync("js").filter((f) => f.endsWith(".js"))) {
    const source = read("js/" + file);
    // The router may request only the allowlisted static HTML template.
    const checked =
      file === "views.js"
        ? source.replace(/fetch\(\s*["']\.\/["']\s*\+\s*file,/, "staticPage(")
        : source;
    assert.doesNotMatch(
      checked,
      /\b(?:fetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|console\.)/,
    );
  }
  for (const icon of [
    ...JSON.parse(read("manifest.json")).icons,
    { src: "icons/apple-touch-icon.png", sizes: "180x180" },
  ]) {
    const bytes = readFileSync(icon.src);
    assert.equal(
      bytes.readUInt32BE(16) + "x" + bytes.readUInt32BE(20),
      icon.sizes,
    );
  }
});
test("persistent storage and waiting update are opt-in", async () => {
  const doc = new JSDOM(
    '<div hidden id="updateNotice"><button id="updateApp"></button></div>',
  ).window.document;
  globalThis.document = doc;
  let posted;
  const reg = {
    waiting: { postMessage: (m) => (posted = m) },
    addEventListener() {},
  };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { register: async () => reg, controller: {}, addEventListener() {} },
  });
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { persisted: async () => false, persist: async () => true },
  });
  assert.match(await storageStatus(), /Best-effort/);
  assert.match(await requestStorage(), /granted/);
  await registerUpdates();
  assert.equal(doc.querySelector("div").hidden, false);
  assert.equal(posted, undefined);
  globalThis.confirm = () => true;
  doc.querySelector("button").click();
  assert.equal(posted.type, "ACTIVATE_UPDATE");
  delete navigator.serviceWorker;
});
test("actual launch gate prevents account rendering and masks amounts after PIN unlock", async () => {
  const { window } = new JSDOM(read("index.html"), {
    url: scope + "index.html",
  });
  for (const k of [
    "window",
    "document",
    "location",
    "sessionStorage",
    "Option",
  ])
    globalThis[k] = window[k];
  window.isSecureContext = true;
  window.scrollTo = () => {};
  globalThis.BroadcastChannel = undefined;
  globalThis.fetch = () =>
    assert.fail("financial data must not leave the device");
  await db.accounts.add({
    id: "test",
    name: "Private account",
    type: "cash",
    opening_balance_minor: 246812,
    archived: false,
  });
  await setPrivacy(state, true);
  const el = (id) => document.getElementById(id);
  async function waitFor(fn) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(el("gateStatus").textContent);
  }
  await import("../js/boot.js");
  await waitFor(() => !el("unlockForm").hidden);
  assert.equal(el("workspace").hidden, true);
  assert.doesNotMatch(el("workspace").textContent, /Private account/);
  el("unlockPin").value = pin;
  el("unlockButton").click();
  await waitFor(() => !el("workspace").hidden);
  assert.match(el("workspace").textContent, /Private account/);
  assert.equal(el("totalBalance").textContent, "••••••");
  assert.equal(formatMoney(12345), "••••••");
  el("lockNow").click();
  assert.equal(el("workspace").hidden, true);
  assert.equal(el("unlockPin").value, "");
  assert.equal((await db.accounts.get("test")).opening_balance_minor, 246812);
});
test("every destination enforces direct launch authentication and renders with a navigation grant", async () => {
  const current = await readSecurity();
  for (const file of pages.filter((f) => f !== "index.html")) {
    const url = scope + file;
    function openPage() {
      const { window } = new JSDOM(read(file), { url });
      for (const k of [
        "window",
        "document",
        "location",
        "sessionStorage",
        "Option",
        "FormData",
      ])
        globalThis[k] = window[k];
      window.isSecureContext = true;
      window.scrollTo = () => {};
    }
    openPage();
    await import("../js/boot.js?locked=" + file);
    assert.equal(document.getElementById("workspace").hidden, true, file);
    assert.equal(document.getElementById("unlockForm").hidden, false, file);
    openPage();
    sessionStorage.setItem(
      "mymoney-navigation",
      await grantNavigation(current, location.pathname),
    );
    await import("../js/boot.js?unlocked=" + file);
    const el = (id) => document.getElementById(id);
    assert.equal(
      el("workspace").hidden,
      false,
      file + " " + el("gateStatus").textContent,
    );
    assert.equal(sessionStorage.getItem("mymoney-navigation"), null);
    if (file === "settings.html") {
      assert.equal(el("lockMinutes").value, "1");
      assert.equal(el("securityAction").value, "pin");
      assert.match(el("version").textContent, /11\.1\.0/);
    }
    el("lockNow").click();
    assert.equal(el("workspace").hidden, true);
  }
});

test("rotating grants honor activity, inactivity and manual revocation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const current = await readSecurity();
  const token = await grantNavigation(current, null);
  t.mock.timers.tick(45000);
  await touchTab(token, current, Date.now());
  t.mock.timers.tick(20000);
  assert.equal(await consumeNavigation(current, null, token), true);
  assert.equal(await consumeNavigation(current, null, token), false);
  const idle = await grantNavigation(current, null);
  t.mock.timers.tick(current.minutes * 60000);
  assert.equal(await consumeNavigation(current, null, idle), false);
  const locked = await grantNavigation(current, null);
  await revokeTab(locked);
  assert.equal(await consumeNavigation(current, null, locked), false);
});

test("one PIN unlock survives app tab switches, redirects and Back, but not locking or reload", async () => {
  const storage = new JSDOM("", { url: scope }).window.sessionStorage;
  let step = 0;
  async function visit(file, path = file, type = "navigate") {
    const { window } = new JSDOM(read(file), { url: scope + path });
    for (const k of ["window", "document", "location", "Option", "FormData"])
      globalThis[k] = window[k];
    globalThis.sessionStorage = storage;
    window.isSecureContext = true;
    window.scrollTo = () => {};
    window.performance.getEntriesByType = () => [{ type }];
    await import("../js/boot.js?visit=" + step++);
  }
  const el = (id) => document.getElementById(id);
  async function unlock() {
    el("unlockPin").value = pin;
    el("unlockButton").click();
    for (let i = 0; i < 250 && el("workspace").hidden; i++)
      await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(el("workspace").hidden, false);
  }
  const leave = () =>
    window.dispatchEvent(
      new window.PageTransitionEvent("pagehide", { persisted: true }),
    );
  await visit("index.html", "");
  assert.equal(el("workspace").hidden, true);
  await unlock();
  for (const [file, path, type] of [
    ["transactions.html"],
    ["accounts.html", "accounts"],
    ["index.html", ""],
    ["goals.html"],
    ["index.html", "", "back_forward"],
  ]) {
    const previous = storage.getItem("mymoney-tab");
    leave();
    await visit(file, path, type);
    assert.equal(el("workspace").hidden, false, file);
    assert.notEqual(storage.getItem("mymoney-tab"), previous);
  }
  el("lockNow").click();
  assert.equal(storage.getItem("mymoney-tab"), null);
  leave();
  await visit("accounts.html");
  assert.equal(el("workspace").hidden, true);
  await unlock();
  leave();
  await visit("accounts.html", "accounts.html", "reload");
  assert.equal(el("workspace").hidden, true);
});
