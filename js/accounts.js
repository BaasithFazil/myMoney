import { formatMoney } from "./privacy.js";
import {
  calculateAccountBalance,
  deleteAccount,
  getAccountNetBalance,
  reservedMinor,
  updateAccountDetails,
} from "./ledger.js";
import { initializeDatabase } from "./db.js";

export async function mount(root = document) {
  const db = await initializeDatabase(root);

  const $ = (id) => root.querySelector("#" + id);

  const dialog = $("accountDialog");
  const form = $("accountForm");

  const accountTypeLabels = {
    cash: "Cash",
    bank: "Bank account",
    savings: "Savings account",
    credit_card: "Credit card",
    other: "Other",
  };

  const accountIcons = {
    cash: "💵",
    bank: "🏦",
    savings: "🐷",
    credit_card: "💳",
    other: "👛",
  };

  function toMinorUnits(value) {
    const number = Number(value);

    if (!Number.isFinite(number) || number < 0) {
      throw new Error("Enter a valid non-negative balance.");
    }

    return Math.round((number + Number.EPSILON) * 100);
  }

  function updateBalanceHint() {
    const type = $("accountType").value;

    const isCreditCard = type === "credit_card";

    $("balanceLabel").textContent = isCreditCard
      ? "Opening debt (LKR)"
      : "Opening balance (LKR)";

    $("balanceHint").textContent = $("accountId").value
      ? "Correct the starting amount only. This recalculates the current balance and keeps all transactions."
      : isCreditCard
      ? "Enter how much you currently owe on this card. Leave zero if you owe nothing."
      : "Enter the amount currently available in this account.";
  }

  function openAddDialog() {
    form.reset();

    $("accountId").value = "";
    $("dialogTitle").textContent = "Add account";
    $("formError").textContent = "";

    updateBalanceHint();
    dialog.showModal();
  }

  async function openEditDialog(id) {
    const account = await db.accounts.get(id);

    if (!account) return;

    $("accountId").value = account.id;
    $("accountName").value = account.name;
    $("accountType").value = account.type;

    $("openingBalance").value = ((account.opening_balance_minor || 0) / 100).toFixed(2);

    $("accountColor").value = account.color || "#16a36a";

    $("dialogTitle").textContent = "Edit account";
    $("formError").textContent = "";

    updateBalanceHint();
    dialog.showModal();
  }

  function createAccountCard(account, transactions, transfers, entries) {
    const card = document.createElement("article");
    card.className = "account-card";

    const top = document.createElement("div");
    top.className = "account-card-top";

    const icon = document.createElement("div");
    icon.className = "account-icon";
    icon.style.backgroundColor = `${account.color || "#16a36a"}20`;
    icon.textContent = accountIcons[account.type] || "👛";

    const actions = document.createElement("div");
    actions.className = "account-actions";

    const menuButton = document.createElement("button");
    menuButton.className = "account-menu";
    menuButton.type = "button";
    menuButton.textContent = "⋮";
    menuButton.setAttribute("aria-label", `Actions for ${account.name}`);

    const menu = document.createElement("div");
    menu.className = "account-actions-menu";
    menu.hidden = true;

    const editButton = document.createElement("button");
    editButton.textContent = "Edit account";
    editButton.type = "button";

    editButton.addEventListener("click", () => {
      menu.hidden = true;
      openEditDialog(account.id);
    });

    const archiveButton = document.createElement("button");
    archiveButton.textContent = account.archived
      ? "Restore account"
      : "Archive account";

    archiveButton.type = "button";

    archiveButton.addEventListener("click", async () => {
      const message = account.archived
        ? `Restore ${account.name}?`
        : `Archive ${account.name}?`;

      if (!confirm(message)) return;

      await db.accounts.update(account.id, {
        archived: !account.archived,
        updated_at: new Date().toISOString(),
      });

      await renderAccounts();
    });

    menuButton.addEventListener("click", () => {
      menu.hidden = !menu.hidden;
    });

    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Delete account";
    remove.addEventListener("click", async () => {
      menu.hidden = true;
      if (!confirm(`Permanently delete ${account.name} and its opening balance? Only accounts without linked records can be deleted.`)) return;
      try {
        await deleteAccount(db, account.id);
        await renderAccounts();
      } catch (error) {
        alert(error.message);
      }
    });
    menu.append(editButton, archiveButton, remove);
    actions.append(menuButton, menu);
    top.append(icon, actions);

    const name = document.createElement("h3");
    name.className = "account-name";
    name.textContent = account.name;

    const type = document.createElement("p");
    type.className = "account-type";
    type.textContent = accountTypeLabels[account.type] || "Other";

    const balance = document.createElement("p");
    balance.className = "account-balance";

    const currentBalance = calculateAccountBalance(
      account,
      transactions,
      transfers,
    );
    balance.textContent = formatMoney(currentBalance);

    const status = document.createElement("p");
    status.className = "account-status";

    status.textContent =
      account.type === "credit_card"
        ? "Outstanding debt"
        : account.archived
          ? "Archived"
          : "Current balance";

    const reserved = reservedMinor(
      entries.filter((e) => e.account_id === account.id),
    );
    if (reserved)
      status.textContent +=
        " · " + formatMoney(reserved) + " reserved for goals";
    card.append(top, name, type, balance, status);

    if (account.archived) {
      menuButton.disabled = false;
    }

    return card;
  }

  async function renderAccounts() {
    const [accounts, transactions, transfers, entries] = await Promise.all([
      db.accounts.toArray(),
      db.transactions.toArray(),
      db.transfers.toArray(),
      db.savings_contributions.toArray(),
    ]);

    const active = accounts.filter((account) => !account.archived);
    const archived = accounts.filter((account) => account.archived);

    const activeList = $("accountsList");
    const archivedList = $("archivedList");

    activeList.replaceChildren();
    archivedList.replaceChildren();

    active.forEach((account) => {
      activeList.append(
        createAccountCard(account, transactions, transfers, entries),
      );
    });

    archived.forEach((account) => {
      archivedList.append(
        createAccountCard(account, transactions, transfers, entries),
      );
    });

    $("accountsEmpty").hidden = active.length !== 0;
    $("archivedEmpty").hidden = archived.length !== 0;

    $("accountsTotal").textContent = formatMoney(
      getAccountNetBalance(active, transactions, transfers),
    );

    $("accountsCount").textContent =
      `${active.length} active account${active.length === 1 ? "" : "s"}`;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();

    $("formError").textContent = "";

    try {
      const id = $("accountId").value;
      const name = $("accountName").value.trim();
      const type = $("accountType").value;
      const amount = toMinorUnits($("openingBalance").value);
      const color = $("accountColor").value;

      if (!name) {
        throw new Error("Please enter an account name.");
      }

      const now = new Date().toISOString();

      if (id) {
        await updateAccountDetails(db, id, {
          name, type, color, opening_balance_minor: amount,
        });
      } else {
        await db.accounts.add({
          id: crypto.randomUUID(),
          name,
          type,
          color,
          opening_balance_minor: amount,
          archived: false,
          created_at: now,
          updated_at: now,
        });
      }

      dialog.close();
      await renderAccounts();
    } catch (error) {
      $("formError").textContent = error.message;
    }
  });

  $("addAccountTop").addEventListener("click", openAddDialog);

  $("closeDialog").addEventListener("click", () => {
    dialog.close();
  });

  $("accountType").addEventListener("change", updateBalanceHint);

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      dialog.close();
    }
  });

  await renderAccounts();
}
