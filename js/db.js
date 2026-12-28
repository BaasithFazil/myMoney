import Dexie from "https://cdn.jsdelivr.net/npm/dexie@4.2.1/dist/dexie.mjs";

export const db = new Dexie("MyMoneyDB");

db.version(1).stores({
  accounts: "id, name, type, archived",
  categories: "id, name, type, archived",
  transactions: "id, account_id, category_id, type, date, recurring_id",
  transfers: "id, from_account_id, to_account_id, date",
  budgets: "id, category_id, month, year",
  recurring: "id, account_id, category_id, next_date",
  savings_goals: "id, name, deadline",
  settings: "key",
});

export async function initializeDatabase() {
  await db.open();

  // Insert default categories only on first setup.
  if ((await db.categories.count()) === 0) {
    await db.categories.bulkAdd([
      {
        id: crypto.randomUUID(),
        name: "Food",
        type: "expense",
        icon: "utensils",
        archived: false,
      },
      {
        id: crypto.randomUUID(),
        name: "Transport",
        type: "expense",
        icon: "car",
        archived: false,
      },
      {
        id: crypto.randomUUID(),
        name: "Shopping",
        type: "expense",
        icon: "shopping-bag",
        archived: false,
      },
      {
        id: crypto.randomUUID(),
        name: "Bills",
        type: "expense",
        icon: "receipt",
        archived: false,
      },
      {
        id: crypto.randomUUID(),
        name: "Salary",
        type: "income",
        icon: "wallet",
        archived: false,
      },
      {
        id: crypto.randomUUID(),
        name: "Other Income",
        type: "income",
        icon: "plus-circle",
        archived: false,
      },
    ]);
  }

  await db.settings.put({
    key: "app",
    value: {
      currency: "LKR",
      currencySymbol: "Rs.",
      schemaVersion: 1,
      setupCompleted: true,
    },
  });

  return db;
}
