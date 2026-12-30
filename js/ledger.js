export function calculateAccountBalance(account, transactions, transfers) {
  let change = 0;
  for (const t of transactions) {
    if (t.account_id !== account.id) continue;
    if (t.type === "income" || t.type === "repayment") change += t.amount_minor;
    if (t.type === "expense" || t.type === "loan") change -= t.amount_minor;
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

export function deleteAccount(db, id) {
  const links = [
    [db.transactions, "account_id"],
    [db.transfers, "from_account_id"],
    [db.transfers, "to_account_id"],
    [db.recurring, "account_id"],
    [db.savings_contributions, "account_id"],
  ];
  return db.transaction("rw", db.accounts, db.savings_goals,
    [...new Set(links.map(([table]) => table))], async () => {
      const message = "This account has linked records. Archive it to keep its history.";
      for (const [table, field] of links) {
        if (await table.where(field).equals(id).first()) throw Error(message);
      }
      if (await db.savings_goals.filter(g => g.account_id === id).first())
        throw Error(message);
      await db.accounts.delete(id);
    });
}

export function updateAccountDetails(db, id, { name, type, color, opening_balance_minor }) {
  return db.transaction(
    "rw",
    db.accounts,
    db.transactions,
    db.transfers,
    db.savings_contributions,
    async () => {
      const account = await db.accounts.get(id);
      if (!account) throw Error("Account not found.");
      const opening = opening_balance_minor ?? account.opening_balance_minor ?? 0;
      if (!Number.isSafeInteger(opening) || opening < 0)
        throw Error("Enter a valid non-negative balance.");
      const reserved = reservedMinor(
        await db.savings_contributions.where("account_id").equals(id).toArray(),
      );
      if (type === "credit_card" && reserved > 0)
        throw Error(
          "Withdraw reserved savings before changing this account to a credit card.",
        );
      const changes = { name, type, color, opening_balance_minor: opening };
      if (reserved && opening < account.opening_balance_minor) {
        const balance = calculateAccountBalance(
          { ...account, ...changes },
          await db.transactions.where("account_id").equals(id).toArray(),
          await db.transfers.toArray(),
        );
        if (balance < reserved)
          throw Error("Withdraw reserved savings before lowering the opening balance.");
      }
      await db.accounts.update(id, { ...changes, updated_at: new Date().toISOString() });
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

export function saveLoan(db, loan) {
  checkAmount(loan.amount_minor);
  checkDate(loan.date);
  // A null source explicitly records money lent before tracking began.
  if (loan.account_id === null)
    return db.transactions.add({ ...loan, type: "loan" });
  return db.transaction(
    "rw",
    db.accounts,
    db.transactions,
    db.transfers,
    db.savings_contributions,
    async () => {
      const id = loan.account_id;
      const account = await db.accounts.get(id);
      if (!account || account.archived)
        throw Error("This account is no longer available.");
      if (account.type === "credit_card")
        throw Error("Choose a funded account instead of a credit card to lend money.");

      const [transactions, transfers, savings] = await Promise.all([
        db.transactions.where("account_id").equals(id).toArray(),
        db.transfers.toArray(),
        db.savings_contributions.where("account_id").equals(id).toArray(),
      ]);
      const available = calculateAccountBalance(account, transactions, transfers)
        - reservedMinor(savings);
      if (loan.amount_minor > available)
        throw Error("Insufficient available balance. Reduce the loan amount or choose another account.");
      return db.transactions.add({ ...loan, type: "loan" });
    },
  );
}

export function repaymentTotals(rows) {
  const totals = new Map();
  for (const row of rows) {
    if (row.loan_id)
      totals.set(row.loan_id, (totals.get(row.loan_id) || 0) + row.amount_minor);
  }
  return totals;
}

export function recordRepayment(db, id, amount, date, destination) {
  checkAmount(amount);
  checkDate(date);
  return db.transaction("rw", db.transactions, db.accounts, async () => {
    const loan = await db.transactions.get(id);
    if (loan?.type !== "loan" || loan.loan_id)
      throw Error("Choose an existing loan.");
    if (date < loan.date) throw Error("Repayment cannot predate the loan.");
    const accountId = loan.account_id ?? destination;
    if (loan.account_id === null) {
      const account = accountId && await db.accounts.get(accountId);
      if (!account || account.archived) throw Error("Choose an active receiving account.");
    }
    const rows = await db.transactions.filter(row => row.loan_id === id).toArray();
    const repaid = rows.reduce((sum, row) => sum + row.amount_minor, 0);
    if (amount > loan.amount_minor - repaid)
      throw Error("Repayment exceeds the remaining loan amount.");
    const now = new Date().toISOString();
    return db.transactions.add({
      id: crypto.randomUUID(),
      type: "repayment",
      borrower: loan.borrower,
      loan_id: id,
      account_id: accountId,
      amount_minor: amount,
      date,
      note: "Loan on " + loan.date,
      created_at: now,
      updated_at: now,
    });
  });
}

export function deleteTransaction(db, id) {
  return db.transaction("rw", db.transactions, async () => {
    if (await db.transactions.filter(row => row.loan_id === id).first())
      throw Error("Delete the linked repayments before deleting this loan.");
    await db.transactions.delete(id);
  });
}
