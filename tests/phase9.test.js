import "fake-indexeddb/auto";
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { initializeDatabase, db } from "../js/db.js";
import {
  snapshot,
  makeBackup,
  restorePlan,
  parseBackup,
  validate,
  commit,
  recovery,
  names,
} from "../js/backup.js";
import { csv, readCSV, workbook, readWorkbook } from "../js/spreadsheets.js";
import {
  columns,
  references,
  historySheet,
  importPlan,
} from "../js/history-files.js";
import { unzipSync, zipSync, strToU8, strFromU8 } from "../js/vendor/fflate.js";
globalThis.DOMParser = new JSDOM("").window.DOMParser;
const date = "2024-02-29",
  now = "2024-02-29T00:00:00.000Z";
const item = {
  account_id: "a",
  category_id: "food",
  type: "expense",
  amount_minor: 1234,
  created_at: now,
  updated_at: now,
};
const tables = {
  accounts: [
    {
      id: "a",
      type: "cash",
      name: "Cash",
      opening_balance_minor: 50000,
      archived: false,
    },
    {
      id: "b",
      type: "bank",
      name: "Bank",
      opening_balance_minor: 5000,
      archived: false,
    },
  ],
  categories: [
    { id: "food", name: "Food", type: "expense", archived: false },
    { id: "salary", name: "Salary", type: "income", archived: false },
  ],
  transactions: [
    {
      ...item,
      id: "one",
      date,
      recurring_id: null,
      note: '=SUM(1,2) "quoted"\nලංකා & <test>',
    },
    {
      ...item,
      id: "two",
      date,
      type: "income",
      category_id: "salary",
      recurring_id: null,
      note: "'literal",
    },
    {
      ...item,
      id: "scheduled:s:" + date,
      date,
      recurring_id: "s",
      note: "Rent",
    },
  ],
  recurring: [
    {
      ...item,
      id: "s",
      name: "Rent",
      paused: true,
      frequency: "monthly",
      archived: false,
      start_date: date,
      next_date: "2024-03-29",
      last_date: date,
      end_date: null,
    },
  ],
  transfers: [
    {
      id: "t",
      from_account_id: "a",
      to_account_id: "b",
      date,
      amount_minor: 190,
      note: "@Transfer",
      created_at: now,
      updated_at: now,
    },
  ],
  budgets: [
    {
      id: "budget",
      month: 2,
      year: 2024,
      category_id: "food",
      amount_minor: 5000,
    },
  ],
  savings_goals: [
    {
      id: "g",
      account_id: "a",
      name: "Car",
      color: "#123456",
      icon: "🚗",
      deadline: "2026-10-01",
      target_minor: 9000,
      archived: false,
    },
  ],
  savings_contributions: [
    {
      id: "c",
      goal_id: "g",
      account_id: "a",
      kind: "add",
      amount_minor: 5000,
      created_at: now,
    },
  ],
  settings: [
    { key: "app", value: { schemaVersion: 2, currency: "LKR", custom: true } },
  ],
};
beforeEach(async () => {
  await db.open();
  for (const t of names) {
    await db.table(t).clear();
    await db.table(t).bulkAdd(tables[t]);
  }
  await recovery.copies.clear();
});
test("JSON preserves all tables, keys, relationships, metadata and safety copy", async () => {
  const original = await snapshot(db);
  const backup = parseBackup(JSON.stringify(makeBackup(original)));
  assert.equal(
    backup.schema.transactions.foreign_keys.category_id,
    "categories",
  );
  await db.accounts.update("a", { name: "Wallet" });
  await db.transactions.clear();
  const before = await snapshot(db);
  const plan = restorePlan(before, backup, "replace");
  assert.deepEqual(await snapshot(db), before);
  await commit(db, plan);
  assert.deepEqual(await snapshot(db), original);
  const safety = (await recovery.copies.get("safety")).backup;
  assert.deepEqual(safety.tables, before);
  await commit(db, restorePlan(original, safety, "replace"));
  assert.deepEqual(await snapshot(db), before);
});
test("merge inserts missing IDs once and keeps conflicting local records", async () => {
  const backup = makeBackup(await snapshot(db));
  await db.transactions.delete("one");
  await db.accounts.update("a", { name: "Wallet" });
  const plan = restorePlan(await snapshot(db), backup, "merge");
  assert.equal(plan.rows.filter((r) => r.action === "Keep local").length, 1);
  await commit(db, plan);
  assert.equal((await db.accounts.get("a")).name, "Wallet");
  assert.equal(await db.transactions.count(), 3);
  await commit(db, restorePlan(await snapshot(db), backup, "merge"));
  assert.equal(await db.transactions.count(), 3);
});
for (const format of ["csv", "xlsx"])
  test(
    format +
      " history round trip including scheduled entries, transfers, Unicode and formula-like notes",
    async () => {
      const before = await snapshot(db);
      const rows = historySheet(before);
      if (format === "csv") assert.ok(csv(rows).includes("\"'=SUM"));
      const parsed =
        format === "csv" ? readCSV(csv(rows)) : readWorkbook(workbook(rows));
      await db.transactions.clear();
      await db.transfers.clear();
      const plan = importPlan(await snapshot(db), parsed);
      await commit(db, plan);
      assert.deepEqual(await snapshot(db), before);
      const repeat = importPlan(before, parsed);
      assert.ok(repeat.rows.every((r) => r.action === "Duplicate"));
    },
  );
