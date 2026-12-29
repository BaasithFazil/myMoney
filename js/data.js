import { formatMoney, privateMode } from "./privacy.js";
import { initializeDatabase } from "./db.js";
import { clearDeviceSettings } from "./security.js";
import {
  recovery,
  makeBackup,
  parseBackup,
  validate,
  restorePlan,
  snapshot,
  commit,
  names,
} from "./backup.js";
import {
  columns,
  historySheet,
  importPlan,
  references,
} from "./history-files.js";
import { workbook, readWorkbook, csv, readCSV } from "./spreadsheets.js";

export async function mount(
  root = document,
  { onReset = () => location.replace("./index.html") } = {},
) {
  const db = await initializeDatabase(root);
  const $ = (id) => root.querySelector("#" + id);
  const formatDate = (s) => new Date(s).toLocaleString("en-LK");
  const bytes = (n) =>
    n < 1024
      ? n + " B"
      : n < 1048576
        ? (n / 1024).toFixed(1) + " KB"
        : (n / 1048576).toFixed(2) + " MB";
  const count = (data) =>
    Object.values(data).reduce((n, rows) => n + rows.length, 0);
  const dialog = $("preview");
  let plan, page, backupTime;
  function status(message, error = false) {
    $("status").textContent = message;
    $("status").dataset.error = String(error);
  }
  async function stats() {
    const data = await snapshot(db);
    $("size").textContent = bytes(new Blob([JSON.stringify(data)]).size);
    $("usage").textContent =
      count(data) + " records · " + names.length + " tables";
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate().catch(() => null);
      if (estimate?.quota)
        $("usage").textContent +=
          " · Site storage " +
          bytes(estimate.usage) +
          " of " +
          bytes(estimate.quota);
    }
    const last = await recovery.copies.get("last");
    $("last").textContent =
      "Last JSON export · " +
      (last ? formatDate(last.date) : "None on this device");
    const safe = await recovery.copies.get("safety");
    $("safety").hidden = $("recover").hidden = !safe;
    if (safe)
      $("safetyDate").textContent =
        "Latest local safety backup · " + formatDate(safe.backup.exported_at);
  }
  function download(content, name, extension) {
    const mime = {
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      csv: "text/csv;charset=utf-8",
      json: "application/json",
    };
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([content], { type: mime[extension] }),
    );
    link.download =
      "MyMoney-" +
      name +
      "-" +
      new Date().toISOString().replace(/[:.]/g, "-") +
      "." +
      extension;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    status("Download requested. Check your saved files.");
  }
  let busy = false;
  const reset = $("resetDialog");
  const cancel = $("cancelReset");
  const confirmReset = $("confirmReset");
  let finalStep = false;
  $("deleteAll").onclick = () => {
    if (busy) return;
    finalStep = false;
    $("resetTitle").textContent = "Delete all MyMoney data?";
    $("resetText").textContent =
      "This removes all accounts, transactions, transfers, schedules, budgets, categories, savings goals and contributions, including archived records. Close other MyMoney windows first.";
    $("resetError").textContent = "";
    confirmReset.textContent = "Continue";
    reset.showModal();
  };
  cancel.onclick = () => reset.close();
  reset.oncancel = (event) => {
    if (busy) event.preventDefault();
  };
  confirmReset.onclick = async (event) => {
    if (!reset.open || busy || event?.detail > 1) return;
    if (!finalStep) {
      finalStep = true;
      $("resetTitle").textContent = "Permanently delete everything?";
      $("resetText").textContent =
        "This cannot be undone. Local safety backups, your PIN, passkey link and preferences will also be erased. MyMoney will restart at PIN setup. Downloaded files and credentials in your password manager stay untouched.";
      confirmReset.textContent = "Yes, delete all data";
      cancel.focus();
      return;
    }
    busy = true;
    cancel.disabled = confirmReset.disabled = true;
    confirmReset.textContent = "Deleting…";
    try {
      // Clear the ledger atomically. Keep the lock until local copies are gone.
      await db.transaction("rw", db.tables, async () => {
        for (const store of db.tables) await store.clear();
      });
      await recovery.copies.clear();
      await clearDeviceSettings();
      reset.close();
      onReset();
    } catch {
      $("resetError").textContent =
        "Reset did not finish. Some data may already be deleted. Close other MyMoney windows and try again.";
      confirmReset.textContent = "Retry deletion";
      cancel.disabled = confirmReset.disabled = busy = false;
    }
  };
  function task(handler) {
    return async () => {
      if (busy) return;
      busy = true;
      status("Preparing data…");
      try {
        await handler();
      } catch (e) {
        status(e.message || "Unable to read file.", true);
      } finally {
        busy = false;
      }
    };
  }
  for (const id of ["excel", "csv", "template", "backup", "downloadSafety"]) {
    $(id).onclick = task(async () => {
      if (id === "downloadSafety") {
        const copy = await recovery.copies.get("safety");
        download(JSON.stringify(copy.backup), "safety", "json");
        return;
      }
      const data = await snapshot(db);
      if (id === "template")
        download(
          workbook([columns], references(data)),
          "import-template",
          "xlsx",
        );
      if (id === "excel")
        download(workbook(historySheet(data)), "history", "xlsx");
      if (id === "csv") download(csv(historySheet(data)), "history", "csv");
      if (id === "backup") {
        validate(data);
        const backup = makeBackup(data);
        download(JSON.stringify(backup), "backup", "json");
        await recovery.copies.put({ key: "last", date: backup.exported_at });
        await stats();
      }
    });
  }

  function showPage() {
    const rows = plan.rows.filter((row) => row.table === $("table").value);
    const perPage = 5;
    const list = $("records");
    list.replaceChildren();
    for (const { record: r, action } of rows.slice(
      page * perPage,
      page * perPage + perPage,
    )) {
      const item = document.createElement("article");
      const label = document.createElement("strong");
      const detail = document.createElement("small");
      label.textContent =
        action +
        " · " +
        (r.name ||
          r.key ||
          r.type ||
          (r.from_account_id ? "transfer" : r.kind || r.id));
      const account = (id) => plan.accounts.get(id) || id;
      detail.textContent = [
        r.date,
        account(r.account_id || r.from_account_id),
        account(r.to_account_id),
        plan.categories.get(r.category_id),
        r.amount_minor && formatMoney(r.amount_minor),
        r.note,
      ]
        .filter(Boolean)
        .join(" · ");
      const fields = document.createElement("details");
      const heading = document.createElement("summary");
      heading.textContent = "All fields";
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(
        r,
        (key, value) =>
          privateMode() && key.endsWith("_minor") ? "Hidden" : value,
        2,
      );
      fields.append(heading, pre);
      item.append(label, detail, fields);
      list.append(item);
    }
    if (!rows.length) list.textContent = "No incoming records in this table.";
    $("prev").disabled = page === 0;
    $("next").disabled = (page + 1) * perPage >= rows.length;
    $("page").textContent =
      page + 1 + " / " + Math.max(1, Math.ceil(rows.length / perPage));
  }
  function preview(next) {
    plan = next;
    const replace = plan.mode === "replace";
    for (const t of ["accounts", "categories"]) {
      const incoming = plan.changes[t] || [];
      plan[t] = new Map(
        (replace ? incoming : plan.before[t].concat(incoming)).map((r) => [
          r.id,
          r.name,
        ]),
      );
    }
    const n = count(plan.changes);
    const conflicts = plan.rows.filter((r) => r.action === "Keep local").length;
    const duplicates = plan.rows.filter((r) => r.action === "Duplicate").length;
    $("title").textContent = {
      replace: "Replace all data",
      merge: "Merge backup",
      import: "Import history",
    }[plan.mode];
    $("summary").textContent =
      (backupTime ? "Backup " + formatDate(backupTime) + " · " : "") +
      n +
      " to write · " +
      duplicates +
      " duplicates · " +
      conflicts +
      " conflicts kept locally";
    $("notice").textContent = replace
      ? "All " +
        count(plan.before) +
        " existing records will be replaced, including tables with zero incoming rows. The latest local safety copy will be overwritten."
      : "";
    $("error").textContent = "";
    $("table").replaceChildren();
    for (const t of names) {
      const total = plan.rows.filter((r) => r.table === t).length;
      if (plan.mode === "import" && !total) continue;
      $("table").append(
        new Option(t.replaceAll("_", " ") + " (" + total + ")", t),
      );
    }
    $("apply").textContent = replace
      ? "Back up and replace all data"
      : "Confirm " + plan.mode;
    $("apply").disabled = !n;
    page = 0;
    showPage();
    status("");
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  $("table").onchange = () => {
    page = 0;
    showPage();
  };
  $("prev").onclick = () => {
    page--;
    showPage();
  };
  $("next").onclick = () => {
    page++;
    showPage();
  };
  $("cancel").onclick = () => dialog.close();
  dialog.onclose = () => {
    plan = null;
  };
  $("apply").onclick = async () => {
    if (!plan || $("apply").disabled) return;
    const current = plan;
    if (
      current.mode === "replace" &&
      !confirm(
        "Replace every MyMoney table? Download any previous safety copy you need first.",
      )
    )
      return;
    $("apply").disabled = $("cancel").disabled = true;
    dialog.oncancel = (e) => e.preventDefault();
    try {
      const safety = await commit(db, current);
      dialog.close();
      status(
        count(current.changes) +
          " records written." +
          (safety
            ? " Your pre-restore backup is available under Complete backup."
            : ""),
      );
      await stats();
    } catch (e) {
      if (dialog.open)
        $("error").textContent = e.message + " Close and preview again.";
      else status("Changes saved. Refresh to update storage details.", true);
    } finally {
      $("cancel").disabled = false;
      dialog.oncancel = null;
    }
  };
  function explain() {
    $("method").textContent =
      $("mode").value === "merge"
        ? "Add missing IDs. Keep local versions for matching IDs and monthly budgets. Reuse active categories with the same name and type."
        : "Overwrite every table. A verified safety backup will be kept on this device before replacement.";
  }
  $("mode").onchange = explain;
  explain();
  async function restore(backup) {
    backupTime = backup.exported_at;
    preview(restorePlan(await snapshot(db), backup, $("mode").value));
  }
  $("recover").onclick = task(async () =>
    restore((await recovery.copies.get("safety")).backup),
  );
  for (const id of ["history", "restore"]) {
    $(id).onchange = task(async () => {
      const file = $(id).files[0];
      $(id).value = "";
      if (!file) {
        status("");
        return;
      }
      const ext = file.name.split(".").pop().toLowerCase();
      if (id === "restore" ? ext !== "json" : !["csv", "xlsx"].includes(ext))
        throw Error("Choose a supported file type.");
      if (!file.size || file.size > (ext === "json" ? 64 : 12) * 1024 * 1024)
        throw Error(
          "Choose a nonempty file up to " + (ext === "json" ? 64 : 12) + " MB.",
        );
      const buffer = new Uint8Array(await file.arrayBuffer());
      const text = () =>
        new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      if (id === "restore") await restore(parseBackup(text()));
      else {
        backupTime = null;
        const rows = ext === "xlsx" ? readWorkbook(buffer) : readCSV(text());
        preview(importPlan(await snapshot(db), rows));
      }
    });
  }
  await stats().catch((e) => status(e.message, true));
}
