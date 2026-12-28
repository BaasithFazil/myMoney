import {
  calculateAccountBalance,
  checkAmount,
  checkDate,
  reservedMinor,
} from "./ledger.js";
import { today } from "./recurring.js";

export const eligible = (a) =>
  Boolean(a && !a.archived && a.type !== "credit_card");
const stores = [
  "accounts",
  "transactions",
  "transfers",
  "savings_goals",
  "savings_contributions",
];

export function progress(goal, saved, date = today()) {
  const remaining = Math.max(0, goal.target_minor - saved);
  const status = !remaining
    ? "Completed"
    : goal.deadline < date
      ? "Overdue"
      : "In progress";
  // Include the current month and the deadline month. Past due amounts are due now.
  const month = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7));
  const months = Math.max(1, month(goal.deadline) - month(date) + 1);
  return {
    saved,
    remaining,
    status,
    percent: Math.min(100, Math.floor((saved / goal.target_minor) * 1000) / 10),
    monthly: Math.ceil(remaining / months),
  };
}

export async function saveGoal(
  db,
  { id, name, account_id, target_minor, deadline, icon, color },
) {
  checkAmount(target_minor);
  checkDate(deadline);
  if (!name?.trim() || !icon?.trim() || !/^#[0-9a-f]{6}$/i.test(color))
    throw Error("Enter a name and select an icon and colour.");
  return db.transaction(
    "rw",
    db.accounts,
    db.savings_goals,
    db.savings_contributions,
    async () => {
      const old = id && (await db.savings_goals.get(id));
      if (id && (!old || old.archived))
        throw Error("This goal is no longer active.");
      if (!eligible(await db.accounts.get(account_id)))
        throw Error("Select an active cash, bank or savings account.");
      if (old) {
        const saved = reservedMinor(
          await db.savings_contributions.where("goal_id").equals(id).toArray(),
        );
        if (saved && old.account_id !== account_id)
          throw Error(
            "Withdraw the savings first. Use Transfer to move money, then change the linked account.",
          );
        if (target_minor < saved)
          throw Error("The target cannot be below the amount already saved.");
      }
      const now = new Date().toISOString();
      return db.savings_goals.put({
        ...old,
        id: id || crypto.randomUUID(),
        name: name.trim(),
        icon,
        color,
        target_minor,
        deadline,
        account_id,
        archived: false,
        created_at: old?.created_at || now,
        updated_at: now,
      });
    },
  );
}

export function archiveGoal(db, id, archived) {
  return db.transaction("rw", db.savings_goals, async () => {
    if (
      !(await db.savings_goals.update(id, {
        archived,
        updated_at: new Date().toISOString(),
      }))
    )
      throw Error("Goal not found.");
  });
}

export async function contribute(
  db,
  { goal_id, account_id, kind, amount_minor, note = "" },
) {
  checkAmount(amount_minor);
  if (!["add", "withdraw"].includes(kind))
    throw Error("Choose Add or Withdraw.");
  // Serialise the availability check and append, including across browser tabs.
  return db.transaction("rw", stores, async () => {
    const goal = await db.savings_goals.get(goal_id);
    if (!goal || goal.archived || goal.account_id !== account_id)
      throw Error("Goal changed. Reopen the goal and try again.");
    const entries = await db.savings_contributions
      .where("account_id")
      .equals(account_id)
      .toArray();
    const saved = reservedMinor(entries.filter((e) => e.goal_id === goal_id));
    if (kind === "withdraw") {
      if (amount_minor > saved)
        throw Error("You cannot withdraw more than this goal holds.");
    } else {
      const account = await db.accounts.get(account_id);
      if (!eligible(account))
        throw Error("Restore or change the linked account first.");
      if (amount_minor > goal.target_minor - saved)
        throw Error("Amount exceeds the remaining target.");
      const balance = calculateAccountBalance(
        account,
        await db.transactions.where("account_id").equals(account_id).toArray(),
        await db.transfers.toArray(),
      );
      if (amount_minor > balance - reservedMinor(entries))
        throw Error("Not enough unallocated funds in the linked account.");
    }
    return db.savings_contributions.add({
      id: crypto.randomUUID(),
      goal_id,
      account_id,
      kind,
      amount_minor,
      note: note.trim(),
      created_at: new Date().toISOString(),
    });
  });
}

export function savingsSnapshot(db) {
  return db.transaction("r", stores, async () => {
    const [accounts, transactions, transfers, goals, entries] =
      await Promise.all(stores.map((name) => db.table(name).toArray()));
    const funds = new Map(
      accounts.map((a) => {
        const reserved = reservedMinor(
          entries.filter((e) => e.account_id === a.id),
        );
        const available =
          calculateAccountBalance(a, transactions, transfers) - reserved;
        return [a.id, { ...a, available, reserved }];
      }),
    );
    const rows = goals
      .map((g) => {
        const history = entries
          .filter((e) => e.goal_id === g.id)
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        return {
          ...g,
          history,
          account: funds.get(g.account_id),
          ...progress(g, reservedMinor(history)),
        };
      })
      .sort((a, b) => a.deadline.localeCompare(b.deadline));
    const active = rows.filter((g) => !g.archived);
    const saved = active.reduce((n, g) => n + g.saved, 0);
    const target = active.reduce((n, g) => n + g.target_minor, 0);
    const overdue = active.filter((g) => g.status === "Overdue").length;
    const completed = active.filter((g) => !g.remaining).length;
    const shortfalls = [...funds.values()].filter(
      (a) => a.reserved > 0 && a.available < 0,
    );
    return { rows, active, saved, target, overdue, completed, shortfalls };
  });
}
