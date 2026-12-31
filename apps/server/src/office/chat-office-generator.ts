import JSZip from "jszip";
import { z } from "zod";
import { nativeChartSchema, nativeWordChartParts } from "./native-chart.js";

const invalidXmlChar = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const xmlText = (max: number) =>
  z.string().max(max).refine((value) => !invalidXmlChar.test(value), {
    message: "Text contains a character that is not valid in XML 1.0",
  });

export const documentContentSchema = z.strictObject({
  title: xmlText(200).refine((value) => value.trim().length > 0).optional(),
  paragraphs: z.array(xmlText(4_000)).max(200),
  charts: z.array(nativeChartSchema).max(8).optional(),
});

const sheetNameSchema = xmlText(31).refine(
  (name) =>
    name.trim().length > 0 &&
    !/[\[\]:*?/\\\t\r\n]/.test(name) &&
    !name.startsWith("'") &&
    !name.endsWith("'") &&
    name.toUpperCase() !== "HISTORY",
  { message: "Invalid Excel worksheet name" },
);

const cellSchema = z.union([xmlText(32_767), z.number(), z.boolean(), z.null()]);
const sheetSchema = z.strictObject({
  name: sheetNameSchema,
  rows: z.array(z.array(cellSchema).max(128)).max(2_000),
});

export const spreadsheetContentSchema = z.strictObject({
  sheets: z.array(sheetSchema).min(1).max(16),
}).superRefine(({ sheets }, ctx) => {
  const names = new Set<string>();
  let cells = 0;
  let textLength = 0;
  for (const [index, { name, rows }] of sheets.entries()) {
    const key = name.toUpperCase();
    if (names.has(key)) {
      ctx.addIssue({
        code: "custom",
        path: ["sheets", index, "name"],
        message: "Worksheet names must be unique (case-insensitive)",
      });
    }
    names.add(key);
    for (const row of rows) {
      cells += row.length;
      for (const cell of row) {
        if (typeof cell === "string") textLength += cell.length;
      }
    }
  }
  if (cells > 50_000 || textLength > 1_000_000) {
    ctx.addIssue({
      code: "custom",
      path: ["sheets"],
      message: "A workbook may contain at most 50,000 cells and 1,000,000 UTF-16 code units of cell text",
    });
  }
});

const packageNs = "http://schemas.openxmlformats.org/package/2006";
const relationshipsNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const contentTypePrefix = "application/vnd.openxmlformats-officedocument.";
const xmlHeader = '<?xml version="1.0" encoding="UTF-8"?>';

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("\r", "&#13;");
}

function escapeSpreadsheetText(text: string): string {
  // SpreadsheetML decodes _xHHHH_ sequences independently of XML entities.
  return escapeXml(text.replace(/_(?=x[0-9a-f]{4}_)/gi, "_x005F_"));
}

function addXml(zip: JSZip, path: string, body: string) {
  zip.file(path, xmlHeader + body);
}

function relationship(id: string, type: string, target: string) {
  return `<Relationship Id="${id}" Type="${relationshipsNs}/${type}" Target="${target}"/>`;
}

function contentType(path: string, suffix: string) {
  return `<Override PartName="/${path}" ContentType="${contentTypePrefix}${suffix}+xml"/>`;
}

function addPackageParts(zip: JSZip, mainPath: string, overrides: string) {
  addXml(zip, "[Content_Types].xml",
    `<Types xmlns="${packageNs}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${overrides}</Types>`,
  );
  addXml(zip, "_rels/.rels",
    `<Relationships xmlns="${packageNs}/relationships">${relationship("rId1", "officeDocument", mainPath)}</Relationships>`,
  );
}

function wordParagraph(text: string, title = false): string {
  const run = text.split(/(\r\n|\r|\n|\t)/).map((part) => {
    if (part === "\t") return "<w:tab/>";
    if (/^[\r\n]/.test(part)) return "<w:br/>";
    return part ? `<w:t xml:space="preserve">${escapeXml(part)}</w:t>` : "";
  }).join("");
  const style = title ? '<w:rPr><w:b/><w:sz w:val="36"/></w:rPr>' : "";
  return run ? `<w:p><w:r>${style}${run}</w:r></w:p>` : "<w:p/>";
}

