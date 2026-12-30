import "fake-indexeddb/auto";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../js/db.js";
import { readSecurity, configure, grantNavigation } from "../js/security.js";
import { routes } from "../js/views.js";
const read = (file) => readFileSync(file, "utf8");
const base = "https://example.org/finance/";
const { window } = new JSDOM(read("index.html"), { url: base });
for (const key of [
  "window",
  "document",
  "location",
  "sessionStorage",
  "Option",
  "FormData",
  "DOMParser",
])
  globalThis[key] = window[key];
globalThis.BroadcastChannel = undefined;
window.isSecureContext = true;
window.scrollTo = (x, y) => {
  window.scrollY = y ?? x.top;
};
let reduced = false;
window.matchMedia = () => ({ matches: reduced });
const animations = [];
window.HTMLElement.prototype.animate = function (frames, options) {
  animations.push(options.duration);
};
window.HTMLDialogElement.prototype.showModal = function () {
  assert.ok(this.isConnected);
  this.open = true;
};
window.HTMLDialogElement.prototype.close = function () {
  this.open = false;
};
new window.MutationObserver((changes) => {
  for (const change of changes)
    for (const node of change.addedNodes)
      if (node.tagName === "LINK") node.onload?.();
}).observe(document.head, { childList: true });
let waitForFile,
  failFile,
  requests = [];
