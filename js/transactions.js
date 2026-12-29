import { formatMoney } from "./privacy.js";
import { historyRows, deleteTransfer } from "./ledger.js";
import { scheduleView } from "./schedules.js";
import { initializeDatabase } from "./db.js";

export async function mount(root = document, { memory = {} } = {}) {
  const db = await initializeDatabase(root);
  const $ = (id) => root.querySelector("#" + id);

  const { setupSchedules, openTransfer, notify } = scheduleView(root);
  const dialog = $("transactionDialog");
  const form = $("transactionForm");

  let selectedType = "expense";
  let currentFilter = memory.filter || "all";

  function toMinorUnits(value) {
    const number = Number(value);

    if (!Number.isFinite(number) || number <= 0) {
      throw new Error("Enter an amount greater than zero.");
    }

    return Math.round((number + Number.EPSILON) * 100);
  }

  function getToday() {
    const now = new Date();
    const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000);

    return localDate.toISOString().slice(0, 10);
  }

  function setTransactionType(type) {
    selectedType = type;

    root.querySelectorAll(".type-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.type === type);
    });

    loadCategories();
  }

  async function loadAccounts() {
    const accounts = await db.accounts
      .filter((account) => !account.archived)
      .toArray();

    const select = $("transactionAccount");
    select.replaceChildren();

    accounts.forEach((account) => {
      const option = document.createElement("option");
      option.value = account.id;
      option.textContent = account.name;
      select.appendChild(option);
    });

    if (accounts.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "Create an account first";
      select.appendChild(option);
    }

    select.disabled = accounts.length === 0;
  }

  async function loadCategories() {
    const categories = await db.categories
      .filter(
        (category) => !category.archived && category.type === selectedType,
      )
      .toArray();

    const select = $("transactionCategory");
    select.replaceChildren();

    categories.sort((a, b) => a.name.localeCompare(b.name));

    categories.forEach((category) => {
      const option = document.createElement("option");
      option.value = category.id;
      option.textContent = category.name;
      select.appendChild(option);
    });

    if (categories.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No categories available";
      select.appendChild(option);
    }

    select.disabled = categories.length === 0;
  }

  async function openAddDialog() {
    form.reset();
    $("transactionError").textContent = "";
    $("transactionDate").value = getToday();
    $("transactionAmount").value = "";

    setTransactionType("expense");

    await Promise.all([loadAccounts(), loadCategories()]);

    $("dialogTitle").textContent = "Add transaction";
    dialog.showModal();
  }

  function createTransactionItem(transaction, category, account) {
    const item = document.createElement("article");
    item.className = "transaction-item";

    const icon = document.createElement("div");
    icon.className = "transaction-icon";
    icon.classList.add(transaction.type);
    icon.textContent = { transfer: "⇄", income: "↙", expense: "↗" }[
      transaction.type
    ];

    const details = document.createElement("div");
    details.className = "transaction-details";

    const title = document.createElement("strong");
    title.textContent = transaction.route || category?.name || "Uncategorised";

    const subtitle = document.createElement("small");
    subtitle.textContent =
      `${account?.name || "Unknown account"} · ${transaction.date}` +
      (transaction.note ? ` · ${transaction.note}` : "");

    if (transaction.route)
      subtitle.textContent = [transaction.date, transaction.note]
        .filter(Boolean)
        .join(" · ");
    if (transaction.recurring_id)
      subtitle.textContent = "Scheduled entry · " + subtitle.textContent;
    details.append(title, subtitle);

    const right = document.createElement("div");
    right.className = "transaction-right";

    const amount = document.createElement("div");
    amount.className = `transaction-amount ${transaction.type}`;

    const sign = transaction.route
      ? "⇄"
      : transaction.type === "income"
        ? "+"
        : "-";
    amount.textContent = `${sign} ${formatMoney(transaction.amount_minor)}`;

    const deleteButton = document.createElement("button");
    deleteButton.className = "delete-transaction";
    deleteButton.type = "button";
    deleteButton.textContent = "Delete";

    deleteButton.addEventListener("click", async () => {
      const confirmed = confirm(
        transaction.route
          ? "Delete this transfer and reverse both balance changes?"
          : "Delete this transaction?",
      );
      if (!confirmed) return;

      try {
        if (transaction.route) await deleteTransfer(db, transaction.id);
        else await db.transactions.delete(transaction.id);
        notify("Entry deleted.");
      } catch (e) {
        notify(e.message);
        return;
      }
      await renderTransactions();
    });

    right.append(amount);
    if (transaction.route) {
      const edit = document.createElement("button");
      edit.className = "edit-transfer";
      edit.textContent = "Edit";
      edit.onclick = () => openTransfer(transaction);
      right.append(edit);
    }
    right.append(deleteButton);
    item.append(icon, details, right);

    return item;
  }

  async function renderTransactions() {
    const accounts = await db.accounts.toArray();
    const transactions = historyRows(
      await db.transactions.toArray(),
      await db.transfers.toArray(),
      accounts,
    );

    transactions.sort((a, b) => {
      const dateComparison = b.date.localeCompare(a.date);

      if (dateComparison !== 0) return dateComparison;

      return (b.created_at || "").localeCompare(a.created_at || "");
    });

    const categories = await db.categories.toArray();

    const accountMap = new Map(accounts.map((item) => [item.id, item]));
    const categoryMap = new Map(categories.map((item) => [item.id, item]));

    const now = new Date();
    const currentMonth = `${now.getFullYear()}-${String(
      now.getMonth() + 1,
    ).padStart(2, "0")}`;

    const monthlyExpenses = transactions
      .filter(
        (transaction) =>
          transaction.type === "expense" &&
          transaction.date.startsWith(currentMonth),
      )
      .reduce((total, transaction) => total + transaction.amount_minor, 0);

    $("transactionCount").textContent = transactions.length;
    $("monthlyExpenses").textContent = formatMoney(monthlyExpenses);

    const filtered =
      currentFilter === "all"
        ? transactions
        : transactions.filter((item) => item.type === currentFilter);

    const list = $("transactionsList");
    list.replaceChildren();

    filtered.forEach((transaction) => {
      list.appendChild(
        createTransactionItem(
          transaction,
          categoryMap.get(transaction.category_id),
          accountMap.get(transaction.account_id),
        ),
      );
    });

    $("transactionsEmpty").hidden = filtered.length !== 0;
  }

  $("addTransactionTop").addEventListener("click", openAddDialog);
  $("closeDialog").addEventListener("click", () => dialog.close());

  root.querySelectorAll(".type-button").forEach((button) => {
    button.addEventListener("click", () => {
      setTransactionType(button.dataset.type);
    });
  });

  root.querySelectorAll(".filter-button").forEach((button) => {
    button.classList.toggle("active", button.dataset.filter === currentFilter);
    button.onclick = async () => {
      currentFilter = memory.filter = button.dataset.filter;

      root.querySelectorAll(".filter-button").forEach((item) => {
        item.classList.toggle("active", item === button);
      });

      await renderTransactions();
    };
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    try {
      $("transactionError").textContent = "";

      const amount = toMinorUnits($("transactionAmount").value);
      const accountId = $("transactionAccount").value;
      const categoryId = $("transactionCategory").value;
      const date = $("transactionDate").value;
      const note = $("transactionNote").value.trim();

      if (!accountId) {
        throw new Error("Please create an account first.");
      }

      if (!categoryId) {
        throw new Error("Please select a category.");
      }

      if (!date) {
        throw new Error("Please select a transaction date.");
      }

      const account = await db.accounts.get(accountId);
      const category = await db.categories.get(categoryId);

      if (!account || account.archived) {
        throw new Error("This account is no longer available.");
      }

      if (!category || category.archived || category.type !== selectedType) {
        throw new Error("Please select a valid category.");
      }

      const timestamp = new Date().toISOString();

      await db.transactions.add({
        id: crypto.randomUUID(),
        account_id: accountId,
        category_id: categoryId,
        type: selectedType,
        amount_minor: amount,
        date,
        note,
        recurring_id: null,
        created_at: timestamp,
        updated_at: timestamp,
      });

      dialog.close();
      await renderTransactions();
    } catch (error) {
      $("transactionError").textContent = error.message;
    }
  });

  await loadAccounts();
  await renderTransactions();

  await setupSchedules(db, renderTransactions);
  return { openTransfer };
}
