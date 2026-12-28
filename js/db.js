import Dexie from "./vendor/dexie.mjs";

import { processDue } from "./recurring.js";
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

db.version(2)
  .stores({
    savings_contributions: "id, goal_id, account_id, created_at",
  })
  .upgrade(async (tx) => {
    await tx.table("settings").update("app", { "value.schemaVersion": 2 });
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

  if (!(await db.settings.get("app")))
    await db.settings.put({
      key: "app",
      value: {
        currency: "LKR",
        currencySymbol: "Rs.",
        schemaVersion: 2,
        setupCompleted: true,
      },
    });

  if (typeof document !== "undefined") {
    if ("serviceWorker" in navigator)
      navigator.serviceWorker.register("./sw.js").catch(console.error);
    window.addEventListener("pageshow", (e) => {
      if (e.persisted) location.reload();
    });
    try {
      const { posted, pending, blocked } = await processDue(db);
      if (posted || pending || blocked) {
        const message = document.createElement("a");
        message.className = "schedule-notice";
        message.href = "transactions.html#schedules";
        message.textContent = [
          posted && posted + " scheduled entries recorded locally",
          pending && pending + " overdue schedules to review",
          blocked && blocked + " schedules need attention",
        ]
          .filter(Boolean)
          .join(" · ");
        document.querySelector("main header").after(message);
      }
    } catch (error) {
      console.error(error);
      alert("Could not process schedules. Retry from History.");
    }
  }
  return db;
}
