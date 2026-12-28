// Offline, value-only spreadsheets. No macro, expression or external link evaluation.
import { zipSync, unzipSync, strToU8 } from "./vendor/fflate.js";

const dangerous = /^[\s\uFEFF]*[=+@\-＝＋－＠]|^[\t\r\n']/;
export function csv(rows) {
  return (
    "\uFEFF" +
    rows
      .map((row) =>
        row
          .map((value) => {
            const s = String(value ?? "");
            // Quote formula-like text for spreadsheet applications. Double literal leading apostrophes.
            return (
              '"' +
              (dangerous.test(s) ? "'" : "") +
              s.replaceAll('"', '""') +
              '"'
            );
          })
          .join(","),
      )
      .join("\r\n")
  );
}

export function readCSV(text) {
  text = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw Error("Unclosed CSV quote.");
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === "," || c === "\r" || c === "\n" || c === undefined) {
      row.push(
        field.startsWith("'") && dangerous.test(field.slice(1))
          ? field.slice(1)
          : field,
      );
      field = "";
      closed = false;
      if (row.length > 32) throw Error("Too many columns.");
      if (c !== ",") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (c === '"' || closed)
      throw Error("Unexpected CSV quote or character.");
    else field += c;
  }
  return rows;
}

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
const office =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const types = "http://schemas.openxmlformats.org/package/2006/content-types";
const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.";
const xml = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\r", "&#13;");
const col = (i) => String.fromCharCode(65 + i);
function worksheet(rows) {
  const widths = rows[0]
    .map((header, i) => {
      const width =
        header.endsWith("_id") || header === "id"
          ? 40
          : header === "note"
            ? 36
            : header.endsWith("_at")
              ? 29
              : 20;
      return (
        '<col min="' +
        (i + 1) +
        '" max="' +
        (i + 1) +
        '" width="' +
        width +
        '" customWidth="1"/>'
      );
    })
    .join("");
  const data = rows
    .map(
      (row, r) =>
        '<row r="' +
        (r + 1) +
        '">' +
        row
          .map((v, c) => {
            const ref = col(c) + (r + 1);
            if (typeof v === "number")
              return '<c r="' + ref + '"><v>' + v + "</v></c>";
            return (
              '<c r="' +
              ref +
              '" t="inlineStr"><is><t xml:space="preserve">' +
              xml(v ?? "") +
              "</t></is></c>"
            );
          })
          .join("") +
        "</row>",
    )
    .join("");
  return (
    '<worksheet xmlns="' +
    main +
    '"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>' +
    widths +
    "</cols><sheetData>" +
    data +
    "</sheetData></worksheet>"
  );
}

export function workbook(rows, reference) {
  const sheets = reference ? [rows, reference] : [rows];
  const each = (fn) => sheets.map((_, i) => fn(i + 1)).join("");
  const files = {};
  function put(path, body) {
    files[path] = strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body,
    );
  }
  put(
    "[Content_Types].xml",
    '<Types xmlns="' +
      types +
      '"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="' +
      mime +
      'sheet.main+xml"/>' +
      each(
        (n) =>
          '<Override PartName="/xl/worksheets/sheet' +
          n +
          '.xml" ContentType="' +
          mime +
          'worksheet+xml"/>',
      ) +
      "</Types>",
  );
  put(
    "_rels/.rels",
    '<Relationships xmlns="' +
      rels +
      '"><Relationship Id="rId1" Type="' +
      office +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
  );
  put(
    "xl/workbook.xml",
    '<workbook xmlns="' +
      main +
      '" xmlns:r="' +
      office +
      '"><sheets>' +
      each(
        (n) =>
          '<sheet name="' +
          (n === 1 ? "Transactions" : "References") +
          '" sheetId="' +
          n +
          '" r:id="rId' +
          n +
          '"/>',
      ) +
      "</sheets></workbook>",
  );
  put(
    "xl/_rels/workbook.xml.rels",
    '<Relationships xmlns="' +
      rels +
      '">' +
      each(
        (n) =>
          '<Relationship Id="rId' +
          n +
          '" Type="' +
          office +
          '/worksheet" Target="worksheets/sheet' +
          n +
          '.xml"/>',
      ) +
      "</Relationships>",
  );
  sheets.forEach((sheet, i) =>
    put("xl/worksheets/sheet" + (i + 1) + ".xml", worksheet(sheet)),
  );
  return zipSync(files, { level: 4 });
}

