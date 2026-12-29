import { formatMoney } from "./privacy.js";
import { initializeDatabase } from "./db.js";

// Older databases store icon names in the same field as custom emoji.
const categoryIcons = new Map([
  ["utensils", "🍽️"],
  ["car", "🚗"],
  ["shopping-bag", "🛍️"],
  ["receipt", "🧾"],
  ["wallet", "💼"],
  ["plus-circle", "➕"],
]);
const graphemes = Intl.Segmenter && new Intl.Segmenter();
function displayIcon(value) {
  const icon = value?.trim() || "";
  if (categoryIcons.has(icon)) return categoryIcons.get(icon);
  if (!icon || /^[a-z][a-z -]+$/i.test(icon)) return "📁";
  return graphemes ? graphemes.segment(icon).containing(0).segment : icon;
}

export async function mount(root = document, { memory = {} } = {}) {
  const db = await initializeDatabase(root);
  const $ = (id) => root.querySelector("#" + id);

  const categoryDialog = $("categoryDialog");
  const categoryForm = $("categoryForm");
  const budgetDialog = $("budgetDialog");
  const budgetForm = $("budgetForm");

  let selectedCategoryType = memory.type || "expense";
  let selectedBudgetDate = memory.date || new Date();

  function toMinorUnits(value) {
    const number = Number(value);

    if (!Number.isFinite(number) || number <= 0) {
      throw new Error("Enter an amount greater than zero.");
    }

    return Math.round((number + Number.EPSILON) * 100);
  }

  function getMonthKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(
      2,
      "0",
    )}`;
  }

  function getMonthLabel(date) {
    return new Intl.DateTimeFormat("en-LK", {
      month: "long",
      year: "numeric",
    }).format(date);
  }

  // -------------------------
  // Tabs
  // -------------------------

  function showTab(tabName) {
    memory.tab = tabName;
    $("categoriesPanel").hidden = tabName !== "categories";
    $("budgetsPanel").hidden = tabName !== "budgets";

    root.querySelectorAll(".tab-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.tab === tabName);
    });
  }

  root.querySelectorAll(".tab-button").forEach((button) => {
    button.addEventListener("click", () => {
      showTab(button.dataset.tab);
      if (memory.tab === "budgets") renderBudgets();
    });
  });

  // -------------------------
  // Category management
  // -------------------------

  async function openCategoryDialog(id = null) {
    categoryForm.reset();
    $("categoryError").textContent = "";
    $("categoryTypeNote").hidden = true;
    $("categoryType").disabled = false;

    if (id) {
      const category = await db.categories.get(id);

      if (!category) return;

      $("categoryDialogTitle").textContent = "Edit category";
      $("categoryName").value = category.name;
      $("categoryType").value = category.type;
      $("categoryIcon").value =
        categoryIcons.get(category.icon) || category.icon || "";
      $("categoryColor").value = category.color || "#28a879";

      // Preserve the category type for existing transaction history.
      $("categoryType").disabled = true;
      $("categoryTypeNote").hidden = false;

      categoryForm.dataset.editId = id;
    } else {
      $("categoryDialogTitle").textContent = "Add category";
      $("categoryType").value = selectedCategoryType;
      $("categoryColor").value = "#28a879";
      delete categoryForm.dataset.editId;
    }

    categoryDialog.showModal();
  }

  function createCategoryCard(category) {
    const row = document.createElement("article");
    row.className = "managed-category";

    const icon = document.createElement("div");
    icon.className = "managed-category-icon";
    icon.style.backgroundColor = `${category.color || "#28a879"}20`;
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = displayIcon(category.icon);

    const details = document.createElement("div");
    details.className = "managed-category-details";

    const name = document.createElement("strong");
    name.textContent = category.name;

    const type = document.createElement("small");
    type.textContent = category.type === "expense" ? "Expense" : "Income";

    details.append(name, type);

    const actions = document.createElement("div");
    actions.className = "category-actions";

    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", () => {
      openCategoryDialog(category.id);
    });

    const archiveButton = document.createElement("button");
    archiveButton.type = "button";
    archiveButton.textContent = "Archive";
    archiveButton.addEventListener("click", async () => {
      const confirmed = confirm(
        `Archive "${category.name}"? Existing transactions will be preserved.`,
      );

      if (!confirmed) return;

      await db.categories.update(category.id, {
        archived: true,
        updated_at: new Date().toISOString(),
      });

      await renderCategories();
    });

    actions.append(editButton, archiveButton);
    row.append(icon, details, actions);

    return row;
  }

  async function renderCategories() {
    const categories = await db.categories.toArray();

    const active = categories.filter(
      (category) =>
        !category.archived && category.type === selectedCategoryType,
    );

    const archived = categories.filter(
      (category) => category.archived && category.type === selectedCategoryType,
    );

    const activeList = $("categoriesList");
    const archivedList = $("archivedCategoriesList");

    activeList.replaceChildren();
    archivedList.replaceChildren();

    active.sort((a, b) => a.name.localeCompare(b.name));
    archived.sort((a, b) => a.name.localeCompare(b.name));

    active.forEach((category) => {
      activeList.appendChild(createCategoryCard(category));
    });

    archived.forEach((category) => {
      const row = document.createElement("div");
      row.className = "archived-category";

      const name = document.createElement("span");
      name.textContent = `${displayIcon(category.icon)} ${category.name}`;

      const restoreButton = document.createElement("button");
      restoreButton.type = "button";
      restoreButton.textContent = "Restore";

      restoreButton.addEventListener("click", async () => {
        await db.categories.update(category.id, {
          archived: false,
          updated_at: new Date().toISOString(),
        });

        await renderCategories();
      });

      row.append(name, restoreButton);
      archivedList.appendChild(row);
    });

    $("archivedEmpty").hidden = archived.length > 0;
  }

  root.querySelectorAll(".category-filter").forEach((button) => {
    button.addEventListener("click", async () => {
      selectedCategoryType = memory.type = button.dataset.type;

      root.querySelectorAll(".category-filter").forEach((item) => {
        item.classList.toggle("active", item === button);
      });

      await renderCategories();
    });
  });

  $("addCategoryButton").addEventListener("click", () => {
    openCategoryDialog();
  });

  $("closeCategoryDialog").addEventListener("click", () => {
    categoryDialog.close();
  });

  categoryForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    try {
      $("categoryError").textContent = "";

      const name = $("categoryName").value.trim();
      const type = $("categoryType").value;
      const icon = $("categoryIcon").value.trim();
      const color = $("categoryColor").value;
      const editId = categoryForm.dataset.editId;

      if (!name) {
        throw new Error("Enter a category name.");
      }

      const existing = await db.categories.toArray();

      const duplicate = existing.some(
        (category) =>
          category.name.toLowerCase() === name.toLowerCase() &&
          category.type === type &&
          !category.archived &&
          category.id !== editId,
      );

      if (duplicate) {
        throw new Error("This category already exists.");
      }

      const timestamp = new Date().toISOString();

      if (editId) {
        await db.categories.update(editId, {
          name,
          icon,
          color,
          updated_at: timestamp,
        });
      } else {
        await db.categories.add({
          id: crypto.randomUUID(),
          name,
          type,
          icon,
          color,
          archived: false,
          created_at: timestamp,
          updated_at: timestamp,
        });
      }

      categoryDialog.close();
      await renderCategories();
    } catch (error) {
      $("categoryError").textContent = error.message;
    }
  });

  // -------------------------
  // Budget management
  // -------------------------

  async function loadBudgetCategories() {
    const categories = await db.categories
      .filter((category) => !category.archived && category.type === "expense")
      .toArray();

    const select = $("budgetCategory");
    select.replaceChildren();

    categories.sort((a, b) => a.name.localeCompare(b.name));

    categories.forEach((category) => {
      const option = document.createElement("option");
      option.value = category.id;
      option.textContent = category.name;
      select.appendChild(option);
    });

    select.disabled = categories.length === 0;

    if (categories.length === 0) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "Create an expense category first";
      select.appendChild(option);
    }

    return categories;
  }

  async function openBudgetDialog() {
    budgetForm.reset();
    delete budgetForm.dataset.editId;
    $("budgetError").textContent = "";

    const categories = await loadBudgetCategories();

    if (categories.length === 0) {
      alert("Create an active expense category before setting a budget.");
      return;
    }

    budgetDialog.showModal();
  }

  function getBudgetStatus(percentage) {
    if (percentage > 100) {
      return {
        label: "Exceeded",
        className: "exceeded",
      };
    }

    if (percentage >= 80) {
      return {
        label: "Near limit",
        className: "warning",
      };
    }

    return {
      label: "On track",
      className: "safe",
    };
  }

  async function renderBudgets() {
    $("budgetMonthLabel").textContent = getMonthLabel(selectedBudgetDate);

    const month = selectedBudgetDate.getMonth() + 1;
    const year = selectedBudgetDate.getFullYear();

    const [budgets, transactions, categories] = await Promise.all([
      db.budgets.toArray(),
      db.transactions.toArray(),
      db.categories.toArray(),
    ]);

    const monthBudgets = budgets.filter(
      (budget) =>
        Number(budget.month) === month && Number(budget.year) === year,
    );

    const monthlyExpenses = transactions.filter(
      (transaction) =>
        transaction.type === "expense" &&
        transaction.date.startsWith(getMonthKey(selectedBudgetDate)),
    );

    const categoryMap = new Map(
      categories.map((category) => [category.id, category]),
    );

    const spentByCategory = new Map();

    monthlyExpenses.forEach((transaction) => {
      const current = spentByCategory.get(transaction.category_id) || 0;

      spentByCategory.set(
        transaction.category_id,
        current + transaction.amount_minor,
      );
    });

    const list = $("budgetsList");
    list.replaceChildren();

    let totalBudgetMinor = 0;
    let totalSpentMinor = 0;

    const visibleBudgets = monthBudgets
      .map((budget) => ({
        ...budget,
        category: categoryMap.get(budget.category_id),
      }))
      .filter((budget) => budget.category && !budget.category.archived)
      .sort((a, b) => a.category.name.localeCompare(b.category.name));

    visibleBudgets.forEach((budget) => {
      const spent = spentByCategory.get(budget.category_id) || 0;
      const budgetAmount = budget.amount_minor;

      const percentage = budgetAmount > 0 ? (spent / budgetAmount) * 100 : 0;

      const status = getBudgetStatus(percentage);

      totalBudgetMinor += budgetAmount;
      totalSpentMinor += spent;

      const card = document.createElement("article");
      card.className = "budget-card";

      const heading = document.createElement("div");
      heading.className = "budget-card-heading";

      const name = document.createElement("span");
      name.className = "budget-category-name";
      name.textContent = `${displayIcon(budget.category.icon)} ${budget.category.name}`;

      const statusLabel = document.createElement("span");
      statusLabel.className = `budget-status ${status.className}`;
      statusLabel.textContent = status.label;

      heading.append(name, statusLabel);

      const amounts = document.createElement("div");
      amounts.className = "budget-amounts";

      const spentLabel = document.createElement("span");
      spentLabel.textContent = `Spent: ${formatMoney(spent)}`;

      const limitLabel = document.createElement("span");
      limitLabel.textContent = `Budget: ${formatMoney(budgetAmount)}`;

      amounts.append(spentLabel, limitLabel);

      const progress = document.createElement("div");
      progress.className = "budget-progress";

      const fill = document.createElement("div");
      fill.className = `budget-progress-fill ${status.className}`;
      fill.style.width = `${Math.min(percentage, 100)}%`;

      progress.appendChild(fill);

      const footer = document.createElement("div");
      footer.className = "budget-footer";

      const remaining = document.createElement("small");

      if (spent > budgetAmount) {
        remaining.textContent = `Over budget by ${formatMoney(spent - budgetAmount)}`;
      } else {
        remaining.textContent = `${formatMoney(budgetAmount - spent)} remaining`;
      }

      const editButton = document.createElement("button");
      editButton.type = "button";
      editButton.textContent = "Edit budget";

      editButton.addEventListener("click", () => {
        openEditBudget(budget);
      });

      footer.append(remaining, editButton);

      card.append(heading, amounts, progress, footer);
      list.appendChild(card);
    });

    $("budgetsEmpty").hidden = visibleBudgets.length > 0;

    const totalRemaining = totalBudgetMinor - totalSpentMinor;

    $("totalBudget").textContent = formatMoney(totalBudgetMinor);
    $("totalBudgetSpent").textContent = formatMoney(totalSpentMinor);
    $("totalBudgetRemaining").textContent = formatMoney(totalRemaining);
  }

  async function openEditBudget(budget) {
    await loadBudgetCategories();

    $("budgetCategory").value = budget.category_id;
    $("budgetAmount").value = (budget.amount_minor / 100).toFixed(2);

    budgetForm.dataset.editId = budget.id;
    budgetDialog.showModal();
  }

  $("addBudgetButton").addEventListener("click", openBudgetDialog);

  $("closeBudgetDialog").addEventListener("click", () => {
    budgetDialog.close();
  });

  budgetForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    try {
      $("budgetError").textContent = "";

      const categoryId = $("budgetCategory").value;
      const amount = toMinorUnits($("budgetAmount").value);

      const category = await db.categories.get(categoryId);

      if (!category || category.archived || category.type !== "expense") {
        throw new Error("Please choose an active expense category.");
      }

      const month = selectedBudgetDate.getMonth() + 1;
      const year = selectedBudgetDate.getFullYear();

      const timestamp = new Date().toISOString();
      const editId = budgetForm.dataset.editId;

      if (editId) {
        await db.budgets.update(editId, {
          amount_minor: amount,
          updated_at: timestamp,
        });
      } else {
        const existing = await db.budgets
          .where("category_id")
          .equals(categoryId)
          .filter(
            (budget) =>
              Number(budget.month) === month && Number(budget.year) === year,
          )
          .first();

        if (existing) {
          await db.budgets.update(existing.id, {
            amount_minor: amount,
            updated_at: timestamp,
          });
        } else {
          await db.budgets.add({
            id: crypto.randomUUID(),
            category_id: categoryId,
            month,
            year,
            amount_minor: amount,
            created_at: timestamp,
            updated_at: timestamp,
          });
        }
      }

      delete budgetForm.dataset.editId;
      budgetDialog.close();
      await renderBudgets();
    } catch (error) {
      $("budgetError").textContent = error.message;
    }
  });

  $("previousBudgetMonth").addEventListener("click", async () => {
    selectedBudgetDate = memory.date = new Date(
      selectedBudgetDate.getFullYear(),
      selectedBudgetDate.getMonth() - 1,
      1,
    );

    await renderBudgets();
  });

  $("nextBudgetMonth").addEventListener("click", async () => {
    selectedBudgetDate = memory.date = new Date(
      selectedBudgetDate.getFullYear(),
      selectedBudgetDate.getMonth() + 1,
      1,
    );

    await renderBudgets();
  });

  showTab(memory.tab || "categories");
  for (const button of root.querySelectorAll(".category-filter"))
    button.classList.toggle(
      "active",
      button.dataset.type === selectedCategoryType,
    );
  await renderCategories();
  await renderBudgets();
}
