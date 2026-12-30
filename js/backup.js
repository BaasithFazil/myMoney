import Dexie from "./vendor/dexie.mjs";
import {
  repaymentTotals,
  checkAmount,
  checkDate,
  calculateAccountBalance,
  reservedMinor,
} from "./ledger.js";

// Device-local recovery data is deliberately outside the portable application database.
export const recovery = new Dexie("MyMoneyRecovery");
recovery.version(1).stores({ copies: "key" });
export const relations = {
  accounts: {},
  categories: {},
  settings: {},
  recurring: { account_id: "accounts", category_id: "categories" },
  transactions: {
    account_id: "accounts",
    category_id: "categories",
    recurring_id: "recurring",
  },
  transfers: { from_account_id: "accounts", to_account_id: "accounts" },
  budgets: { category_id: "categories" },
  savings_goals: { account_id: "accounts" },
  savings_contributions: { goal_id: "savings_goals", account_id: "accounts" },
};
export const names = Object.keys(relations);
const key = (t) => (t === "settings" ? "key" : "id");
const schema = Object.fromEntries(
  names.map((t) => [t, { primary_key: key(t), foreign_keys: relations[t] }]),
);
const object = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const string = (x) => typeof x === "string" && !!x.trim();
const validId = (x) => string(x) && /^[a-zA-Z0-9_:.~-]{1,191}$/.test(x);
function requireValue(condition, message) {
  if (!condition) throw Error(message);
}
export function timestamp(s) {
  return (
    typeof s === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s.slice(0, 10)
  );
}
const canonical = (x) =>
  JSON.stringify(x, (_, v) =>
    object(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
const read = async (db) =>
  Object.fromEntries(
    await Promise.all(names.map(async (t) => [t, await db.table(t).toArray()])),
  );
export function snapshot(db) {
  requireValue(
    db.tables.length === names.length && db.verno === 2,
    "Unknown database version. Update MyMoney.",
  );
  return db.transaction("r", names, () => read(db));
}
export function makeBackup(tables) {
  return {
    application: "MyMoney",
    format_version: 1,
    schema_version: 2,
    exported_at: new Date().toISOString(),
    currency: "LKR",
    minor_unit_scale: 2,
    schema,
    tables,
  };
}
export function parseBackup(text) {
  const backup = JSON.parse(text, (k, v) => {
    if (["__proto__", "prototype", "constructor"].includes(k))
      throw Error("Invalid backup field.");
    return v;
  });
  requireValue(
    backup?.application === "MyMoney" &&
      backup.format_version === 1 &&
      backup.schema_version === 2 &&
      backup.currency === "LKR" &&
      backup.minor_unit_scale === 2 &&
      timestamp(backup.exported_at) &&
      canonical(backup.schema) === canonical(schema),
    "Unsupported MyMoney backup format or schema.",
  );
  validate(backup.tables);
  return backup;
}
export function validate(tables) {
  requireValue(
    object(tables) &&
      Object.keys(tables).length === names.length &&
      names.every((t) => Array.isArray(tables[t])),
    "Expected all nine MyMoney tables.",
  );
  const by = {};
  for (const t of names) {
    by[t] = new Map();
    for (const r of tables[t]) {
      const id = r?.[key(t)];
      requireValue(
        object(r) && validId(id) && !by[t].has(id),
        t + ": invalid or duplicate key " + id,
      );
      by[t].set(id, r);
    }
  }
  const app = by.settings.get("app")?.value;
  requireValue(
    app?.schemaVersion === 2 && app.currency === "LKR",
    "Missing or incompatible application settings.",
  );
  const paid = repaymentTotals(tables.transactions);
  const budgets = new Set();
  const allocated = new Map();
  for (const t of names)
    for (const [id, r] of by[t]) {
      try {
        if (t === "settings") {
          requireValue(Object.hasOwn(r, "value"), "Missing setting value");
          continue;
        }
        for (const field of [
          "date",
          "deadline",
          "start_date",
          "next_date",
          "end_date",
          "last_date",
        ]) {
          if (field in r && r[field] !== null)
            requireValue(typeof r[field] === "string", "Invalid " + field);
        }
        requireValue(!("route" in r), "Unexpected display-only route");
        const lending = t === "transactions" && ["loan", "repayment"].includes(r.type);
        if (lending) {
          requireValue(typeof r.borrower === "string" && r.borrower.trim() &&
            r.category_id == null && r.recurring_id == null, "Invalid loan details");
        }
        requireValue((t === "transactions" && r.type === "repayment") === (r.loan_id != null),
          "Invalid repayment link");
        if (r.loan_id != null) {
          const loan = by.transactions.get(r.loan_id);
          requireValue(loan?.type === "loan" && r.borrower === loan.borrower &&
            (loan.account_id === null || r.account_id === loan.account_id) && r.date >= loan.date &&
            paid.get(loan.id) <= loan.amount_minor, "Invalid or excessive repayment");
        }
        for (const [field, parent] of Object.entries(relations[t])) {
          if (lending && field === "category_id") continue;
          if (lending && r.type === "loan" && field === "account_id" && r.account_id === null) continue;
          if (field === "recurring_id" && r[field] == null) continue;
          requireValue(by[parent].has(r[field]), "Unknown " + field);
        }
        for (const field of ["created_at", "updated_at"])
          if (field in r) requireValue(timestamp(r[field]), "Invalid " + field);
        if ("note" in r)
          requireValue(typeof r.note === "string", "Invalid note");
        if ("color" in r)
          requireValue(
            /^#[\da-f]{6}$/i.test(r.color) && typeof r.color === "string",
            "Invalid colour",
          );
        if ("icon" in r)
          requireValue(typeof r.icon === "string", "Invalid icon");
        if (
          ["accounts", "categories", "recurring", "savings_goals"].includes(t)
        ) {
          requireValue(
            string(r.name) && typeof r.archived === "boolean",
            "Invalid name or archived status",
          );
        }
        if (
          [
            "transactions",
            "transfers",
            "recurring",
            "budgets",
            "savings_contributions",
          ].includes(t)
        )
          checkAmount(r.amount_minor);
        if (["transactions", "transfers"].includes(t)) checkDate(r.date);
        if (!lending && ["transactions", "recurring", "categories"].includes(t)) {
          requireValue(["income", "expense"].includes(r.type), "Invalid type");
          if (t !== "categories")
            requireValue(
              by.categories.get(r.category_id).type === r.type,
              "Category type mismatch",
            );
        }
        switch (t) {
          case "accounts":
            requireValue(
              ["cash", "bank", "savings", "credit_card", "other"].includes(
                r.type,
              ) &&
                Number.isSafeInteger(r.opening_balance_minor) &&
                r.opening_balance_minor >= 0,
              "Invalid account type or opening balance",
            );
            break;
          case "transactions":
            if (r.recurring_id != null)
              requireValue(
                id === "scheduled:" + r.recurring_id + ":" + r.date,
                "Invalid recurring occurrence",
              );
            else
              requireValue(
                !id.startsWith("scheduled:"),
                "Reserved transaction ID",
              );
            break;
          case "transfers":
            requireValue(
              r.from_account_id !== r.to_account_id,
              "Choose different accounts",
            );
            break;
          case "budgets": {
            const period = [r.category_id, r.year, r.month].join("/");
            requireValue(
              by.categories.get(r.category_id).type === "expense" &&
                Number.isInteger(r.month) &&
                r.month >= 1 &&
                r.month <= 12 &&
                Number.isInteger(r.year) &&
                r.year >= 1 &&
                r.year <= 9999 &&
                !budgets.has(period),
              "Invalid or duplicate monthly budget",
            );
            budgets.add(period);
            break;
          }
          case "recurring":
            checkDate(r.start_date);
            for (const field of ["next_date", "last_date", "end_date"])
              if (r[field] !== null) checkDate(r[field]);
            requireValue(
              ["daily", "weekly", "monthly", "yearly"].includes(r.frequency) &&
                typeof r.paused === "boolean" &&
                (!r.end_date || r.start_date <= r.end_date) &&
                (!r.next_date ||
                  (r.next_date >= r.start_date &&
                    (!r.last_date || r.next_date > r.last_date))),
              "Invalid schedule",
            );
            break;
          case "savings_goals":
            checkDate(r.deadline);
            checkAmount(r.target_minor);
            requireValue(
              string(r.color) && string(r.icon),
              "Missing goal appearance",
            );
            break;
          case "savings_contributions": {
            requireValue(
              ["add", "withdraw"].includes(r.kind) && timestamp(r.created_at),
              "Invalid contribution",
            );
            const k = r.goal_id + "/" + r.account_id;
            allocated.set(k, (allocated.get(k) || 0) + reservedMinor([r]));
            break;
          }
        }
      } catch (e) {
        throw Error(t + " " + id + ": " + e.message);
      }
    }
  for (const [k, n] of allocated) {
    const [id, account] = k.split("/");
    const goal = by.savings_goals.get(id);
    requireValue(
      Number.isSafeInteger(n) &&
        n >= 0 &&
        n <= goal.target_minor &&
        (!n || account === goal.account_id),
      "Invalid savings allocation for " + goal.name,
    );
  }
}

// Protect existing reservations when importing transfers. Full replacements preserve
// historical account shortfalls, which are reported by the Goals page.
export function checkReservations(before, after) {
  for (const a of after.accounts) {
    const reserved = (data) =>
      reservedMinor(
        data.savings_contributions.filter((c) => c.account_id === a.id),
      );
    const balance = (account, data) =>
      calculateAccountBalance(account, data.transactions, data.transfers);
    const total = reserved(after);
    if (!total) continue;
    const old = before.accounts.find((x) => x.id === a.id);
    const prior = old ? balance(old, before) - reserved(before) : 0;
    if (
      total > reserved(before) ||
      after.transfers.length > before.transfers.length
    )
      requireValue(
        balance(a, after) - total >= Math.min(0, prior),
        "Insufficient unallocated funds in " + a.name,
      );
  }
}

export function restorePlan(before, backup, mode) {
  requireValue(["merge", "replace"].includes(mode), "Choose merge or replace.");
  const incoming = parseBackup(JSON.stringify(backup)).tables;
  // First setup generates device-specific UUIDs for the same default categories.
  // Reuse one unambiguous active local category and retarget its incoming children.
  const aliases = new Map();
  if (mode === "merge") {
    const localIds = new Set(before.categories.map((c) => c.id));
    for (const c of incoming.categories) {
      if (c.archived || localIds.has(c.id)) continue;
      const matches = before.categories.filter(
        (local) =>
          !local.archived &&
          local.type === c.type &&
          local.name.trim().toLowerCase() === c.name.trim().toLowerCase(),
      );
      if (matches.length === 1) aliases.set(c.id, matches[0].id);
    }
    for (const table of ["transactions", "budgets", "recurring"]) {
      for (const r of incoming[table]) {
        if (aliases.has(r.category_id))
          r.category_id = aliases.get(r.category_id);
      }
    }
  }
  const changes = {},
    after = {},
    rows = [];
  for (const t of names) {
    const existing = new Map(before[t].map((r) => [r[key(t)], r]));
    changes[t] = [];
    for (const r of incoming[t]) {
      const prior = existing.get(r[key(t)]);
      let action = "Add";
      if (mode === "replace") action = "Restore";
      else if (prior)
        action = canonical(prior) === canonical(r) ? "Duplicate" : "Keep local";
      else if (t === "categories" && aliases.has(r.id)) action = "Keep local";
      else if (
        t === "budgets" &&
        before.budgets.some(
          (b) =>
            b.category_id === r.category_id &&
            b.month === r.month &&
            b.year === r.year,
        )
      )
        action = "Keep local";
      if (action === "Restore" || action === "Add") changes[t].push(r);
      rows.push({ table: t, record: r, action });
    }
    after[t] = mode === "replace" ? changes[t] : before[t].concat(changes[t]);
  }
  validate(after);
  if (mode === "merge") checkReservations(before, after);
  return { before, mode, changes, rows };
}

export async function commit(db, plan) {
  const { mode, before, changes } = plan;
  requireValue(
    ["merge", "replace", "import"].includes(mode),
    "Invalid operation.",
  );
  const replace = mode === "replace";
  const after = Object.fromEntries(
    names.map((t) => [
      t,
      replace ? changes[t] : before[t].concat(changes[t] || []),
    ]),
  );
  validate(after);
  if (!replace) checkReservations(before, after);
  let safety, previous;
  if (replace) {
    validate(before);
    safety = makeBackup(before);
    // Verify the recovery copy before issuing any clear operation.
    requireValue(
      JSON.stringify(await snapshot(db)) === JSON.stringify(before),
      "Data changed since preview. Preview again.",
    );
    const copyId = "safety";
    previous = await recovery.copies.get(copyId);
    await recovery.copies.put({ key: copyId, backup: safety });
    const stored = await recovery.copies.get(copyId);
    requireValue(
      JSON.stringify(stored?.backup) === JSON.stringify(safety),
      "Cannot verify safety backup.",
    );
  }
  try {
    await db.transaction("rw", names, async () => {
      requireValue(
        JSON.stringify(await read(db)) === JSON.stringify(before),
        "Data changed since preview. Preview again.",
      );
      for (const t of names) {
        if (replace) await db.table(t).clear();
        if (changes[t]?.length) await db.table(t).bulkAdd(changes[t]);
      }
    });
  } catch (error) {
    // A failed undo must not destroy the safety copy the user was restoring.
    if (previous) {
      await recovery.transaction("rw", recovery.copies, async () => {
        const latest = await recovery.copies.get("safety");
        if (latest?.backup.exported_at === safety.exported_at)
          await recovery.copies.put(previous);
      });
    }
    throw error;
  }
  return safety;
}
