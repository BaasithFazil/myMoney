# Data management

Open **Home → Manage data**. Files are processed locally. Save a JSON backup to a private location outside the browser before clearing site data. Files and safety copies are unencrypted. Last export records the download request. The browser cannot confirm that the file was saved.

## Transactions

Download the Excel template and enter values on the Transactions sheet. References lists active accounts and categories. CSV uses the same header names, UTF-8 and comma separators.

- Use YYYY-MM-DD dates and positive amounts in LKR with at most two decimal places. If provided, amount_minor must agree with amount.
- Income and expense rows need a matching category. Transfers use account as the source and to_account as the destination. Use IDs to distinguish identical names.
- Scheduled entries require the original schedule. Use JSON when moving the whole app.
- Matching IDs with conflicting financial fields block import. Without IDs, matching date, type, amount, references and note count as a duplicate. Use distinct IDs for legitimate identical purchases.
- CSV prefixes formula-like text with an apostrophe, which MyMoney removes on import. Use value-only worksheets without macros or formulas.
- Import limits are 12 MiB per spreadsheet or CSV, 32 MiB of expanded workbook data and 64 MiB for JSON.

## Recovery

Review each table before confirming. Merge keeps local versions of matching keys and monthly budgets. A uniquely matching active category name and type reuse the local ID. Replace restores the source IDs and overwrites all nine tables. The latest pre-replacement snapshot is held separately in MyMoneyRecovery on this device. Select Replace and preview that safety copy to undo. Download any prior safety copy before replacing again.

## Relational migration

JSON format version 1 represents MyMoneyDB schema version 2. The tables object contains arrays of rows. The schema object identifies primary keys and maps foreign keys to parent tables. For MySQL or Supabase/PostgreSQL, load accounts, categories and settings first, then recurring schedules and savings goals, followed by transactions, transfers, budgets and savings contributions.

- Keep IDs and foreign keys as case-sensitive text up to 191 characters. Scheduled transaction IDs include the schedule ID and date.
- Use signed BIGINT for integer monetary fields ending in _minor (100 per LKR), DATE for calendar dates, UTC timestamps for _at fields, booleans for flags and JSON or JSONB for settings values.
- Preserve nullable references, including transactions.recurring_id. Verify row counts and references before switching databases. Device-local download timestamps and recovery copies are excluded from portable data.

Use npm ci and npm test with Node 22.13+ on the Node 22 line. The PWA uses the vendored Dexie and fflate modules offline.

## Start fresh

Close other MyMoney windows and download a JSON backup first if you want to keep a copy. In Manage Data, select **Delete all data**, then **Continue** and **Yes, delete all data**. This permanently clears financial records, local backup copies, preferences, PIN and passkey links for this browser and site. The app restarts at PIN setup. Downloaded files and passkeys in the device password manager remain.
