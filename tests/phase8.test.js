import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import Dexie from "../js/vendor/dexie.mjs";
import { db, initializeDatabase } from "../js/db.js";
import {
  saveGoal,
  archiveGoal,
  contribute,
  progress,
  savingsSnapshot,
} from "../js/savings.js";
import {
  saveTransfer,
  deleteTransfer,
  getAccountNetBalance,
  updateAccountDetails, deleteAccount, calculateAccountBalance, recordRepayment, deleteTransaction, saveLoan,
} from "../js/ledger.js";

const goal = {
  name: "Trip",
  account_id: "cash",
  deadline: "2030-02-10",
  target_minor: 12000,
  color: "#123456",
  icon: "✈️",
};
const accounts = [
  { id: "cash", name: "Cash", type: "cash", opening_balance_minor: 10000 },
  { id: "bank", name: "Bank", type: "bank", opening_balance_minor: 0 },
  { id: "cc", name: "Card", type: "credit_card" },
  { id: "old", name: "Old", type: "cash", archived: true },
];
const post = (id, amount, kind = "add", account_id = "cash") =>
  contribute(db, { goal_id: id, amount_minor: amount, kind, account_id });
const transfer = {
  from_account_id: "cash",
  to_account_id: "bank",
  amount_minor: 3000,
  date: "2026-01-01",
};

test("version 1 upgrade preserves records and custom settings", async () => {
  const old = new Dexie("MyMoneyDB");
  old.version(1).stores({
    accounts: "id, name, type, archived",
    categories: "id, name, type, archived",
    transactions: "id, account_id, category_id, type, date, recurring_id",
    transfers: "id, from_account_id, to_account_id, date",
    budgets: "id, category_id, month, year",
    recurring: "id, account_id, category_id, next_date",
    savings_goals: "id, name, deadline",
    settings: "key",
  });
  await old.open();
  await old.settings.put({
    key: "app",
    value: { schemaVersion: 1, currency: "LKR", custom: true },
  });
  await old.accounts.bulkPut(accounts);
  for (const name of [
    "categories",
    "transactions",
    "transfers",
    "budgets",
    "recurring",
  ])
    await old.table(name).add({ id: name, name: "Existing" });
  old.close();
  await initializeDatabase();
  assert.equal(db.verno, 2);
  assert.deepEqual((await db.settings.get("app")).value, {
    schemaVersion: 2,
    currency: "LKR",
    custom: true,
  });
  assert.equal(await db.accounts.count(), 4);
  for (const name of [
    "categories",
    "transactions",
    "transfers",
    "budgets",
    "recurring",
  ]) {
    assert.deepEqual(await db.table(name).get(name), {
      id: name,
      name: "Existing",
    });
    await db.table(name).clear();
  }
});