async function addDocument(zip: JSZip, { title, paragraphs, charts = [] }: z.infer<typeof documentContentSchema>) {
  const path = "word/document.xml";
  let body = (title ? wordParagraph(title, true) : "") + paragraphs.map((text) => wordParagraph(text)).join("");
  let overrides = contentType(path, "wordprocessingml.document.main");
  let links = "";
  const chartNs = "http://schemas.openxmlformats.org/drawingml/2006/chart";
  for (const [index, chart] of charts.entries()) {
    const id = index + 1;
    const { chartXml, workbook, workbookRelationshipId } = await nativeWordChartParts(chart);
    const chartPath = `word/charts/chart${id}.xml`;
    const workbookPath = `word/embeddings/chart${id}.xlsx`;
    zip.file(chartPath, chartXml);
    zip.file(workbookPath, workbook);
    addXml(zip, `word/charts/_rels/chart${id}.xml.rels`, `<Relationships xmlns="${packageNs}/relationships">${relationship(workbookRelationshipId, "package", `../embeddings/chart${id}.xlsx`)}</Relationships>`);
    links += relationship(`rId${id}`, "chart", `charts/chart${id}.xml`);
    overrides += contentType(chartPath, "drawingml.chart") + `<Override PartName="/${workbookPath}" ContentType="${contentTypePrefix}spreadsheetml.sheet"/>`;
    body += `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="5486400" cy="3200400"/><wp:docPr id="${id}" name="Chart ${id}"/><a:graphic><a:graphicData uri="${chartNs}"><c:chart r:id="rId${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }
  if (links) addXml(zip, "word/_rels/document.xml.rels", `<Relationships xmlns="${packageNs}/relationships">${links}</Relationships>`);
  addXml(zip, path, `<w:document xmlns:w="${wordNs}" xmlns:r="${relationshipsNs}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="${chartNs}"><w:body>${body || "<w:p/>"}</w:body></w:document>`);
  addPackageParts(zip, path, overrides);
}

function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + (n - 1) % 26) + name;
  }
  return name;
}

function spreadsheetCell(value: z.infer<typeof cellSchema>, ref: string): string {
  if (value === null) return "";
  if (typeof value === "string") {
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeSpreadsheetText(value)}</t></is></c>`;
  }
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="n"><v>${value}</v></c>`;
}

function addWorkbook(zip: JSZip, { sheets }: z.infer<typeof spreadsheetContentSchema>) {
  const path = "xl/workbook.xml";
  let overrides = contentType(path, "spreadsheetml.sheet.main");
  let relationships = "";
  let sheetList = "";
  for (const [index, { name, rows }] of sheets.entries()) {
    const id = index + 1;
    const target = `worksheets/sheet${id}.xml`;
    const sheetPath = `xl/${target}`;
    overrides += contentType(sheetPath, "spreadsheetml.worksheet");
    relationships += relationship(`rId${id}`, "worksheet", target);
    sheetList += `<sheet name="${escapeSpreadsheetText(name)}" sheetId="${id}" r:id="rId${id}"/>`;
    const data = rows.map((row, i) => {
      const number = i + 1;
      const cells = row.map((value, j) => spreadsheetCell(value, `${columnName(j)}${number}`)).join("");
      return `<row r="${number}">${cells}</row>`;
    }).join("");
    addXml(zip, sheetPath, `<worksheet xmlns="${sheetNs}"><sheetData>${data}</sheetData></worksheet>`);
  }
  addXml(zip, path, `<workbook xmlns="${sheetNs}" xmlns:r="${relationshipsNs}"><sheets>${sheetList}</sheets></workbook>`);
  addXml(zip, "xl/_rels/workbook.xml.rels", `<Relationships xmlns="${packageNs}/relationships">${relationships}</Relationships>`);
  addPackageParts(zip, path, overrides);
}

export async function renderChatOfficeFile(kind: "docx" | "xlsx", content: unknown): Promise<Buffer> {
  const zip = new JSZip();
  switch (kind) {
    case "docx":
    await addDocument(zip, documentContentSchema.parse(content));
      break;
    case "xlsx":
      addWorkbook(zip, spreadsheetContentSchema.parse(content));
      break;
    default:
      throw new Error("Unsupported chat Office file format");
  }
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