globalThis.fetch = async (path, options) => {
  const file = path.slice(2);
  assert.equal(options.method, "GET");
  assert.equal(options.body, undefined);
  assert.ok(routes.has(file));
  requests.push(file);
  if (file === failFile) throw Error("offline");
  if (waitForFile?.file === file) await waitForFile.promise;
  return { ok: true, text: async () => read(file) };
};
const el = (id) => document.getElementById(id);
const nav = document.querySelector(".bottom-nav");
const link = (file) => nav.querySelector('[href="' + file + '"]');
const pending = () => el("workspace").hasAttribute("aria-busy");
async function until(predicate) {
  for (let n = 0; n < 200; n++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(
    "Unexpected screen: " +
      location.pathname +
      " " +
      el("deviceError")?.textContent,
  );
}
async function visit(file, element = link(file)) {
  assert.ok(element, file);
  element.click();
  await until(() => !pending());
  assert.equal(location.pathname, "/finance/" + file);
  assert.equal(document.querySelector(".bottom-nav"), nav);
  assert.equal(document.querySelectorAll("main").length, 1);
  assert.equal(document.querySelectorAll(".device-bar").length, 1);
  assert.equal(el("workspace").hidden, false);
  if (link(file)) assert.equal(link(file).getAttribute("aria-current"), "page");
  assert.equal(el("deviceError").hidden, true, el("deviceError").textContent);
}
function delay(file) {
  let release;
  const promise = new Promise((resolve) => (release = resolve));
  waitForFile = { file, promise };
  return () => {
    waitForFile = null;
    release();
  };
}
const state = (await configure(await readSecurity(), "pin", "012345")).state;
sessionStorage.setItem(
  "mymoney-navigation",
  await grantNavigation(state, location.pathname),
);
await import("../js/boot.js");
const auth = sessionStorage.getItem("mymoney-tab");
test("one authenticated shell across tabs, scoped styles, fresh balances and scroll restoration", async () => {
  window.scrollY = 188;
  link("accounts.html").dispatchEvent(
    new window.Event("pointerdown", { bubbles: true }),
  );
  await visit("accounts.html");
  assert.equal(requests.filter((name) => name === "accounts.html").length, 1);
  assert.ok(el("accountsTotal"));
  assert.equal(
    document.querySelector('link[href="./css/accounts.css"]').media,
    "all",
  );
  await db.accounts.add({
    id: "a",
    type: "cash",
    name: "Wallet",
    opening_balance_minor: 12345,
    archived: false,
  });
  await visit("index.html");
  assert.equal(window.scrollY, 188);
  assert.match(el("totalBalance").textContent, /123\.45/);
  assert.equal(
    document.querySelector('link[href="./css/accounts.css"]').media,
    "not all",
  );
  assert.equal(sessionStorage.getItem("mymoney-tab"), auth);
  assert.deepEqual(animations, [280, 280]);
});
test("Netlify pretty links stay inside the animated shell", async () => {
  const accounts = link("accounts.html");
  const home = link("index.html");
  accounts.href = "/finance/accounts";
  home.href = "/finance/";
  const count = animations.length;
  await visit("accounts.html", accounts);
  assert.equal(accounts.getAttribute("aria-current"), "page");
  await visit("index.html", home);
  assert.equal(home.getAttribute("aria-current"), "page");
  assert.equal(animations.length, count + 2);
  accounts.setAttribute("href", "accounts.html");
  home.setAttribute("href", "index.html");
});
test("rapid switches discard late screens and fetch failures preserve current data", async () => {
  const release = delay("analytics.html");
  link("analytics.html").click();
  await visit("goals.html");
  release();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(el("active"));
  assert.equal(location.href, base + "goals.html");
  failFile = "categories.html";
  link(failFile).click();
  await until(() => !pending());
  assert.ok(el("active"));
  assert.equal(el("deviceError").hidden, false);
  failFile = null;
  await visit("categories.html");
});
test("revisits preserve month, category panel and transaction filter without duplicate handlers", async () => {
  document.querySelector('[data-tab="budgets"]').click();
  el("nextBudgetMonth").click();
  const label = el("budgetMonthLabel").textContent;
  await visit("transactions.html");
  const back = document.querySelector(".back-link");
  assert.equal(back.href, base + "categories.html");
  const length = window.history.length;
  back.click();
  await until(() => !!el("budgetsPanel") && !pending());
  assert.equal(el("budgetsPanel").hidden, false);
  assert.equal(el("budgetMonthLabel").textContent, label);
  assert.equal(window.history.length, length);
  window.history.forward();
  await until(
    () => !!document.querySelector('[data-filter="transfer"]') && !pending(),
  );
  await document.querySelector('[data-filter="transfer"]').onclick();
  await visit("categories.html");
  assert.equal(el("budgetsPanel").hidden, false);
  assert.equal(el("budgetMonthLabel").textContent, label);
  await visit("transactions.html");
  assert.equal(
    document.querySelector(".filter-button.active").dataset.filter,
    "transfer",
  );
  assert.equal(
    requests.filter((name) => name === "transactions.html").length,
    1,
  );
  await visit("analytics.html");
  el("previousMonth").click();
  const month = el("selectedMonth").textContent;
  await visit("accounts.html");
  await visit("analytics.html");
  assert.equal(el("selectedMonth").textContent, month);
});
test("browser Back and Forward, reduced motion, schedule and transfer deep links", async () => {
  reduced = true;
  const n = animations.length;
  await visit("index.html");
  await visit(
    "transactions.html",
    document.querySelector('a[href$="#schedules"]'),
  );
  assert.equal(el("schedules").open, true);
  window.history.back();
  await until(() => !!el("totalBalance") && !pending());
  window.history.forward();
  await until(() => !!el("schedules") && !pending());
  assert.equal(el("schedules").open, true);
  assert.equal(animations.length, n);
  await db.accounts.add({
    id: "b",
    type: "bank",
    name: "Bank",
    archived: false,
    opening_balance_minor: 0,
  });
  await visit("goals.html");
  await visit(
    "transactions.html",
    document.querySelector('a[href$="#transfer"]'),
  );
  assert.ok(el("entrySheet").open);
  el("dismiss").click();
});
test("lock cancels pending navigation and blocks access", async () => {
  await visit("settings.html", document.querySelector(".device-bar a"));
  const release = delay("data.html");
  document.querySelector('a[href="data.html"]').click();
  assert.ok(pending());
  el("lockNow").click();
  release();
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(location.href, base + "settings.html");
  assert.equal(el("workspace").hidden, true);
  assert.equal(el("gate").hidden, false);
  assert.equal(sessionStorage.getItem("mymoney-tab"), null);
  assert.equal(el("backup"), null);
});
test("unlock returns to the current tab and data management uses the same shell", async () => {
  el("unlockPin").value = "012345";
  el("unlockButton").click();
  await until(() => !el("workspace").hidden);
  await visit("data.html", document.querySelector('a[href="data.html"]'));
  assert.ok(el("backup"));
  assert.match(el("usage").textContent, /9 tables/);
  await visit("index.html");
  assert.equal(document.querySelector(".bottom-nav"), nav);
  el("lockNow").click();
});
test("category and budget labels resolve stored icon names without changing records", async () => {
  const root = new JSDOM(read("categories.html")).window.document;
  const shopping = (await db.categories.toArray()).find(
    (c) => c.name === "Shopping",
  );
  await db.budgets.put({
    id: "sample",
    category_id: shopping.id,
    month: 3,
    year: 2026,
    amount_minor: 500,
  });
  await db.categories.add({
    id: "custom",
    type: "expense",
    name: "Cycling",
    icon: "🚴‍♀️",
    archived: true,
  });
  const { mount } = await import("../js/categories.js");
  await mount(root, { memory: { date: new Date(2026, 2, 1) } });
  assert.ok(
    [...root.querySelectorAll(".managed-category-icon")].some(
      (icon) => icon.textContent === "🛍️",
    ),
  );
  assert.equal(
    root.querySelector(".budget-category-name").textContent,
    "🛍️ Shopping",
  );
  assert.match(
    root.querySelector(".archived-category span").textContent,
    /🚴‍♀️ Cycling/,
  );
  assert.equal((await db.categories.get(shopping.id)).icon, "shopping-bag");
});
