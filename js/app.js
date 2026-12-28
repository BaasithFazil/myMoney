import { initializeDatabase } from "./db.js";

const db = await initializeDatabase();

const $ = (id) => document.getElementById(id);

function formatMoney(minorUnits) {
  return new Intl.NumberFormat("en-LK", {
    style: "currency",
    currency: "LKR",
    minimumFractionDigits: 2,
  }).format(minorUnits / 100);
}

function getCurrentMonth() {
  const now = new Date();

  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function calculateAccountBalance(account, transactions) {
  const accountTransactions = transactions.filter(
    (transaction) => transaction.account_id === account.id,
  );

  const income = accountTransactions
    .filter((transaction) => transaction.type === "income")
    .reduce((total, transaction) => total + transaction.amount_minor, 0);

  const expenses = accountTransactions
    .filter((transaction) => transaction.type === "expense")
    .reduce((total, transaction) => total + transaction.amount_minor, 0);

  if (account.type === "credit_card") {
    return (account.opening_balance_minor || 0) + expenses - income;
  }

  return (account.opening_balance_minor || 0) + income - expenses;
}

async function renderDashboard() {
  const [accounts, transactions, categories] = await Promise.all([
    db.accounts.toArray(),
    db.transactions.toArray(),
    db.categories.toArray(),
  ]);

  const activeAccounts = accounts.filter((account) => !account.archived);

  const accountBalances = activeAccounts.map((account) => ({
    ...account,
    current_balance_minor: calculateAccountBalance(account, transactions),
  }));

  // Total assets minus credit card debt.
  const totalBalance = accountBalances.reduce((total, account) => {
    if (account.type === "credit_card") {
      return total - account.current_balance_minor;
    }

    return total + account.current_balance_minor;
  }, 0);

  const currentMonth = getCurrentMonth();

  const monthlyTransactions = transactions.filter((transaction) =>
    transaction.date.startsWith(currentMonth),
  );

  const monthlyIncome = monthlyTransactions
    .filter((transaction) => transaction.type === "income")
    .reduce((total, transaction) => total + transaction.amount_minor, 0);

  const monthlyExpenses = monthlyTransactions
    .filter((transaction) => transaction.type === "expense")
    .reduce((total, transaction) => total + transaction.amount_minor, 0);

  if ($("totalBalance")) {
    $("totalBalance").textContent = formatMoney(totalBalance);
  }

  if ($("totalIncome")) {
    $("totalIncome").textContent = formatMoney(monthlyIncome);
  }

  if ($("totalExpenses")) {
    $("totalExpenses").textContent = formatMoney(monthlyExpenses);
  }

  renderAccounts(accountBalances);
  renderRecentTransactions(transactions, accounts, categories);
}

function renderAccounts(accounts) {
  const container = $("accountsList");

  if (!container) return;

  container.replaceChildren();

  if (accounts.length === 0) {
    const message = document.createElement("p");
    message.textContent = "No accounts yet.";
    container.appendChild(message);
    return;
  }

  accounts.forEach((account) => {
    const card = document.createElement("div");
    card.className = "account-card";

    const details = document.createElement("div");

    const name = document.createElement("strong");
    name.className = "account-name";
    name.textContent = account.name;

    const type = document.createElement("small");
    type.textContent = account.type.replace("_", " ");

    details.append(name, type);

    const balance = document.createElement("strong");
    balance.textContent = formatMoney(account.current_balance_minor);

    card.append(details, balance);
    container.appendChild(card);
  });
}

function renderRecentTransactions(transactions, accounts, categories) {
  const container = $("recentTransactions");

  if (!container) return;

  container.replaceChildren();

  const accountMap = new Map(accounts.map((item) => [item.id, item]));
  const categoryMap = new Map(categories.map((item) => [item.id, item]));

  const latest = [...transactions]
    .sort((a, b) => {
      const dateComparison = b.date.localeCompare(a.date);

      if (dateComparison !== 0) return dateComparison;

      return (b.created_at || "").localeCompare(a.created_at || "");
    })
    .slice(0, 5);

  if (latest.length === 0) {
    const message = document.createElement("p");
    message.textContent = "Your transactions will appear here.";
    container.appendChild(message);
    return;
  }

  latest.forEach((transaction) => {
    const row = document.createElement("div");
    row.className = "recent-transaction";

    const details = document.createElement("div");

    const category = document.createElement("strong");
    category.textContent =
      categoryMap.get(transaction.category_id)?.name || "Uncategorised";

    const subtitle = document.createElement("small");
    subtitle.textContent = `${accountMap.get(transaction.account_id)?.name || "Account"} · ${transaction.date}`;

    details.append(category, subtitle);

    const amount = document.createElement("strong");
    amount.className = `transaction-amount ${transaction.type}`;

    const sign = transaction.type === "income" ? "+" : "-";
    amount.textContent = `${sign} ${formatMoney(transaction.amount_minor)}`;

    row.append(details, amount);
    container.appendChild(row);
  });
}

await renderDashboard();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(console.error);
  });
}
