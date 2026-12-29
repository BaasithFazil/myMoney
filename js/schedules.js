import { formatMoney } from "./privacy.js";
import { saveTransfer } from "./ledger.js";
import {
  saveSchedule,
  processDue,
  finished,
  setStatus,
  today,
} from "./recurring.js";

export function scheduleView(root) {
  const $ = (id) => root.querySelector("#" + id);

  let database, refreshHistory;
  function notify(message) {
    $("feedback").textContent = message;
  }

  async function renderSchedules(db) {
    const manage = $("schedules");
    const list = $("scheduleList");
    const schedules = (await db.recurring.toArray())
      .filter((s) => !s.archived && (manage || (!s.paused && !finished(s))))
      .sort((a, b) => (a.next_date || "").localeCompare(b.next_date));
    list.replaceChildren();
    if (!schedules.length)
      list.textContent = manage ? "No schedules yet." : "No upcoming entries.";
    const accounts = await db.accounts.toArray();
    const categories = await db.categories.toArray();
    for (const s of manage ? schedules : schedules.slice(0, 4)) {
      const row = document.createElement("article");
      row.className = "schedule-row";
      const title = document.createElement("strong");
      title.textContent = s.name + " · " + formatMoney(s.amount_minor);
      const detail = document.createElement("small");
      const account = accounts.find((a) => a.id === s.account_id);
      const category = categories.find((c) => c.id === s.category_id);
      const blocked =
        !account ||
        account.archived ||
        !category ||
        category.archived ||
        category.type !== s.type;
      const state = finished(s)
        ? "Ended"
        : s.paused
          ? "Paused"
          : s.next_date < today()
            ? "Overdue"
            : s.next_date === today()
              ? "Due today"
              : "Next";
      detail.textContent = [
        s.type,
        s.frequency,
        account?.name,
        category?.name,
        state + (finished(s) ? "" : " " + s.next_date),
        blocked && "Update account or category",
      ]
        .filter(Boolean)
        .join(" · ");
      if (blocked || state === "Overdue") detail.className = "attention";
      row.append(title, detail);
      if (manage) {
        for (const action of [
          "Edit",
          s.paused ? "Resume" : "Pause",
          "Archive",
        ]) {
          const button = document.createElement("button");
          button.textContent = action;
          button.onclick = async () => {
            if (action === "Edit") return openSheet(false, s);
            if (
              action === "Archive" &&
              !confirm("Archive " + s.name + "? Recorded entries will remain.")
            )
              return;
            try {
              await setStatus(db, s.id, action.toLowerCase());
              await refresh("Schedule updated.");
            } catch (e) {
              notify(e.message);
            }
          };
          row.append(button);
        }
      }
      list.append(row);
    }
  }

  function options(select, rows, value) {
    select.replaceChildren(...rows.map((r) => new Option(r.name, r.id)));
    if (value) select.value = value;
    if (!select.value)
      select.prepend(new Option("Select an active option", "", true, true));
  }

  function openTransfer(row) {
    return openSheet(true, row);
  }
  async function openSheet(transfer, row = {}) {
    const form = $("entryForm");
    const fields = form.elements;
    form.reset();
    $("entryError").textContent = "";
    $("entryTitle").textContent =
      (row.id ? "Edit " : "New ") + (transfer ? "transfer" : "schedule");
    $("sourceLabel").textContent = transfer ? "From account" : "Account";
    $("scheduleFields").disabled = $("scheduleFields").hidden = transfer;
    $("transferFields").disabled = $("transferFields").hidden = !transfer;
    try {
      const accounts = await database.accounts
        .filter((a) => !a.archived)
        .toArray();
      if (accounts.length < (transfer ? 2 : 1))
        throw Error(
          transfer
            ? "Add or restore two accounts to transfer money."
            : "Add or restore an account first.",
        );
      options(
        fields.account_id,
        accounts,
        row.from_account_id || row.account_id,
      );
      fields.amount.value = row.id ? (row.amount_minor / 100).toFixed(2) : "";
      if (transfer) {
        options(
          fields.to_account_id,
          accounts,
          row.to_account_id || accounts[1].id,
        );
        fields.date.value = row.date || today();
        fields.note.value = row.note || "";
      } else {
        fields.namedItem("name").value = row.name || "";
        fields.type.value = row.type || "expense";
        fields.frequency.value = row.frequency || "monthly";
        fields.start_date.value = row.start_date || today();
        fields.end_date.value = row.end_date || "";
        const categories = await database.categories
          .filter((c) => !c.archived)
          .toArray();
        function populate(id) {
          const rows = categories.filter((c) => c.type === fields.type.value);
          options(fields.category_id, rows, id);
          $("entryError").textContent = rows.length
            ? ""
            : "Create or restore a matching category in Budgets.";
        }
        fields.type.onchange = () => populate();
        populate(row.category_id);
      }
    } catch (e) {
      notify(e.message);
      return;
    }
    form.onsubmit = async (event) => {
      event.preventDefault();
      const submit = form.querySelector(".save-button");
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const input = Object.fromEntries(new FormData(form));
        input.id = row.id;
        if (!/^\d+(\.\d{1,2})?$/.test(input.amount.trim()))
          throw Error("Enter an amount with up to two decimal places.");
        const [whole, fraction = ""] = input.amount.trim().split(".");
        input.amount_minor = Number(whole + fraction.padEnd(2, "0"));
        if (transfer)
          await saveTransfer(database, {
            ...input,
            from_account_id: input.account_id,
          });
        else await saveSchedule(database, input);
        $("entrySheet").close();
        if (!transfer) $("schedules").open = true;
        else await root.querySelector('[data-filter="all"]').onclick();
        await refresh(
          transfer
            ? "Transfer saved."
            : "Schedule saved. Due entries can be processed below.",
        );
      } catch (e) {
        if ($("entrySheet").open) $("entryError").textContent = e.message;
        else notify(e.message);
      } finally {
        submit.disabled = false;
      }
    };
    $("entrySheet").showModal();
  }
  async function refresh(message) {
    root.querySelector(".schedule-notice")?.remove();
    await renderSchedules(database);
    await refreshHistory();
    notify(message);
  }
  async function setupSchedules(db, renderHistory) {
    database = db;
    refreshHistory = renderHistory;
    $("transfer").onclick = () => openTransfer();
    $("schedule").onclick = () => openSheet(false);
    $("dismiss").onclick = () => $("entrySheet").close();
    $("process").onclick = async () => {
      try {
        const { posted, pending, blocked } = await processDue(
          db,
          today(),
          (s, dates) =>
            confirm(
              "Record " +
                dates.length +
                " entries for " +
                s.name +
                " at " +
                formatMoney(s.amount_minor) +
                " each, " +
                dates[0] +
                " to " +
                dates.at(-1) +
                "? No money will be sent.",
            ),
        );
        await refresh(
          posted +
            " recorded · " +
            pending +
            " awaiting review · " +
            blocked +
            " blocked",
        );
      } catch (e) {
        notify(e.message);
      }
    };
    await renderSchedules(db);
  }

  return { setupSchedules, renderSchedules, notify, openTransfer };
}