async function reset() {
  for (const t of [
    db.savings_goals,
    db.savings_contributions,
    db.transfers,
    db.transactions,
  ])
    await t.clear();
  return saveGoal(db, goal);
}
test("progress, inclusive monthly rounding, overdue and completed", () => {
  const p = progress(goal, 1999, "2029-12-31");
  assert.equal(p.monthly, 3334);
  assert.equal(p.percent, 16.6);
  assert.equal(progress(goal, 0, goal.deadline).status, "In progress");
  assert.equal(progress(goal, 0, "2030-02-11").status, "Overdue");
  assert.equal(progress(goal, 12000, "2030-02-11").status, "Completed");
});
test("concurrent reservations, archive and restore cannot double count funds", async () => {
  const a = await reset();
  const b = await saveGoal(db, { ...goal, name: "Car" });
  const results = await Promise.allSettled([post(a, 6000), post(b, 6000)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const [winner, other] = results[0].status === "fulfilled" ? [a, b] : [b, a];
  await archiveGoal(db, winner, true);
  await assert.rejects(post(other, 4001));
  await post(other, 4000);
  assert.equal((await savingsSnapshot(db)).saved, 4000);
  await archiveGoal(db, winner, false);
  assert.equal((await savingsSnapshot(db)).saved, 10000);
});
test("validation, edit, withdrawals and relinking preserve history and balances", async () => {
  const id = await reset();
  for (const account_id of ["cc", "old", "missing"])
    await assert.rejects(saveGoal(db, { ...goal, account_id }));
  for (const n of [-1, 0, 0.5, 10001]) await assert.rejects(post(id, n));
  await post(id, 8000);
  await assert.rejects(
    updateAccountDetails(db, "cash", { name: "Cash", type: "credit_card" }),
    /reserved/,
  );
  await assert.rejects(post(id, 8001, "withdraw"));
  await assert.rejects(saveGoal(db, { ...goal, id, target_minor: 7999 }));
  await assert.rejects(saveGoal(db, { ...goal, id, account_id: "bank" }));
  await saveGoal(db, { ...goal, id, name: "Holiday", target_minor: 8000 });
  assert.equal((await savingsSnapshot(db)).completed, 1);
  await post(id, 8000, "withdraw");
  await saveGoal(db, { ...goal, id, account_id: "bank" });
  const { rows } = await savingsSnapshot(db);
  assert.equal(rows[0].history.length, 2);
  assert.equal(rows[0].saved, 0);
  assert.equal(rows[0].history[0].account_id, "cash");
  assert.equal(await db.transactions.count(), 0);
  assert.equal(await db.transfers.count(), 0);
  assert.equal(
    getAccountNetBalance(await db.accounts.toArray(), [], []),
    10000,
  );
});
test("funds cannot be reallocated by transferring, editing or reversing", async () => {
  const id = await reset();
  await post(id, 7000);
  await assert.rejects(saveTransfer(db, { ...transfer, amount_minor: 3001 }));
  const tid = await saveTransfer(db, transfer);
  const other = await saveGoal(db, { ...goal, account_id: "bank" });
  await post(other, 3000, "add", "bank");
  await assert.rejects(deleteTransfer(db, tid));
  await assert.rejects(
    saveTransfer(db, { ...transfer, id: tid, amount_minor: 2000 }),
  );
  await post(other, 3000, "withdraw", "bank");
  await deleteTransfer(db, tid);
  assert.equal((await savingsSnapshot(db)).saved, 7000);
});
test("later spending reports shortfalls without changing recorded expenses", async () => {
  const id = await reset();
  await post(id, 9000);
  await db.transactions.add({
    id: "bill",
    type: "expense",
    account_id: "cash",
    amount_minor: 2000,
  });
  assert.equal((await savingsSnapshot(db)).shortfalls[0].available, -1000);
  await assert.rejects(post(id, 1));
  await post(id, 1000, "withdraw");
  assert.equal((await savingsSnapshot(db)).shortfalls.length, 0);
  assert.equal((await db.transactions.get("bill")).amount_minor, 2000);
});
test("goal form, history and dashboard summary keep net, income and spending intact", async () => {
  await reset();
  await db.savings_goals.clear();
  function page(name) {
    const { window } = new JSDOM(readFileSync(name + ".html", "utf8"), {
      url: "https://localhost/",
    });
    for (const key of ["window", "document", "location", "FormData", "Option"])
      globalThis[key] = window[key];
    window.HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    window.HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
  page("goals");
  await (await import("../js/goals.js")).mount();
  const el = (id) => document.getElementById(id);
  el("newGoal").click();
  const f = el("goalForm");
  f.elements.namedItem("name").value = "Emergency";
  f.elements.account_id.value = "cash";
  f.elements.amount.value = "100.00";
  f.elements.deadline.value = "2035-12-31";
  await f.onsubmit({ preventDefault() {} });
  assert.equal(el("sheet").open, false, el("error").textContent);
  document.querySelector(".goal-actions button").click();
  f.elements.amount.value = "25.25";
  f.elements.note.value = "First deposit";
  await f.onsubmit({ preventDefault() {} });
  assert.match(el("active").textContent, /First deposit/);
  assert.match(el("saved").textContent, /25\.25/);
  page("index");
  await (await import("../js/app.js")).mount();
  assert.match(el("goalSummary").textContent, /25\.25/);
  assert.match(el("totalBalance").textContent, /100\.00/);
  for (const key of ["totalIncome", "totalExpenses"])
    assert.match(el(key).textContent, /0\.00/);
});

test("loans cannot exceed available funds even with concurrent submissions", async () => {
  const goalId = await reset();
  const loan = { id: "large", account_id: "funded", borrower: "Sam",
    amount_minor: 2000000, date: "2025-03-01" };
  await db.accounts.add({ id: "funded", type: "bank", opening_balance_minor: 1000000 });
  await assert.rejects(saveLoan(db, loan), /Insufficient/);
  await assert.rejects(saveLoan(db, { ...loan, account_id: "cc" }), /credit card/);
  await post(goalId, 1000);
  await assert.rejects(saveLoan(db, { ...loan, account_id: "cash", amount_minor: 9001 }), /Insufficient/);
  const results = await Promise.allSettled(["first", "second"].map(id =>
    saveLoan(db, { ...loan, id, amount_minor: 1000000 })));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.match(results.find(r => r.status === "rejected").reason.message, /Insufficient/);
  assert.equal(await db.transactions.count(), 1);
});

test("account corrections, deletion and partial loan repayments", async () => {
  const goalId = await reset();
  await post(goalId, 1000);
  await assert.rejects(updateAccountDetails(db, "cash", {
    ...accounts[0], opening_balance_minor: 999,
  }), /reserved/);
  await assert.rejects(deleteAccount(db, "cash"), /linked/);
  const account = { id: "extra", archived: false, color: "#123456", type: "bank", name: "Extra", opening_balance_minor: 0 };
  await db.accounts.add(account);
  const loan = { id: "lent", account_id: account.id, borrower: "Sam",
    type: "loan", amount_minor: 3000, date: "2025-03-01" };
  await db.transactions.add(loan);
  await updateAccountDetails(db, account.id, { ...account, opening_balance_minor: 5000 });
  const corrected = await db.accounts.get(account.id);
  await assert.rejects(deleteAccount(db, account.id), /linked/);
  await assert.rejects(recordRepayment(db, loan.id, 500, "2025-02-28"), /predate/);
  const partial = await recordRepayment(db, loan.id, 500, loan.date);
  const rows = await db.transactions.toArray();
  assert.equal(calculateAccountBalance(corrected, rows, []), 2500);
  assert.equal(calculateAccountBalance({ ...corrected, type: "credit_card" }, rows, []), 7500);
  await assert.rejects(recordRepayment(db, loan.id, 2501, loan.date), /exceeds/);
  await assert.rejects(deleteTransaction(db, loan.id), /linked/);
  const full = await recordRepayment(db, loan.id, 2500, loan.date);
  assert.equal(calculateAccountBalance(corrected, await db.transactions.toArray(), []), 5000);
  const { names, validate } = await import("../js/backup.js");
  const { historySheet, importPlan } = await import("../js/history-files.js");
  const data = Object.fromEntries(names.map(name => [name, []]));
  data.accounts = [corrected];
  data.settings = [{ key: "app", value: { schemaVersion: 2, currency: "LKR" } }];
  await saveLoan(db, { ...loan, id: "prior", account_id: null, amount_minor: 2000000 });
  assert.equal(calculateAccountBalance(corrected, await db.transactions.toArray(), []), 5000);
  await assert.rejects(recordRepayment(db, "prior", 100, loan.date), /receiving account/);
  const received = await recordRepayment(db, "prior", 100, loan.date, account.id);
  assert.equal(calculateAccountBalance(corrected, await db.transactions.toArray(), []), 5100);
  await assert.rejects(recordRepayment(db, "prior", 2000000, loan.date, "cash"), /exceeds/);
  const complete = { ...data, transactions: await db.transactions.toArray() };
  validate(complete);
  const sheet = historySheet(complete).map(row => row.map(String));
  const imported = importPlan(data, sheet).changes.transactions;
  assert.equal(imported.length, 5);
  assert.equal(imported.find(row => row.id === "prior").account_id, null);
  await deleteTransaction(db, received);
  await deleteTransaction(db, "prior");
  for (const id of [partial, full, loan.id]) await deleteTransaction(db, id);
  await deleteAccount(db, account.id);
  assert.equal(await db.accounts.get(account.id), undefined);
});
