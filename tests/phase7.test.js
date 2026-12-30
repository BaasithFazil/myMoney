import "fake-indexeddb/auto";
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { JSDOM } from "jsdom";
import { db, initializeDatabase } from "../js/db.js";
import {
  saveTransfer,
  calculateAccountBalance,
  getAccountNetBalance,
} from "../js/ledger.js";
import {
  saveSchedule,
  nextDate,
  processDue,
  setStatus,
  today,
} from "../js/recurring.js";

const accounts = [
  { id: "a", name: "Cash", type: "cash", opening_balance_minor: 5000 },
  { id: "b", name: "Card", type: "credit_card", opening_balance_minor: 2000 },
  { id: "c", name: "Old", archived: true, opening_balance_minor: 100 },
];
const transfer = {
  from_account_id: "a",
  to_account_id: "b",
  amount_minor: 300,
  date: "2024-01-31",
};
const schedule = {
  name: "Rent",
  account_id: "a",
  category_id: "rent",
  type: "expense",
  frequency: "monthly",
  start_date: transfer.date,
  amount_minor: 300,
};
beforeEach(async () => {
  await initializeDatabase();
  for (const table of [db.transactions, db.transfers, db.recurring])
    await table.clear();
  await db.accounts.bulkPut(accounts);
  await db.categories.put({ id: "rent", type: "expense", name: "Rent" });
});
test("repayment, active total, income, expenses, edit and deletion", async () => {
  const tx = [
    { account_id: "a", type: "income", amount_minor: 600 },
    { account_id: "a", type: "expense", amount_minor: 100 },
    { account_id: "b", type: "expense", amount_minor: 50 },
  ];
  const id = await saveTransfer(db, transfer);
  for (const amount of [300, 500, 0]) {
    if (amount === 500)
      await saveTransfer(db, { ...transfer, id, amount_minor: amount });
    if (!amount) await db.transfers.delete(id);
    const rows = await db.transfers.toArray();
    assert.equal(calculateAccountBalance(accounts[0], tx, rows), 5500 - amount);
    assert.equal(calculateAccountBalance(accounts[1], tx, rows), 2050 - amount);
    assert.equal(getAccountNetBalance(accounts, tx, rows), 3450);
    assert.equal(await db.transactions.count(), 0);
  }
});
test("rejects invalid amounts, same, missing and archived accounts", async () => {
  for (const patch of [
    ...[0, -1, 1.1, NaN, Infinity].map((amount_minor) => ({ amount_minor })),
    { to_account_id: "a" },
    { from_account_id: "c" },
    { to_account_id: "c" },
    { to_account_id: "missing" },
  ])
    await assert.rejects(saveTransfer(db, { ...transfer, ...patch }));
  assert.equal(await db.transfers.count(), 0);
});
test("calendar anchors", () => {
  assert.equal(nextDate("2024-02-29", "yearly", "2024-02-29"), "2025-02-28");
  assert.equal(nextDate("2027-02-28", "yearly", "2024-02-29"), "2028-02-29");
  assert.equal(nextDate("2024-02-26", "weekly"), "2024-03-04");
  assert.equal(nextDate("2024-12-31", "daily"), "2025-01-01");
});
test("paused, missed, concurrent catch-up, inclusive end, archive and history", async () => {
  const id = await saveSchedule(db, { ...schedule, end_date: "2024-03-31" });
  await setStatus(db, id, "pause");
  assert.equal((await processDue(db, transfer.date)).posted, 0);
  await setStatus(db, id, "resume");
  assert.equal((await processDue(db, "2024-05-31")).pending, 1);
  const run = () => processDue(db, "2024-05-31", () => true);
  await Promise.all([run(), run()]);
  const history = await db.transactions.orderBy("date").toArray();
  assert.deepEqual(
    history.map((t) => t.date),
    ["2024-01-31", "2024-02-29", "2024-03-31"],
  );
  await saveSchedule(db, { ...schedule, id, amount_minor: 800 });
  assert.deepEqual(await db.transactions.orderBy("date").toArray(), history);
  await setStatus(db, id, "archive");
  assert.equal((await run()).posted, 0);
});
test("archived references block posting and saving", async () => {
  await saveSchedule(db, schedule);
  for (const [table, id] of [
    [db.accounts, "a"],
    [db.categories, "rent"],
  ]) {
    await table.update(id, { archived: true });
    assert.equal((await processDue(db, transfer.date)).blocked, 1);
    await assert.rejects(saveSchedule(db, schedule));
    await table.update(id, { archived: false });
  }
  assert.equal(await db.transactions.count(), 0);
});
test("atomic rollback and retry", async () => {
  await saveSchedule(db, schedule);
  const fail = () => {
    throw Error("failure");
  };
  db.recurring.hook("updating", fail);
  try {
    await assert.rejects(processDue(db, transfer.date));
  } finally {
    db.recurring.hook("updating").unsubscribe(fail);
  }
  assert.equal(await db.transactions.count(), 0);
  assert.equal((await processDue(db, transfer.date)).posted, 1);
  assert.equal((await processDue(db, transfer.date)).posted, 0);
});
test("offline shell assets exist", () => {
  const sw = readFileSync("sw.js", "utf8");
  for (const [, path] of sw.matchAll(/"(\.\/[^"]*)"/g))
    assert.ok(existsSync(path), path);
});
test("startup income, both forms, history and dashboard", async () => {
  await db.categories.put({ id: "salary", type: "income", name: "Salary" });
  await saveSchedule(db, {
    ...schedule,
    name: "Payroll",
    type: "income",
    category_id: "salary",
    start_date: today(),
  });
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
  page("transactions");
  await (await import("../js/transactions.js")).mount();
  assert.equal(await db.transactions.count(), 1);
  const el = (id) => document.getElementById(id);
  for (const action of ["transfer", "schedule"]) {
    await el(action).onclick();
    const f = el("entryForm");
    f.elements.amount.value = "12.34";
    if (action === "schedule") {
      f.elements.namedItem("name").value = "Internet";
      f.elements.category_id.value = "rent";
    }
    await f.onsubmit({ preventDefault() {} });
    assert.equal(el("entrySheet").open, false, el("entryError").textContent);
  }
  assert.equal(await db.recurring.count(), 2);
  assert.equal(
    document.querySelector(".transaction-details strong") !== null,
    true,
  );
  assert.equal((await db.transfers.toArray())[0].amount_minor, 1234);

  await document.querySelector('[data-filter="transfer"]').onclick();

  assert.equal(document.querySelectorAll(".transaction-item").length, 1);
  page("index");
  await (await import("../js/app.js")).mount();
  assert.match(el("recentTransactions").textContent, /Cash → Card/);
  assert.match(el("scheduleList").textContent, /Internet/);
  assert.match(el("totalBalance").textContent, /20\.66/);
  page("accounts");
  await (await import("../js/accounts.js")).mount();
  assert.match(el("accountsTotal").textContent, /20\.66/);
  async function waitFor(check) {
    for (let i = 0; i < 100 && !check(); i++)
      await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(check());
  }
  document.querySelector('[aria-label="Actions for Cash"]').click();
  document.querySelector(".account-actions-menu:not([hidden]) button").click();
  await waitFor(() => el("accountDialog").open);
  assert.equal(el("openingBalance").value, "50.00");
  assert.equal(el("openingBalance").disabled, false);
  el("openingBalance").value = "60.25";
  el("accountForm").requestSubmit();
  await waitFor(() => el("accountsTotal").textContent.includes("30.91"));

  page("transactions");
  await (await import("../js/transactions.js")).mount();
  el("addTransactionTop").click();
  await waitFor(() => el("transactionDialog").open);
  document.querySelector('[data-type="loan"]').click();
  el("borrower").value = "Sam";
  assert.equal(el("deductLoan").validity.valueMissing, true);
  el("deductLoan").value = "yes";
  el("deductLoan").onchange();
  el("transactionAmount").value = "20000";
  el("transactionAccount").value = "a";
  el("transactionForm").requestSubmit();
  await waitFor(() => el("transactionError").textContent.includes("Insufficient"));
  assert.equal(el("transactionDialog").open, true);
  assert.equal(await db.transactions.where("type").equals("loan").count(), 0);
  el("transactionAmount").value = "10";
  el("transactionForm").requestSubmit();
  await waitFor(() => el("transactionsList").textContent.includes("Lent to Sam"));
  await document.querySelector('[data-filter="loans"]').onclick();
  document.querySelector(".transaction-item .edit-transfer").click();
  el("repaymentAmount").value = "3.25";
  el("repaymentForm").requestSubmit();
  await waitFor(() => el("outstandingLoans").textContent.includes("6.75"));
  assert.match(el("transactionsList").textContent, /Repaid by Sam/);
  el("addTransactionTop").click();
  await waitFor(() => el("transactionDialog").open);
  document.querySelector('[data-type="loan"]').click();
  el("deductLoan").value = "no";
  el("deductLoan").onchange();
  assert.equal(el("transactionAccount").hidden, true);
  el("borrower").value = "Alex";
  el("transactionAmount").value = "20000";
  el("transactionForm").requestSubmit();
  await waitFor(() => el("transactionsList").textContent.includes("No deduction"));
  const prior = [...document.querySelectorAll(".transaction-item")]
    .find(item => item.textContent.includes("Alex"));
  prior.querySelector(".edit-transfer").click();
  assert.equal(el("receivingAccount").validity.valueMissing, true);
  el("receivingAccount").value = "a";
  el("repaymentAmount").value = "100";
  el("repaymentForm").requestSubmit();
  await waitFor(() => el("transactionsList").textContent.includes("Repaid by Alex"));
  page("analytics");
  await (await import("../js/analytics.js")).mount();
  assert.match(el("analyticsExpenses").textContent, /12\.34/);
  assert.match(el("analyticsIncome").textContent, /3\.00/);
  assert.match(el("analyticsSavings").textContent, /9\.34/);
  const now = new Date();
  await db.budgets.add({
    id: "budget",
    category_id: "rent",
    amount_minor: 5000,
    month: now.getMonth() + 1,
    year: now.getFullYear(),
  });
  page("categories");
  await (await import("../js/categories.js")).mount();
  assert.match(el("totalBudgetSpent").textContent, /12\.34/);
});
