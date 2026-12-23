import { expect, test } from "bun:test";
import { DOMParser } from "@xmldom/xmldom";
import JSZip from "jszip";
import {
  documentContentSchema,
  renderChatOfficeFile,
  spreadsheetContentSchema,
} from "./chat-office-generator.js";

const wordNs = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const sheetNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relNs = "http://schemas.openxmlformats.org/package/2006/relationships";
const officeRelNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const typeNs = "http://schemas.openxmlformats.org/package/2006/content-types";

async function readXml(zip: JSZip, part: string) {
  const fail = (message: string) => { throw new Error(`${part}: ${message}`); };
  return new DOMParser({ errorHandler: { warning: fail, error: fail, fatalError: fail } })
    .parseFromString(await zip.file(part)!.async("string"), "application/xml");
}

test("DOCX packages escaped title, paragraph text, tabs and line breaks", async () => {
  const title = `计划 & <Q1> "草案" 🚀`;
  const firstLine = "  Keep & <this> ";
  const bytes = await renderChatOfficeFile("docx", {
    title,
    paragraphs: [`${firstLine}\tthen\r\nnext`, ""],
  });
  expect(Buffer.isBuffer(bytes)).toBe(true);
  const zip = await JSZip.loadAsync(bytes);
  const types = await readXml(zip, "[Content_Types].xml");
  const override = types.getElementsByTagNameNS(typeNs, "Override").item(0)!;
  expect(override.getAttribute("PartName")).toBe("/word/document.xml");
  expect(override.getAttribute("ContentType")).toBe(
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  );
  const rootRels = await readXml(zip, "_rels/.rels");
  const rootRel = rootRels.getElementsByTagNameNS(relNs, "Relationship").item(0)!;
  expect(rootRel.getAttribute("Type")).toBe(`${officeRelNs}/officeDocument`);
  expect(rootRel.getAttribute("Target")).toBe("word/document.xml");

  const xml = await readXml(zip, "word/document.xml");
  expect(xml.documentElement?.namespaceURI).toBe(wordNs);
  expect(xml.getElementsByTagNameNS(wordNs, "p").length).toBe(3);
  expect(xml.getElementsByTagNameNS(wordNs, "tab").length).toBe(1);
  expect(xml.getElementsByTagNameNS(wordNs, "br").length).toBe(1);
  const texts = Array.from(xml.getElementsByTagNameNS(wordNs, "t"));
  expect(texts.map((el) => el.textContent)).toEqual([title, firstLine, "then", "next"]);
  expect(texts.every((el) => el.getAttribute("xml:space") === "preserve")).toBe(true);
});

