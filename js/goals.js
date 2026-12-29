import { formatMoney as format } from "./privacy.js";
import { initializeDatabase } from "./db.js";
import {
  saveGoal,
  contribute,
  archiveGoal,
  savingsSnapshot,
  eligible,
} from "./savings.js";

export async function mount(root = document) {
  const db = await initializeDatabase(root);
  const $ = (id) => root.querySelector("#" + id);
  const form = $("goalForm");
  const fields = form.elements;
  let accounts, mode, selected;

  function element(tag, text, css = "") {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = css;
    return el;
  }
  function action(text, handler, css = "") {
    const button = element("button", text, css);
    button.onclick = handler;
    return button;
  }

  function showSheet(kind, goal) {
    mode = kind;
    selected = goal;
    const settings = kind === "goal";
    form.reset();
    $("settings").disabled = $("settings").hidden = !settings;
    $("noteLabel").hidden = settings;
    $("error").textContent = "";
    $("title").textContent = settings
      ? goal
        ? "Edit goal"
        : "New goal"
      : goal.icon + " " + goal.name;
    $("amountLabel").textContent = settings ? "Target (LKR)" : "Amount (LKR)";
    $("save").textContent = settings
      ? "Save goal"
      : kind === "add"
        ? "Add savings"
        : "Withdraw savings";
    if (settings) {
      const options = accounts.filter(eligible);
      if (!options.length) {
        $("feedback").replaceChildren(
          "Create or restore a cash, bank or savings account first. ",
          Object.assign(element("a", "Manage accounts"), {
            href: "accounts.html",
          }),
        );
        return;
      }
      fields.account_id.replaceChildren(
        ...options.map((a) => new Option(a.name, a.id)),
      );
      if (goal) {
        fields.namedItem("name").value = goal.name;
        fields.account_id.value = goal.account_id;
        fields.color.value = goal.color;
        fields.icon.value = goal.icon;
        fields.deadline.value = goal.deadline;
        fields.amount.value = (goal.target_minor / 100).toFixed(2);
      }
      $("hint").textContent = goal?.saved
        ? "Withdraw savings before changing accounts."
        : "Only active asset accounts can fund a goal.";
    } else {
      $("hint").textContent =
        kind === "add"
          ? format(goal.account.available) +
            " available in " +
            goal.account.name +
            " · " +
            format(goal.remaining) +
            " left to save. No money will move."
          : "Release up to " +
            format(goal.saved) +
            " in " +
            goal.account.name +
            ". Your balance stays the same.";
    }
    $("sheet").showModal();
  }

  function card(g) {
    const row = element("article", "", "goal");
    row.style.setProperty("--goal", g.color);
    const head = element("div", "", "goal-head");
    head.append(
      element("h3", g.icon + " " + g.name),
      element(
        "span",
        g.status,
        "badge " +
          (g.status === "Completed"
            ? "done"
            : g.status === "Overdue"
              ? "late"
              : ""),
      ),
    );
    const line = element("div", "", "goal-line");
    line.append(
      element("strong", format(g.saved) + " of " + format(g.target_minor)),
      element("strong", g.percent + "%"),
    );
    const bar = document.createElement("progress");
    bar.max = g.target_minor;
    bar.value = g.saved;
    bar.setAttribute("aria-label", g.name);
    row.append(
      head,
      line,
      bar,
      element("small", format(g.remaining) + " remaining · Due " + g.deadline),
    );
    if (g.remaining)
      row.append(
        element(
          "small",
          g.status === "Overdue"
            ? format(g.remaining) + " due now"
            : format(g.monthly) + " per month, including this month",
        ),
      );
    row.append(
      element(
        "small",
        g.account.name +
          " · " +
          (eligible(g.account)
            ? format(Math.max(0, g.account.available)) + " unallocated"
            : "Account unavailable"),
      ),
    );
    const actions = element("div", "", "goal-actions");
    const toggle = action(
      g.archived ? "Restore" : "Archive",
      async () => {
        if (
          !g.archived &&
          !confirm(
            "Archive " +
              g.name +
              "? Savings stay reserved until you restore and withdraw them.",
          )
        )
          return;
        try {
          await archiveGoal(db, g.id, !g.archived);
          await render(g.archived ? "Goal restored." : "Goal archived.");
        } catch (e) {
          $("feedback").textContent = e.message;
        }
      },
      "plain",
    );
    if (g.archived) actions.append(toggle);
    else {
      const add = action("Add", () => showSheet("add", g), "primary-button");
      add.disabled =
        !g.remaining || !eligible(g.account) || g.account.available <= 0;
      const withdraw = action("Withdraw", () => showSheet("withdraw", g));
      withdraw.disabled = !g.saved;
      actions.append(
        add,
        withdraw,
        action("Edit", () => showSheet("goal", g)),
      );
    }
    const details = element("details", "");
    details.append(element("summary", "History (" + g.history.length + ")"));
    if (!g.history.length)
      details.append(element("p", "No contributions yet."));
    for (const entry of g.history) {
      const item = element(
        "p",
        (entry.kind === "add" ? "+ " : "− ") +
          format(entry.amount_minor) +
          " · " +
          accounts.find((a) => a.id === entry.account_id).name,
      );
      item.append(
        element(
          "small",
          new Date(entry.created_at).toLocaleString("en-LK") +
            (entry.note ? " · " + entry.note : ""),
        ),
      );
      details.append(item);
    }
    row.append(actions, details);
    if (!g.archived) row.append(toggle);
    return row;
  }

  async function render(message = "") {
    const snapshot = await savingsSnapshot(db);
    accounts = await db.accounts.toArray();
    const { active, rows, saved, target, completed, overdue, shortfalls } =
      snapshot;
    $("feedback").textContent = message;
    $("saved").textContent = format(saved);
    $("overall").max = target || 1;
    $("overall").value = saved;
    $("totals").textContent =
      "of " +
      format(target) +
      " · " +
      completed +
      " completed · " +
      overdue +
      " overdue";
    $("warnings").replaceChildren(
      ...shortfalls.map((a) =>
        element(
          "div",
          a.name +
            " is short by " +
            format(-a.available) +
            ". Withdraw savings or replenish the account.",
        ),
      ),
    );
    $("active").replaceChildren(...active.map(card));
    if (!active.length)
      $("active").append(
        element(
          "p",
          "No active goals. Choose + New goal to start saving.",
          "help",
        ),
      );
    const archived = rows.filter((g) => g.archived);
    $("archive").hidden = !archived.length;
    $("archiveLabel").textContent = "Archived goals (" + archived.length + ")";
    $("archived").replaceChildren(...archived.map(card));
  }

  $("newGoal").onclick = () => showSheet("goal");
  $("close").onclick = () => $("sheet").close();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if ($("save").disabled) return;
    $("save").disabled = true;
    try {
      const value = fields.amount.value.trim();
      if (!/^\d+(\.\d{1,2})?$/.test(value))
        throw Error("Enter a positive LKR amount with up to two decimals.");
      const [whole, fraction = ""] = value.split(".");
      const amount = Number(whole + fraction.padEnd(2, "0"));
      if (mode === "goal")
        await saveGoal(db, {
          ...Object.fromEntries(new FormData(form)),
          id: selected?.id,
          target_minor: amount,
        });
      else
        await contribute(db, {
          goal_id: selected.id,
          account_id: selected.account_id,
          kind: mode,
          amount_minor: amount,
          note: fields.note.value,
        });
      $("sheet").close();
      await render(
        mode === "goal"
          ? "Goal saved."
          : mode === "add"
            ? "Savings added."
            : "Savings withdrawn.",
      );
    } catch (e) {
      $($("sheet").open ? "error" : "feedback").textContent = e.message;
    } finally {
      $("save").disabled = false;
    }
  };
  await render();
}