test("template opens, shared strings and Excel date serials work, formula cells rejected", () => {
  assert.deepEqual(readWorkbook(workbook([columns], references(tables))), [
    columns,
  ]);
  const files = unzipSync(
    workbook([
      ["date", "type"],
      [45351, "expense"],
    ]),
  );
  const path = "xl/worksheets/sheet1.xml";
  const sheet = strFromU8(files[path]);
  files["xl/sharedStrings.xml"] = strToU8("<sst><si><t>expense</t></si></sst>");
  files[path] = strToU8(
    sheet.replace(/<c r="B2".*?<\/c>/, '<c r="B2" t="s"><v>0</v></c>'),
  );
  assert.deepEqual(readWorkbook(zipSync(files))[1], [date, "expense"]);
  files[path] = strToU8(sheet.replace("<v>45351", "<f>1+1</f><v>45351"));
  assert.throws(() => readWorkbook(zipSync(files)), /Formulas/);
  assert.throws(() => readWorkbook(new Uint8Array(4)));
});
test("reject malformed backups, invalid types, dates, duplicate IDs and broken references", () => {
  for (const mutate of [
    (b) => b.schema_version++,
    (b) => delete b.tables.settings,
    (b) => b.tables.accounts.push(b.tables.accounts[0]),
    (b) => (b.tables.transactions[0].amount_minor = "123"),
    (b) => (b.tables.transactions[0].date = "2025-02-29"),
    (b) => (b.tables.savings_contributions[0].goal_id = "missing"),
    (b) => (b.tables.recurring[0].category_id = "salary"),
    (b) => (b.tables.transfers[0].from_account_id = "b"),
    (b) => (b.tables.savings_contributions[0].amount_minor = 10000),
    (b) => (b.tables.accounts[0].archived = "false"),
  ]) {
    const b = makeBackup(structuredClone(tables));
    mutate(b);
    assert.throws(() => parseBackup(JSON.stringify(b)));
  }
});
test("reject bad rows, duplicate headers, conflicting IDs and transfers using reserved funds", async () => {
  const before = await snapshot(db);
  const row = [date, "expense", "Cash", "Food", "1.25", "Dinner"];
  for (const [index, bad] of [
    [0, "2025-02-29"],
    [1, "other"],
    [2, "missing"],
    [3, "Salary"],
    [4, "1.234"],
    [4, "-12"],
    [4, "0"],
    [7, "one"],
  ]) {
    const r = row.slice();
    r[index] = bad;
    assert.throws(() => importPlan(before, [columns, r]));
  }
  assert.throws(() => readCSV('date,"bad'));
  assert.throws(() => importPlan(before, [[...columns, "date"], row]));
  assert.throws(
    () =>
      importPlan(before, [
        columns,
        [date, "transfer", "Cash", "", "490", "", "Bank"],
      ]),
    /unallocated/,
  );
  const plan = importPlan(before, [columns, row, row]);
  assert.equal(plan.changes.transactions.length, 1);
  await commit(db, plan);
  assert.equal(
    importPlan(await snapshot(db), [columns, row]).changes.transactions.length,
    0,
  );
});
test("stale previews cannot overwrite newer changes", async () => {
  const before = await snapshot(db);
  const plan = restorePlan(before, makeBackup(before), "replace");
  await db.transactions.delete("one");
  await assert.rejects(commit(db, plan), /changed/);
  assert.equal(await db.transactions.count(), 2);
});
test("failed safety write and interrupted replacement both preserve current database", async () => {
  const before = await snapshot(db);
  const other = structuredClone(before);
  other.accounts[0].name = "Changed";
  const plan = restorePlan(before, makeBackup(other), "replace");
  function fail() {
    throw Error("interrupted");
  }
  for (const table of [recovery.copies, db.transactions]) {
    table.hook("creating", fail);
    try {
      await assert.rejects(commit(db, plan), /interrupted/);
    } finally {
      table.hook("creating").unsubscribe(fail);
    }
    assert.deepEqual(await snapshot(db), before);
  }
  assert.deepEqual((await recovery.copies.get("safety")).backup.tables, before);
});
test("merging across installations reuses categories and remaps dependent records", async () => {
  const before = await snapshot(db);
  const other = structuredClone(before);
  other.categories.find((c) => c.id === "food").id = "new-food";
  for (const t of ["transactions", "recurring", "budgets"]) {
    for (const r of other[t])
      if (r.category_id === "food") r.category_id = "new-food";
  }
  other.transactions.push({
    ...other.transactions.find((r) => r.id === "one"),
    id: "other-purchase",
  });
  other.budgets[0].id = "new-budget";
  await commit(db, restorePlan(before, makeBackup(other), "merge"));
  assert.equal(await db.categories.count(), 2);
  assert.equal(await db.budgets.count(), 1);
  assert.equal(
    (await db.transactions.get("other-purchase")).category_id,
    "food",
  );
});
test("failed undo preserves its source safety backup", async () => {
  const before = await snapshot(db);
  const original = structuredClone(before);
  original.accounts[0].name = "Original account";
  const backup = makeBackup(original);
  await recovery.copies.put({ key: "safety", backup });
  const fail = () => {
    throw Error("interrupted");
  };
  db.accounts.hook("creating", fail);
  try {
    await assert.rejects(
      commit(db, restorePlan(before, backup, "replace")),
      /interrupted/,
    );
  } finally {
    db.accounts.hook("creating").unsubscribe(fail);
  }
  assert.deepEqual((await recovery.copies.get("safety")).backup, backup);
});
async function dataPage(onReset) {
  const { window } = new JSDOM(readFileSync("data.html", "utf8"), {
    url: "https://localhost/data.html",
  });
  for (const k of ["window", "document", "Option", "location"])
    globalThis[k] = window[k];
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.onclose?.();
  };
  await (await import("../js/data.js")).mount(document, { onReset });
  return (id) => document.getElementById(id);
}
test("reset requires both confirmations, clears local stores and restores defaults", async () => {
  const { readSecurity, configure, grantNavigation, consumeNavigation } =
    await import("../js/security.js");
  const state = (await configure(await readSecurity(), "pin", "123456")).state;
  const token = await grantNavigation(state, null);
  await recovery.copies.bulkPut([
    { key: "safety", backup: makeBackup(await snapshot(db)) },
    { key: "last" },
  ]);
  let restarted = 0;
  const el = await dataPage(() => restarted++);
  const original = await snapshot(db);
  el("deleteAll").click();
  el("cancelReset").click();
  el("deleteAll").click();
  el("confirmReset").click();
  await el("confirmReset").onclick({ detail: 2 });
  el("cancelReset").click();
  assert.deepEqual(await snapshot(db), original);
  assert.equal(await recovery.copies.count(), 2);
  assert.equal(restarted, 0);
  el("deleteAll").click();
  el("confirmReset").click();
  assert.equal(document.activeElement, el("cancelReset"));
  await el("confirmReset").onclick();
  assert.equal(restarted, 1, el("resetError").textContent);
  for (const table of db.tables) assert.equal(await table.count(), 0);
  assert.equal(await recovery.copies.count(), 0);
  assert.equal((await readSecurity()).verifier, undefined);
  assert.equal(await consumeNavigation(state, null, token), false);
  await initializeDatabase(null);
  assert.equal(await db.categories.count(), 6);
  assert.equal(await db.accounts.count(), 0);
});
test("failed reset rolls back the ledger and keeps local backups", async () => {
  let restarted = false;
  const el = await dataPage(() => (restarted = true));
  const original = await snapshot(db);
  await recovery.copies.put({ key: "safety", backup: makeBackup(original) });
  const table = db.tables.at(-1);
  const clear = table.clear;
  table.clear = async () => {
    throw Error("interrupted");
  };
  try {
    el("deleteAll").click();
    el("confirmReset").click();
    await el("confirmReset").onclick();
  } finally {
    table.clear = clear;
  }
  assert.equal(restarted, false);
  assert.match(el("resetError").textContent, /did not finish/);
  assert.deepEqual(await snapshot(db), original);
  assert.equal(await recovery.copies.count(), 1);
});
test("data page previews and cancels without writes, then confirms CSV once", async () => {
  const el = await dataPage();
  const file = new Blob([
    "date,type,account,category,amount,note\n2026-06-01,expense,Cash,Food,5,Test",
  ]);
  file.name = "demo.csv";
  Object.defineProperty(el("history"), "files", { value: [file] });
  await el("history").onchange();
  assert.equal(el("preview").open, true, el("status").textContent);
  assert.match(el("records").textContent, /Test/);
  el("cancel").click();
  assert.equal(await db.transactions.count(), 3);
  await el("history").onchange();
  await el("apply").onclick();
  assert.equal(await db.transactions.count(), 4);
  assert.match(el("status").textContent, /records written/);
});