test("XLSX resolves multiple worksheets and writes only typed, inert cell data", async () => {
  const name = `财务 & <Q1> "草案"`;
  const formula = '=HYPERLINK("https://example.com/", "Open")';
  const url = "https://example.com/?x=1&y=2";
  const bytes = await renderChatOfficeFile("xlsx", {
    sheets: [
      { name, rows: [[formula, null, -12.5, false, true, url, "  <&>\r\n_x0041_  ", ""], [], [...Array(26).fill(null), 0]] },
      { name: "Empty", rows: [] },
    ],
  });
  expect(Buffer.isBuffer(bytes)).toBe(true);
  const zip = await JSZip.loadAsync(bytes);
  const types = await readXml(zip, "[Content_Types].xml");
  expect(Array.from(types.getElementsByTagNameNS(typeNs, "Override")).map((el) => [
    el.getAttribute("PartName"), el.getAttribute("ContentType"),
  ])).toEqual([
    ["/xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"],
    ["/xl/worksheets/sheet1.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"],
    ["/xl/worksheets/sheet2.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"],
  ]);
  const rootRels = await readXml(zip, "_rels/.rels");
  expect(rootRels.getElementsByTagNameNS(relNs, "Relationship").item(0)?.getAttribute("Target")).toBe("xl/workbook.xml");
  const workbook = await readXml(zip, "xl/workbook.xml");
  const sheets = Array.from(workbook.getElementsByTagNameNS(sheetNs, "sheet"));
  expect(sheets.map((el) => el.getAttribute("name"))).toEqual([name, "Empty"]);
  const workbookRels = await readXml(zip, "xl/_rels/workbook.xml.rels");
  const rels = Array.from(workbookRels.getElementsByTagNameNS(relNs, "Relationship"));
  expect(rels).toHaveLength(2);
  const worksheetParts = sheets.map((el) => {
    const rel = rels.find((item) => item.getAttribute("Id") === el.getAttributeNS(officeRelNs, "id"))!;
    expect(rel.getAttribute("Type")).toBe(`${officeRelNs}/worksheet`);
    expect(rel.hasAttribute("TargetMode")).toBe(false);
    return `xl/${rel.getAttribute("Target")}`;
  });
  const xml = await readXml(zip, worksheetParts[0]!);
  expect(Array.from(xml.getElementsByTagNameNS(sheetNs, "c")).map((cell) => [
    cell.getAttribute("r"), cell.getAttribute("t"), cell.textContent,
  ])).toEqual([
    ["A1", "inlineStr", formula],
    ["C1", "n", "-12.5"],
    ["D1", "b", "0"],
    ["E1", "b", "1"],
    ["F1", "inlineStr", url],
    ["G1", "inlineStr", "  <&>\r\n_x005F_x0041_  "],
    ["H1", "inlineStr", ""],
    ["AA3", "n", "0"],
  ]);
  expect(xml.getElementsByTagNameNS(sheetNs, "f").length).toBe(0);
  expect(xml.getElementsByTagNameNS(sheetNs, "hyperlink").length).toBe(0);
  expect(Object.keys(zip.files).filter((part) => part.endsWith(".rels")).sort()).toEqual([
    "_rels/.rels", "xl/_rels/workbook.xml.rels",
  ]);
  const emptySheet = await readXml(zip, worksheetParts[1]!);
  expect(emptySheet.getElementsByTagNameNS(sheetNs, "sheetData").length).toBe(1);
  expect(emptySheet.getElementsByTagNameNS(sheetNs, "row").length).toBe(0);
});

test("document schema validates its exact data shape, XML characters and size", async () => {
  expect(documentContentSchema.safeParse({ paragraphs: [] }).success).toBe(true);
  for (const content of [
    { paragraphs: [], html: "<p>raw</p>" },
    { title: " ", paragraphs: [] },
    { title: "x".repeat(201), paragraphs: [] },
    { paragraphs: ["x".repeat(4_001)] },
    { paragraphs: Array(201).fill("") },
    { paragraphs: [{ text: "not a string" }] },
    { paragraphs: ["bad\0text"] },
    { paragraphs: ["\uD800"] },
  ]) {
    expect(documentContentSchema.safeParse(content).success).toBe(false);
  }
  await expect(renderChatOfficeFile("docx", { sheets: [] })).rejects.toThrow();
});

test("workbook schema rejects invalid shapes, names, values and size", async () => {
  const sheet = { name: "Data", rows: [[null, 1, true, ""]] };
  expect(spreadsheetContentSchema.safeParse({ sheets: [sheet] }).success).toBe(true);
  for (const content of [
    { sheets: [], externalLinks: [] },
    { sheets: [] },
    { sheets: [sheet, { ...sheet, name: "data" }] },
    { sheets: Array.from({ length: 17 }, (_, i) => ({ ...sheet, name: `Data${i}` })) },
    { sheets: [{ ...sheet, links: [] }] },
    { sheets: [{ ...sheet, name: "Bad/Name" }] },
    { sheets: [{ ...sheet, name: "x".repeat(32) }] },
    { sheets: [{ ...sheet, rows: Array(2_001).fill([]) }] },
    { sheets: [{ ...sheet, rows: [Array(129).fill(null)] }] },
    { sheets: [{ ...sheet, rows: [true] }] },
    { sheets: [{ ...sheet, rows: Array(400).fill(Array(128).fill(null)) }] },
    { sheets: [{ ...sheet, rows: [Array(31).fill("x".repeat(32_767))] }] },
  ]) {
    expect(spreadsheetContentSchema.safeParse(content).success).toBe(false);
  }
  for (const value of [{ formula: "SUM(A1)" }, { hyperlink: "https://example.com" },
    undefined, Infinity, NaN, "\u0001", "x".repeat(32_768)]) {
    expect(spreadsheetContentSchema.safeParse({ sheets: [{ ...sheet, rows: [[value]] }] }).success).toBe(false);
  }
  await expect(renderChatOfficeFile("xlsx", { paragraphs: [] })).rejects.toThrow();
});
