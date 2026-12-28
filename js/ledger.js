export function calculateAccountBalance(account, transactions, transfers) {
  let change = 0;
  for (const t of transactions) {
    if (t.account_id !== account.id) continue;
    if (t.type === "income") change += t.amount_minor;
    if (t.type === "expense") change -= t.amount_minor;
  }
  for (const t of transfers) {
    if (t.from_account_id === account.id) change -= t.amount_minor;
    if (t.to_account_id === account.id) change += t.amount_minor;
  }
  return (
    (account.opening_balance_minor || 0) +
    (account.type === "credit_card" ? -change : change)
  );
}

export function getAccountNetBalance(accounts, transactions, transfers) {
  return accounts
    .filter((a) => !a.archived)
    .reduce(
      (sum, a) =>
        sum +
        (a.type === "credit_card" ? -1 : 1) *
          calculateAccountBalance(a, transactions, transfers),
      0,
    );
}

export function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0)
    throw Error(
      "Enter a positive amount in LKR with at most two decimal places.",
    );
}
export function checkDate(date) {
  if (
    !/^\d{4}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error("Choose a valid date.");
}
// A reservation is only a claim on funds. It never changes the ledger balance.
export function reservedMinor(entries) {
  return entries.reduce(
    (sum, e) =>
      sum + (e.kind === "withdraw" ? -e.amount_minor : e.amount_minor),
    0,
  );
}

export function updateAccountDetails(db, id, { name, type, color }) {
  return db.transaction(
    "rw",
    db.accounts,
    db.savings_contributions,
    async () => {
      if (
        type === "credit_card" &&
        reservedMinor(
          await db.savings_contributions
            .where("account_id")
            .equals(id)
            .toArray(),
        ) > 0
      )
        throw Error(
          "Withdraw reserved savings before changing this account to a credit card.",
        );
      if (
        !(await db.accounts.update(id, {
          name,
          type,
          color,
          updated_at: new Date().toISOString(),
        }))
      )
        throw Error("Account not found.");
    },
  );
}

async function checkTransferReservations(db, old, replacement) {
  // Only accounts losing funds can become underfunded on edit or reversal.
  const ids = new Set([old?.to_account_id, replacement?.from_account_id]);
  for (const id of ids) {
    if (!id) continue;
    const reserved = reservedMinor(
      await db.savings_contributions.where("account_id").equals(id).toArray(),
    );
    if (!reserved) continue;
    const account = await db.accounts.get(id);
    const transactions = await db.transactions
      .where("account_id")
      .equals(id)
      .toArray();
    const transfers = await db.transfers.toArray();
    const revised = transfers.filter((t) => t.id !== old?.id);
    if (replacement) revised.push(replacement);
    const after = calculateAccountBalance(account, transactions, revised);
    if (
      after < reserved &&
      after < calculateAccountBalance(account, transactions, transfers)
    )
      throw Error(
        "Withdraw the reserved amount from savings goals before moving these funds.",
      );
  }
}
export function deleteTransfer(db, id) {
  return db.transaction(
    "rw",
    db.accounts,
    db.transactions,
    db.transfers,
    db.savings_contributions,
    async () => {
      await checkTransferReservations(db, await db.transfers.get(id), null);
      await db.transfers.delete(id);
    },
  );
}

export async function saveTransfer(
  db,
  { id, from_account_id, to_account_id, amount_minor, date, note },
) {
  checkAmount(amount_minor);
  checkDate(date);
  if (from_account_id === to_account_id)
    throw Error("Choose two different accounts.");
  return db.transaction(
    "rw",
    db.accounts,
    db.transactions,
    db.transfers,
    db.savings_contributions,
    async () => {
      const accounts = await db.accounts.bulkGet([
        from_account_id,
        to_account_id,
      ]);
      if (accounts.some((a) => !a || a.archived))
        throw Error("Choose two active accounts.");
      const old = id && (await db.transfers.get(id));
      if (id && !old) throw Error("Transfer no longer exists.");
      await checkTransferReservations(db, old, {
        from_account_id,
        to_account_id,
        amount_minor,
      });
      const now = new Date().toISOString();
      return db.transfers.put({
        id: id || crypto.randomUUID(),
        from_account_id,
        to_account_id,
        amount_minor,
        date,
        note,
        created_at: old?.created_at || now,
        updated_at: now,
      });
    },
  );
}

export function historyRows(transactions, transfers, accounts) {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return transactions.concat(
    transfers.map((t) => ({
      ...t,
      type: "transfer",
      route: names.get(t.from_account_id) + " → " + names.get(t.to_account_id),
    })),
  );
}
