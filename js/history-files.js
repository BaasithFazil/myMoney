import { checkAmount, checkDate } from "./ledger.js";
import { validate, checkReservations, timestamp } from "./backup.js";

export const columns = [
  "date",
  "type",
  "account",
  "category",
  "amount",
  "note",
  "to_account",
  "id",
  "account_id",
  "category_id",
  "to_account_id",
  "recurring_id",
  "created_at",
  "updated_at",
  "amount_minor",
  "loan_id",
  "borrower",
];
export function historySheet(data) {
  const names = (rows) => new Map(rows.map((r) => [r.id, r.name]));
  const accounts = names(data.accounts),
    categories = names(data.categories);
  const rows = [
    ...data.transactions,
    ...data.transfers.map((t) => ({
      ...t,
      type: "transfer",
      account_id: t.from_account_id,
    })),
  ];
  return [
    columns,
    ...rows
      .sort((a, b) => b.date.localeCompare(a.date))
      .map((r) => {
        const s = String(r.amount_minor).padStart(3, "0");
        const decimal = s.slice(0, -2) + "." + s.slice(-2);
        const values = {
          ...r,
          type: r.type === "loan" && r.account_id === null ? "prior_loan" : r.type,
          account: accounts.get(r.account_id),
          category: categories.get(r.category_id),
          to_account: accounts.get(r.to_account_id),
          amount: s.length <= 15 ? Number(decimal) : decimal,
          amount_minor: s.length <= 15 ? r.amount_minor : s,
        };
        return columns.map((k) => values[k] ?? "");
      }),
  ];
}
export function references(data) {
  const list = (rows, kind) =>
    rows.filter((r) => !r.archived).map((r) => [kind, r.name, r.type, r.id]);
  return [
    ["reference", "name", "type", "id"],
    ...list(data.accounts, "account"),
    ...list(data.categories, "category"),
  ];
}
function reference(rows, id, name, label, type) {
  const candidates = rows.filter((r) =>
    id
      ? r.id === id
      : r.name.trim().toLowerCase() === name.trim().toLowerCase() &&
        (!type || r.type === type) &&
        !r.archived,
  );
  if (candidates.length !== 1)
    throw Error(
      "Unknown or ambiguous " +
        label +
        ". Check the References sheet or use its ID.",
    );
  const record = candidates[0];
  if (name && name.trim().toLowerCase() !== record.name.trim().toLowerCase())
    throw Error(label + " name and ID disagree.");
  if (type && record.type !== type) throw Error("Category type mismatch.");
  return record;
}
function amount(row) {
  const value = row.amount.trim();
  const minor = row.amount_minor.trim();
  if (minor && !/^\d+$/.test(minor)) throw Error("Invalid amount_minor.");
  if (value && !/^\d+(\.\d{1,2})?$/.test(value))
    throw Error("Use an LKR amount with up to two decimals.");
  const [whole, fraction = ""] = value.split(".");
  const n = value ? Number(whole + fraction.padEnd(2, "0")) : Number(minor);
  checkAmount(n);
  if (minor && n !== Number(minor))
    throw Error("Amount and amount_minor disagree.");
  return n;
}
const fingerprint = (r) =>
  JSON.stringify([
    r.date,
    r.type || "transfer",
    r.account_id || r.from_account_id,
    r.category_id || r.to_account_id,
    r.amount_minor,
    r.note || "",
    r.recurring_id || "",
    r.loan_id || "",
    r.borrower || "",
  ]);
