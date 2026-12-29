import { formatMoney } from "./privacy.js";
import { initializeDatabase } from "./db.js";

export async function mount(root = document, { memory = {} } = {}) {
  const db = await initializeDatabase(root);
  const $ = (id) => root.querySelector("#" + id);

  let selectedDate = memory.date || new Date();

  const chartColors = [
    "#28a879",
    "#568bd8",
    "#e6a34a",
    "#9b75d1",
    "#e16e78",
    "#42a9b5",
    "#8a9b50",
    "#d18a52",
    "#737fba",
    "#bd79a4",
  ];

  function getMonthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
      2,
      "0",
    )}`;
  }

  function getDaysInMonth(date) {
    return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  }

  function getMonthLabel(date) {
    return new Intl.DateTimeFormat("en-LK", {
      month: "long",
      year: "numeric",
    }).format(date);
  }

  function renderSummary(transactions) {
    const income = transactions
      .filter((item) => item.type === "income")
      .reduce((total, item) => total + item.amount_minor, 0);

    const expenses = transactions
      .filter((item) => item.type === "expense")
      .reduce((total, item) => total + item.amount_minor, 0);

    const savings = income - expenses;

    $("analyticsIncome").textContent = formatMoney(income);
    $("analyticsExpenses").textContent = formatMoney(expenses);

    const savingsElement = $("analyticsSavings");
    savingsElement.textContent = formatMoney(savings);
    savingsElement.classList.toggle("positive", savings >= 0);
    savingsElement.classList.toggle("negative", savings < 0);
  }

  function renderDailyChart(transactions) {
    const container = $("dailyChart");
    container.replaceChildren();

    const daysInMonth = getDaysInMonth(selectedDate);
    const dailyTotals = Array(daysInMonth).fill(0);

    transactions
      .filter((item) => item.type === "expense")
      .forEach((item) => {
        const day = Number(item.date.slice(8, 10));

        if (day >= 1 && day <= daysInMonth) {
          dailyTotals[day - 1] += item.amount_minor;
        }
      });

    const maxAmount = Math.max(...dailyTotals, 1);

    dailyTotals.forEach((amount, index) => {
      const column = document.createElement("div");
      column.className = "daily-bar-column";

      const track = document.createElement("div");
      track.className = "daily-bar-track";

      const bar = document.createElement("div");
      bar.className = `daily-bar ${amount === 0 ? "zero" : ""}`;

      const height = amount === 0 ? 2 : Math.max(4, (amount / maxAmount) * 100);

      bar.style.height = `${height}%`;
      bar.title = `Day ${index + 1}: ${formatMoney(amount)}`;

      const label = document.createElement("span");
      label.className = "daily-bar-label";

      // Show selected day labels to keep the chart readable.
      label.textContent =
        index === 0 || (index + 1) % 5 === 0 || index + 1 === daysInMonth
          ? String(index + 1)
          : "";

      track.appendChild(bar);
      column.append(track, label);
      container.appendChild(column);
    });
  }

  function renderCategoryBreakdown(transactions, categories) {
    const expenses = transactions.filter((item) => item.type === "expense");

    const totalExpenses = expenses.reduce(
      (total, item) => total + item.amount_minor,
      0,
    );

    const categoryTotals = new Map();

    expenses.forEach((transaction) => {
      const categoryId = transaction.category_id;

      categoryTotals.set(
        categoryId,
        (categoryTotals.get(categoryId) || 0) + transaction.amount_minor,
      );
    });

    const categoryMap = new Map(
      categories.map((category) => [category.id, category]),
    );

    const breakdown = [...categoryTotals.entries()]
      .map(([categoryId, amount]) => ({
        category: categoryMap.get(categoryId),
        amount,
      }))
      .sort((a, b) => b.amount - a.amount);

    const chart = $("categoryChart");
    const list = $("categoryBreakdown");

    chart.replaceChildren();
    list.replaceChildren();

    $("categoryEmpty").hidden = breakdown.length > 0;

    if (totalExpenses === 0) {
      return;
    }

    breakdown.forEach((item, index) => {
      const color = chartColors[index % chartColors.length];
      const percentage = (item.amount / totalExpenses) * 100;

      const segment = document.createElement("div");
      segment.className = "category-segment";
      segment.style.width = `${percentage}%`;
      segment.style.backgroundColor = color;
      segment.title = `${item.category?.name || "Uncategorised"}: ${percentage.toFixed(1)}%`;

      chart.appendChild(segment);

      const row = document.createElement("div");
      row.className = "category-row";

      const main = document.createElement("div");
      main.className = "category-row-main";

      const dot = document.createElement("span");
      dot.className = "category-color";
      dot.style.backgroundColor = color;

      const name = document.createElement("span");
      name.className = "category-name";
      name.textContent = item.category?.name || "Uncategorised";

      main.append(dot, name);

      const amount = document.createElement("strong");
      amount.className = "category-amount";
      amount.textContent = formatMoney(item.amount);

      const percentageTrack = document.createElement("div");
      percentageTrack.className = "category-percentage";

      const fill = document.createElement("div");
      fill.className = "category-percentage-fill";
      fill.style.width = `${percentage}%`;
      fill.style.backgroundColor = color;

      percentageTrack.appendChild(fill);

      row.append(main, amount, percentageTrack);
      list.appendChild(row);
    });
  }

  async function renderAnalytics() {
    $("selectedMonth").textContent = getMonthLabel(selectedDate);

    const monthKey = getMonthKey(selectedDate);

    const [allTransactions, categories] = await Promise.all([
      db.transactions.toArray(),
      db.categories.toArray(),
    ]);

    const monthlyTransactions = allTransactions.filter((transaction) =>
      transaction.date.startsWith(monthKey),
    );

    renderSummary(monthlyTransactions);
    renderDailyChart(monthlyTransactions);
    renderCategoryBreakdown(monthlyTransactions, categories);
  }

  $("previousMonth").addEventListener("click", async () => {
    selectedDate = memory.date = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth() - 1,
      1,
    );

    await renderAnalytics();
  });

  $("nextMonth").addEventListener("click", async () => {
    selectedDate = memory.date = new Date(
      selectedDate.getFullYear(),
      selectedDate.getMonth() + 1,
      1,
    );

    await renderAnalytics();
  });

  await renderAnalytics();
}
