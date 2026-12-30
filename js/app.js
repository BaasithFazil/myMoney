import { formatMoney } from "./privacy.js";
import {
  calculateAccountBalance,
  getAccountNetBalance,
  historyRows,
} from "./ledger.js";
import { scheduleView } from "./schedules.js";
import { initializeDatabase } from "./db.js";
import { savingsSnapshot } from "./savings.js";

export async function mount(root = document) {
  const db = await initializeDatabase(root);

  const $ = (id) => root.querySelector("#" + id);

  function getCurrentMonth() {
    const now = new Date();

    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  }

  async function renderDashboard() {
    const [accounts, transactions, categories, transfers] = await Promise.all([
      db.accounts.toArray(),
      db.transactions.toArray(),
      db.categories.toArray(),
      db.transfers.toArray(),
    ]);

    const activeAccounts = accounts.filter((account) => !account.archived);

    const accountBalances = activeAccounts.map((account) => ({
      ...account,
      current_balance_minor: calculateAccountBalance(
        account,
        transactions,
        transfers,
      ),
    }));

    // Total assets minus credit card debt.
    const totalBalance = getAccountNetBalance(
      activeAccounts,
      transactions,
      transfers,
    );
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
    renderRecentTransactions(
      historyRows(transactions, transfers, accounts),
      accounts,
      categories,
    );
    await scheduleView(root).renderSchedules(db);
    const { active, saved, target, completed, overdue, shortfalls } =
      await savingsSnapshot(db);
    const summary = $("goalSummary");
    summary.textContent = active.length
      ? formatMoney(saved) + " of " + formatMoney(target) + " saved"
      : "No active savings goals yet.";
    if (active.length) {
      const bar = document.createElement("progress");
      bar.max = target;
      bar.value = saved;
      bar.setAttribute("aria-label", "Savings progress");
      const counts = document.createElement("small");
      counts.textContent =
        completed +
        " completed · " +
        (active.length - completed - overdue) +
        " in progress · " +
        overdue +
        " overdue";
      summary.append(bar, counts);
    }
    if (shortfalls.length)
      summary.append(" Review savings shortfalls in Goals.");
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
        transaction.route ||
        (transaction.type === "loan" && "Lent to " + transaction.borrower) ||
        (transaction.type === "repayment" && "Repaid by " + transaction.borrower) ||
        (transaction.recurring_id ? "Scheduled · " : "") +
          (categoryMap.get(transaction.category_id)?.name || "Uncategorised");

      const subtitle = document.createElement("small");
      const priorLoan = transaction.type === "loan" && transaction.account_id === null;
      subtitle.textContent = `${priorLoan ? "No deduction" : accountMap.get(transaction.account_id)?.name || "Account"} · ${transaction.date}`;

      if (transaction.route) subtitle.textContent = transaction.date;
      details.append(category, subtitle);

      const amount = document.createElement("strong");
      amount.className = `transaction-amount ${transaction.loan_id ? "income" : transaction.type}`;

      const sign = transaction.route
        ? "⇄"
        : transaction.type === "income" || transaction.type === "repayment"
          ? "+"
          : "-";
      amount.textContent = `${priorLoan ? "" : sign} ${formatMoney(transaction.amount_minor)}`;

      row.append(details, amount);
      container.appendChild(row);
    });
  }

  await renderDashboard();
}