export function importPlan(before, matrix) {
  if (matrix.length < 2)
    throw Error("Add at least one transaction below the header.");
  const headers = matrix[0].map((v) => v.trim().toLowerCase());
  if (
    headers.some((h) => !columns.includes(h)) ||
    new Set(headers).size !== headers.length ||
    !["date", "type"].every((h) => headers.includes(h)) ||
    !["account", "account_id"].some((h) => headers.includes(h)) ||
    !["amount", "amount_minor"].some((h) => headers.includes(h))
  )
    throw Error("Invalid or duplicate columns. Use the downloadable template.");
  const changes = { transactions: [], transfers: [] },
    rows = [];
  const existing = [...before.transactions, ...before.transfers];
  const byId = new Map(existing.map((r) => [r.id, r]));
  const seen = new Set(existing.map(fingerprint));
  const now = new Date().toISOString();
  for (const [i, values] of matrix.entries()) {
    if (!i || !values.some((s) => s.trim())) continue;
    try {
      if (values.length > headers.length) throw Error("Extra columns.");
      const r = Object.fromEntries(
        columns.map((k) => [k, values[headers.indexOf(k)] ?? ""]),
      );
      const kind = r.type.trim().toLowerCase();
      const priorLoan = kind === "prior_loan";
      const type = priorLoan ? "loan" : kind;
      if (priorLoan && (r.account_id || r.account))
        throw Error("A prior loan cannot deduct from an account.");
      if (!["income", "expense", "transfer", "loan", "repayment"].includes(type))
        throw Error("Use income, expense, transfer, loan or repayment.");
      const transfer = type === "transfer";
      const table = transfer ? "transfers" : "transactions";
      const date = r.date.trim();
      checkDate(date);
      const account = priorLoan ? null : reference(
        before.accounts,
        r.account_id,
        r.account,
        "account",
      );
      const record = {
        id: r.id || crypto.randomUUID(),
        date,
        amount_minor: amount(r),
        note: r.note,
        created_at: r.created_at || now,
        updated_at: r.updated_at || r.created_at || now,
      };
      if (!timestamp(record.created_at) || !timestamp(record.updated_at))
        throw Error("Invalid UTC timestamp.");
      let other;
      if (transfer) {
        if (r.category || r.category_id || r.recurring_id)
          throw Error("Transfers cannot have categories or schedules.");
        other = reference(
          before.accounts,
          r.to_account_id,
          r.to_account,
          "destination",
        );
        if (account.id === other.id)
          throw Error("Choose two different accounts.");
        Object.assign(record, {
          from_account_id: account.id,
          to_account_id: other.id,
        });
      } else if (type === "loan" || type === "repayment") {
        if (r.category || r.category_id || r.to_account || r.to_account_id || r.recurring_id)
          throw Error("Unexpected fields for a loan or repayment.");
        Object.assign(record, { type, account_id: account?.id ?? null, borrower: r.borrower });
        if (r.loan_id) record.loan_id = r.loan_id;
      } else {
        if (r.to_account || r.to_account_id)
          throw Error("Only transfers can have a destination.");
        other = reference(
          before.categories,
          r.category_id,
          r.category,
          "category",
          type,
        );
        Object.assign(record, {
          type,
          account_id: account.id,
          category_id: other.id,
          recurring_id: r.recurring_id || null,
        });
      }
      const prior = byId.get(record.id);
      const fp = fingerprint(record);
      if (prior && fingerprint(prior) !== fp)
        throw Error("ID conflicts with another entry.");
      // Explicit distinct IDs preserve legitimate repeated purchases. Without IDs compare business fields.
      const duplicate = prior || (!r.id && seen.has(fp));
      if (!duplicate) {
        if (account?.archived || other?.archived)
          throw Error("Archived reference. Restore it first.");
        if (
          record.recurring_id &&
          !before.recurring.some((s) => s.id === record.recurring_id)
        )
          throw Error("Missing schedule. Restore the JSON backup first.");
        changes[table].push(record);
        byId.set(record.id, record);
        seen.add(fp);
      }
      rows.push({ table, record, action: duplicate ? "Duplicate" : "Add" });
    } catch (e) {
      throw Error("Row " + (i + 1) + ": " + e.message);
    }
  }
  if (!rows.length) throw Error("No records found.");
  const after = {
    ...before,
    transactions: before.transactions.concat(changes.transactions),
    transfers: before.transfers.concat(changes.transfers),
  };
  validate(after);
  checkReservations(before, after);
  return { before, changes, mode: "import", rows };
}
