import { checkAmount, checkDate } from "./ledger.js";

export function today() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
}

// Clamp the original day in each target month, never the previous clamped day.
export function nextDate(date, frequency, start) {
  const d = new Date(date);
  if (frequency === "daily" || frequency === "weekly")
    d.setUTCDate(d.getUTCDate() + (frequency === "daily" ? 1 : 7));
  else {
    d.setUTCMonth(d.getUTCMonth() + (frequency === "monthly" ? 2 : 13), 0);
    d.setUTCDate(Math.min(d.getUTCDate(), Number(start.slice(-2))));
  }
  return d.getUTCFullYear() > 9999 ? null : d.toISOString().slice(0, 10);
}
async function available(db, s) {
  const account = await db.accounts.get(s.account_id);
  const category = await db.categories.get(s.category_id);
  return (
    account &&
    !account.archived &&
    category &&
    !category.archived &&
    category.type === s.type
  );
}
export function saveSchedule(db, input) {
  return db.transaction(
    "rw",
    db.accounts,
    db.categories,
    db.recurring,
    async () => {
      const {
        id,
        name,
        type,
        frequency,
        start_date,
        end_date,
        account_id,
        category_id,
        amount_minor,
      } = input;
      checkAmount(amount_minor);
      checkDate(start_date);
      if (end_date) checkDate(end_date);
      if (end_date && end_date < start_date)
        throw Error("End date must be on or after start.");
      if (
        !name.trim() ||
        !["income", "expense"].includes(type) ||
        !["daily", "weekly", "monthly", "yearly"].includes(frequency)
      )
        throw Error("Check the name, type and frequency.");
      if (!(await available(db, input)))
        throw Error("Choose an active account and matching category.");
      const old = id && (await db.recurring.get(id));
      if (id && (!old || old.archived))
        throw Error("Schedule no longer available.");
      const now = new Date().toISOString();
      let next_date = start_date;
      while (next_date && next_date <= old?.last_date)
        next_date = nextDate(next_date, frequency, start_date);
      return db.recurring.put({
        id: id || crypto.randomUUID(),
        name: name.trim(),
        type,
        frequency,
        start_date,
        end_date: end_date || null,
        account_id,
        category_id,
        amount_minor,
        next_date,
        last_date: old?.last_date || null,
        paused: old?.paused || false,
        archived: false,
        created_at: old?.created_at || now,
        updated_at: now,
      });
    },
  );
}
export function setStatus(db, id, status) {
  return db.recurring
    .where("id")
    .equals(id)
    .and((s) => !s.archived)
    .modify({
      paused: status === "pause",
      archived: status === "archive",
      updated_at: new Date().toISOString(),
    });
}
export function finished(s) {
  return !s.next_date || Boolean(s.end_date && s.next_date > s.end_date);
}
export async function processDue(db, through = today(), approve = () => false) {
  const schedules = await db.recurring
    .where("next_date")
    .belowOrEqual(through)
    .toArray();
  const result = { posted: 0, pending: 0, blocked: 0 };
  for (const s of schedules) {
    if (s.archived || s.paused || finished(s)) continue;
    if (!(await available(db, s))) {
      result.blocked++;
      continue;
    }
    const dates = [];
    let cursor = s.next_date;
    while (
      cursor &&
      cursor <= through &&
      (!s.end_date || cursor <= s.end_date) &&
      dates.length < 366
    ) {
      dates.push(cursor);
      cursor = nextDate(cursor, s.frequency, s.start_date);
    }
    // Ask outside IndexedDB, then compare the snapshot under a write lock.
    if (s.next_date < through && !approve(s, dates)) {
      result.pending++;
      continue;
    }
    await db.transaction(
      "rw",
      db.accounts,
      db.categories,
      db.transactions,
      db.recurring,
      async () => {
        const current = await db.recurring.get(s.id);
        if (
          !current ||
          current.updated_at !== s.updated_at ||
          current.next_date !== s.next_date ||
          current.paused ||
          current.archived
        )
          return;
        if (!(await available(db, current))) {
          result.blocked++;
          return;
        }
        const now = new Date().toISOString();
        const { type, amount_minor, account_id, category_id } = current;
        for (const date of dates) {
          const id = "scheduled:" + s.id + ":" + date;
          if (await db.transactions.get(id)) continue;
          await db.transactions.add({
            id,
            recurring_id: s.id,
            type,
            amount_minor,
            account_id,
            category_id,
            date,
            note: current.name,
            created_at: now,
            updated_at: now,
          });
          result.posted++;
        }
        await db.recurring.update(s.id, {
          last_date: dates.at(-1),
          next_date: cursor,
          updated_at: now,
        });
        if (
          cursor &&
          cursor <= through &&
          (!s.end_date || cursor <= s.end_date)
        )
          result.pending++;
      },
    );
  }
  return result;
}
