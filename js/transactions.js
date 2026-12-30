import { formatMoney } from "./privacy.js";
import { historyRows, deleteTransfer, deleteTransaction, recordRepayment, repaymentTotals, saveLoan } from "./ledger.js";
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

  function updateFunding() {
    const lending = selectedType === "loan";
    const deduct = $("deductLoan").value;
    const needsAccount = !lending || deduct === "yes";
    $("loanFunding").hidden = !lending;
    $("deductLoan").required = lending;
    $("priorLoanHint").hidden = !lending || deduct !== "no";
    $("transactionAccount").required = needsAccount;
    $("transactionAccount").hidden = !needsAccount;
    root.querySelector('label[for="transactionAccount"]').hidden = !needsAccount;
  }
  $("deductLoan").onchange = updateFunding;

  function setTransactionType(type) {
    selectedType = type;
    updateFunding();
    const lending = type === "loan";
    $("borrowerFields").hidden = !lending;
    $("borrower").required = lending;
    $("transactionCategory").hidden = lending;
    $("transactionCategory").required = !lending;
    root.querySelector('label[for="transactionCategory"]').hidden = lending;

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

  const repaymentDialog = $("repaymentDialog");
  $("closeRepayment").onclick = () => repaymentDialog.close();
  $("repaymentForm").onsubmit = async (event) => {
    event.preventDefault();
    const save = event.currentTarget.querySelector(".save-button");
    if (save.disabled) return;
    save.disabled = true;
    try {
      await recordRepayment(db, repaymentDialog.dataset.loan,
        toMinorUnits($("repaymentAmount").value), $("repaymentDate").value,
        $("receivingAccount").value);
      repaymentDialog.close();
      await renderTransactions();
      notify("Repayment recorded.");
    } catch (error) {
      $("repaymentError").textContent = error.message;
    } finally {
      save.disabled = false;
    }
  };

  function createTransactionItem(transaction, category, account, repaid) {
    const priorLoan = transaction.type === "loan" && transaction.account_id === null;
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
      `${priorLoan ? "No deduction" : account?.name || "Unknown account"} · ${transaction.date}` +
      (transaction.note ? ` · ${transaction.note}` : "");

    if (transaction.route)
      subtitle.textContent = [transaction.date, transaction.note]
        .filter(Boolean)
        .join(" · ");
    if (transaction.recurring_id)
      subtitle.textContent = "Scheduled entry · " + subtitle.textContent;
    if (transaction.type === "loan") {
      title.textContent = "Lent to " + transaction.borrower;
      icon.textContent = "\u2197";
      icon.className = "transaction-icon expense";
      const due = transaction.amount_minor - repaid;
      subtitle.textContent += due ? " / Owed " + formatMoney(due) : " / Paid in full";
    }
    if (transaction.loan_id) {
      title.textContent = "Repaid by " + transaction.borrower;
      icon.textContent = "\u21a9";
      icon.className = "transaction-icon income";
    }
    if (repaid) subtitle.textContent += " / Repaid " + formatMoney(repaid);
    details.append(title, subtitle);

    const right = document.createElement("div");
    right.className = "transaction-right";

    const amount = document.createElement("div");
    amount.className = `transaction-amount ${transaction.loan_id ? "income" : transaction.type}`;

    const sign = transaction.route
      ? "⇄"
      : transaction.loan_id || transaction.type === "income"
        ? "+"
        : "-";
    amount.textContent = `${priorLoan ? "" : sign} ${formatMoney(transaction.amount_minor)}`;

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
        else await deleteTransaction(db, transaction.id);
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
    const remaining = transaction.amount_minor - repaid;
    if (transaction.type === "loan" && remaining > 0 && transaction.date <= getToday()) {
      const repayment = document.createElement("button");
      repayment.type = "button";
      repayment.className = "edit-transfer";
      repayment.textContent = "Repay";
      repayment.onclick = () => {
        repaymentDialog.dataset.loan = transaction.id;
        $("receivingFields").hidden = !priorLoan;
        $("receivingAccount").required = priorLoan;
        $("receivingAccount").value = "";
        $("repaymentHint").textContent = title.textContent + " / " + transaction.date +
          ". Record up to " + formatMoney(remaining) +
          (priorLoan ? "." : " to " + account.name + ".");
        $("repaymentAmount").max = $("repaymentAmount").value = (remaining / 100).toFixed(2);
        $("repaymentDate").min = transaction.date;
        $("repaymentDate").max = getToday();
        $("repaymentDate").value = getToday();
        $("repaymentError").textContent = "";
        repaymentDialog.showModal();
      };
      right.append(repayment);
    }
    right.append(deleteButton);
    item.append(icon, details, right);

    return item;
  }

  async function renderTransactions() {
    const accounts = await db.accounts.toArray();
    const active = accounts.filter(a => !a.archived);
    $("receivingAccount").replaceChildren(
      new Option(active.length ? "Choose an account" : "Create an account first", ""),
      ...active.map(a => new Option(a.name, a.id)),
    );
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
        : currentFilter === "loans"
          ? transactions.filter(item => ["loan", "repayment"].includes(item.type))
          : transactions.filter((item) => item.type === currentFilter);

    const list = $("transactionsList");
    list.replaceChildren();

    const repayments = repaymentTotals(transactions);
    const outstanding = transactions.reduce((sum, row) => row.type === "loan"
      ? sum + row.amount_minor - (repayments.get(row.id) || 0) : sum, 0);
    $("outstandingLoans").hidden = currentFilter !== "loans";
    $("outstandingLoans").textContent = "Still owed to you: " + formatMoney(outstanding);
    filtered.forEach((transaction) => {
      list.appendChild(
        createTransactionItem(
          transaction,
          categoryMap.get(transaction.category_id),
          accountMap.get(transaction.account_id),
          repayments.get(transaction.id) || 0,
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

      const lending = selectedType === "loan";
      const priorLoan = lending && $("deductLoan").value === "no";
      if (lending && !$("deductLoan").value)
        throw Error("Choose whether to deduct this loan.");
      if (!priorLoan && !accountId) {
        throw new Error("Please create an account first.");
      }

      const type = selectedType;
      const borrower = $("borrower").value.trim();
      if (lending && !borrower) throw Error("Enter the borrower's name.");
      if (!lending && !categoryId) {
        throw new Error("Please select a category.");
      }

      if (!date) {
        throw new Error("Please select a transaction date.");
      }

      const account = priorLoan ? null : await db.accounts.get(accountId);
      const category = lending ? null : await db.categories.get(categoryId);

      if (!priorLoan && (!account || account.archived)) {
        throw new Error("This account is no longer available.");
      }

      if (!lending && (!category || category.archived || category.type !== type)) {
        throw new Error("Please select a valid category.");
      }

      const timestamp = new Date().toISOString();

      const entry = {
        id: crypto.randomUUID(),
        account_id: priorLoan ? null : accountId,
        ...(lending ? { borrower } : { category_id: categoryId }),
        type,
        amount_minor: amount,
        date,
        note,
        recurring_id: null,
        created_at: timestamp,
        updated_at: timestamp,
      };
      if (lending) await saveLoan(db, entry);
      else await db.transactions.add(entry);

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