const tags = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));
const richText = (node) =>
  tags(node, "t")
    .map((t) => t.textContent)
    .join("");
export function readWorkbook(bytes) {
  let total = 0,
    count = 0;
  const files = unzipSync(bytes, {
    filter: (entry) => {
      if (++count > 500 || (total += entry.originalSize) > 32 * 1024 * 1024)
        throw Error("Workbook too large. Split it into smaller files.");
      if (/vbaProject\.bin$/i.test(entry.name))
        throw Error("Use a macro-free workbook.");
      return (
        /^xl\/(workbook|sharedStrings|worksheets\/sheet\d+)\.xml$/.test(
          entry.name,
        ) || entry.name === "xl/_rels/workbook.xml.rels"
      );
    },
  });
  function parse(path) {
    if (!Object.hasOwn(files, path))
      throw Error("Missing workbook part: " + path);
    const source = new TextDecoder("utf-8", { fatal: true }).decode(
      files[path],
    );
    if (/<!DOCTYPE|<!ENTITY/i.test(source))
      throw Error("Unsupported XML declarations.");
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (tags(doc, "parsererror").length)
      throw Error("Malformed worksheet XML.");
    return doc;
  }
  const book = parse("xl/workbook.xml");
  const sheets = tags(book, "sheet");
  const sheet =
    sheets.find((s) => s.getAttribute("name") === "Transactions") || sheets[0];
  if (!sheet) throw Error("No worksheet found.");
  const id = sheet.getAttributeNS(office, "id");
  const rel = tags(parse("xl/_rels/workbook.xml.rels"), "Relationship").find(
    (r) => r.getAttribute("Id") === id,
  );
  const target = rel?.getAttribute("Target") || "";
  const doc = parse(target.startsWith("/") ? target.slice(1) : "xl/" + target);
  if (tags(doc, "f").length)
    throw Error("Formulas cannot be imported. Paste values only.");
  const strings = files["xl/sharedStrings.xml"]
    ? tags(parse("xl/sharedStrings.xml"), "si").map(richText)
    : [];
  const offset = ["1", "true"].includes(
    tags(book, "workbookPr")[0]?.getAttribute("date1904"),
  )
    ? 24107
    : 25569;
  const rows = [];
  for (const node of tags(doc, "row")) {
    const row = [];
    for (const cell of tags(node, "c")) {
      const ref = cell.getAttribute("r");
      if (!/^[A-Z]\d+$/.test(ref))
        throw Error("Invalid or unsupported column " + ref);
      const c = ref.charCodeAt(0) - 65;
      const type = cell.getAttribute("t") || "n";
      let value = tags(cell, "v")[0]?.textContent ?? "";
      if (type === "inlineStr") value = richText(cell);
      else if (type === "s") {
        if (!/^\d+$/.test(value) || strings[Number(value)] === undefined)
          throw Error("Invalid text reference at " + ref);
        value = strings[Number(value)];
      } else if (!["str", "n", "d"].includes(type))
        throw Error("Invalid cell type at " + ref);
      if (
        type === "n" &&
        value &&
        rows[0]?.[c]?.trim().toLowerCase() === "date"
      ) {
        if (!/^\d+$/.test(value) || Number(value) > 2958465)
          throw Error("Invalid Excel date at " + ref);
        const serial = Number(value);
        if (offset === 25569 && serial === 60)
          throw Error("Invalid Excel leap day at " + ref);
        const correction = offset === 25569 && serial < 60 ? 1 : 0;
        value = new Date((serial - offset + correction) * 86400000)
          .toISOString()
          .slice(0, 10);
      }
      if (c in row) throw Error("Duplicate cell " + ref);
      row[c] = value;
    }
    if (row.some(Boolean)) rows.push(Array.from(row, (v) => v ?? ""));
  }
  return rows;
}
