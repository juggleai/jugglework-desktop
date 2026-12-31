import { expect, test } from "bun:test";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OfficeEngine } from "./engine.js";
import { OfficeDocuments } from "./documents.js";
import { LocalOfficeFiles } from "./local-files.js";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";

const nativeTest =
  process.env.JUGGLEWORK_TEST_OFFICE_NATIVE === "1" ? test : test.skip;

/** 创建往返验证专用模板副本，等待内容导入完成；不提供产品新建入口。 */
async function fixture(engine: OfficeEngine, kind: "sheet" | "slide") {
  const created = await engine.tool(`create_${kind}`, {});
  const fileId = String(created.file_id);
  const query = kind === "sheet" ? "sheet_get_sheet_info" : "slide_get_info";
  try {
    const deadline = Date.now() + 15_000;
    for (;;) {
      try {
        const info = await engine.tool(query, { file_id: fileId });
        if (kind === "sheet" || info.is_open === true)
          return { fileId, path: String(created.file_path), info };
      } catch (error) {
        if (Date.now() >= deadline) throw error;
      }
      if (Date.now() >= deadline)
        throw new Error("SDK fixture did not become ready");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  } catch (error) {
    await engine.close(fileId, true);
    await rm(String(created.file_path), { force: true });
    throw error;
  }
}

nativeTest("真实 SDK：外部替换 XLSX 后干净关闭、放弃内部修改和另存关闭均保留原件", async () => {
  const root = await mkdtemp(join(tmpdir(), "jugglework-xlsx-copy-"));
  const engine = new OfficeEngine({ logDirectory: join(root, "logs") });
  const copy = join(root, "副本.xlsx");
  const files = new LocalOfficeFiles({ root: join(root, "FileAssistant") });
  const documents = new OfficeDocuments({
    engine, resolveFile: (id, key) => files.resolve(id, key), isBusy: () => false,
    onSaved: async () => { throw new Error("不能登记原件保存"); }, onModified: async () => {},
  });
  let template: string | undefined;
  try {
    const created = await fixture(engine, "sheet");
    template = created.path;
    const original = join(root, "原件.xlsx");
    await engine.tool("save_file", { file_id: created.fileId, file_path: original });
    await engine.close(created.fileId, true);
    const key = await files.register(original);
    const { workspaceId } = await files.bindingFor(key);
    const resolved = await files.resolve(workspaceId, key);
    for (const mode of ["clean", "discard", "copy"]) {
      const { documentId } = await documents.open(workspaceId, "ses-file", key);
      await engine.tool("open_file", { file_path: resolved.absolutePath, wait: true });
      const ready = await documents.get(workspaceId, documentId);
      expect(ready.state).toBe("ready");
      if (mode !== "clean") await engine.tool("sheet_add_sheet", { file_id: ready.engineFileId, name: "内部修改" });
      const external = await JSZip.loadAsync(await readFile(original));
      const workbook = await external.file("xl/workbook.xml")!.async("string");
      external.file("xl/workbook.xml", workbook.replace(/(<sheet\b[^>]*\bname=")[^"]+"/, `$1外部版本-${mode}"`));
      const bytes = await external.generateAsync({ type: "nodebuffer" });
      const staged = join(root, "外部.xlsx");
      await writeFile(staged, bytes);
      await rename(staged, original);
      if (mode === "clean") {
        expect((await documents.close(workspaceId, documentId, "save")).state).toBe("closed");
      } else {
        await expect(documents.close(workspaceId, documentId, "save")).rejects.toMatchObject({ code: "office_file_changed" });
        const result = mode === "copy" ? await documents.closeToCopy(workspaceId, documentId, ready, copy)
          : await documents.close(workspaceId, documentId, "discard", undefined, ready);
        expect(result.state).toBe("closed");
      }
      expect((await readFile(original)).equals(bytes)).toBe(true);
      expect(await external.file("xl/workbook.xml")!.async("string")).toContain(`外部版本-${mode}`);
      expect(await engine.editor(resolved.absolutePath)).toBeNull();
    }
    const zip = await JSZip.loadAsync(await readFile(copy));
    expect(await zip.file("xl/workbook.xml")!.async("string")).toContain("内部修改");
    expect(await engine.editor(copy)).toBeNull();
  } finally {
    await documents.dispose();
    if (template) await rm(template, { force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

nativeTest(
  "真实 SDK 的 XLSX 多表、跨表公式及未修改数据在编辑保存重开后保留",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "jugglework-native-xlsx-"));
    const engine = new OfficeEngine({ logDirectory: join(root, "logs") });
    const path = join(root, "多表.xlsx");
    let model: string | undefined;
    let template: string | undefined;
    try {
      const created = await fixture(engine, "sheet");
      model = created.fileId;
      template = created.path;
      const summary = (created.info.sheets as Array<{ sheet_id: string }>)[0]!
        .sheet_id;
      await engine.tool("sheet_rename_sheet", {
        file_id: model,
        sheet_id: summary,
        name: "汇总",
      });
      await engine.tool("sheet_add_sheet", { file_id: model, name: "明细" });
      const info = await engine.tool("sheet_get_sheet_info", {
        file_id: model,
      });
      const detail = (
        info.sheets as Array<{ sheet_id: string; name: string }>
      ).find((sheet) => sheet.name === "明细")!.sheet_id;
      await engine.tool("sheet_set_cell_value", {
        file_id: model,
        sheet_id: detail,
        cell: { row: 0, col: 0, value_type: "NUMBER", number_value: 10 },
      });
      await engine.tool("sheet_set_cell_value", {
        file_id: model,
        sheet_id: detail,
        cell: { row: 1, col: 0, value_type: "NUMBER", number_value: 20 },
      });
      await engine.tool("sheet_set_cell_value", {
        file_id: model,
        sheet_id: summary,
        cell: {
          row: 0,
          col: 0,
          value_type: "FORMULA",
          formula: "=SUM(明细!A1:A2)",
        },
      });
      await engine.tool("save_file", { file_id: model, file_path: path });
      await engine.close(model, true);
      model = undefined;
      await engine.tool("open_file", { file_path: path, wait: true });
      model = (await engine.editor(path))!.file_id;
      const opened = await engine.tool("sheet_get_sheet_info", {
        file_id: model,
      });
      const sheets = opened.sheets as Array<{ sheet_id: string; name: string }>;
      expect(sheets.map((sheet) => sheet.name)).toEqual(["汇总", "明细"]);
      await engine.tool("sheet_set_cell_value", {
        file_id: model,
        sheet_id: sheets[1]!.sheet_id,
        cell: { row: 0, col: 0, value_type: "NUMBER", number_value: 40 },
      });
      await engine.save(model);
      expect((await readFile(path)).subarray(0, 2).toString()).toBe("PK");
      // 标准 OOXML 读取器不接受 f 中的前导等号，不能只以 SDK 自己回读正确作为兼容证明。
      const exported = await JSZip.loadAsync(await readFile(path));
      const worksheetParts = Object.values(exported.files).filter((part) =>
        /^xl\/worksheets\/[^/]+\.xml$/.test(part.name),
      );
      const formulas: string[] = [];
      for (const part of worksheetParts) {
        const xml = new DOMParser().parseFromString(
          await part.async("string"),
          "application/xml",
        );
        formulas.push(
          ...Array.from(
            xml.getElementsByTagNameNS(
              "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
              "f",
            ),
          ).map((node) => node.textContent ?? ""),
        );
      }
      expect(formulas).toEqual(["SUM(明细!A1:A2)"]);
      await engine.close(model);
      model = undefined;
      await engine.tool("open_file", { file_path: path, wait: true });
      model = (await engine.editor(path))!.file_id;
      const reopened = await engine.tool("sheet_get_sheet_info", {
        file_id: model,
      });
      const actual = reopened.sheets as Array<{
        sheet_id: string;
        name: string;
      }>;
      expect(actual.map((sheet) => sheet.name)).toEqual(["汇总", "明细"]);
      const total = await engine.tool("sheet_get_cell_data", {
        file_id: model,
        sheet_id: actual[0]!.sheet_id,
        start_row: 0,
        start_col: 0,
        end_row: 0,
        end_col: 0,
        return_csv: false,
        include_formula: true,
      });
      expect(JSON.stringify(total)).toContain("SUM(");
      expect(JSON.stringify(total)).toContain("60");
      const rows = await engine.tool("sheet_get_cell_data", {
        file_id: model,
        sheet_id: actual[1]!.sheet_id,
        start_row: 0,
        start_col: 0,
        end_row: 1,
        end_col: 0,
        return_csv: true,
      });
      expect(rows.csv_data).toBe("40\n20");
    } finally {
      if (model) await engine.close(model, true);
      await engine.dispose();
      if (template) await rm(template, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  },
);

nativeTest(
  "真实 SDK 的 PPTX 页面及文本对象修改保存重开，未修改页面保留",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "jugglework-native-pptx-"));
    const engine = new OfficeEngine({ logDirectory: join(root, "logs") });
    const path = join(root, "页面.pptx");
    let model: string | undefined;
    let template: string | undefined;
    try {
      const created = await fixture(engine, "slide");
      model = created.fileId;
      template = created.path;
      expect(created.info.slide_count).toBe(1);
      await engine.tool("slide_add_slide", { file_id: model, index: -1 });
      await engine.tool("slide_add_text", {
        file_id: model,
        page_index: 0,
        x: 30,
        y: 30,
        w: 300,
        h: 60,
        text: "原始标题",
      });
      await engine.tool("slide_add_text", {
        file_id: model,
        page_index: 1,
        x: 30,
        y: 30,
        w: 300,
        h: 60,
        text: "保留第二页",
      });
      await engine.tool("save_file", { file_id: model, file_path: path });
      await engine.close(model, true);
      model = undefined;
      await engine.tool("open_file", { file_path: path, wait: true });
      model = (await engine.editor(path))!.file_id;
      const page = await engine.tool("slide_get_page_info", {
        file_id: model,
        page_index: 0,
      });
      const title = (page.shapes as Array<{ id: string; text?: string }>).find(
        (shape) => shape.text?.includes("原始标题"),
      )!;
      expect(title).toBeTruthy();
      await engine.tool("slide_set_text", {
        file_id: model,
        page_index: 0,
        shape_id: title.id,
        text: "修改后的标题",
      });
      await engine.save(model);
      await engine.close(model);
      model = undefined;
      await engine.tool("open_file", { file_path: path, wait: true });
      model = (await engine.editor(path))!.file_id;
      expect(
        await engine.tool("slide_get_info", { file_id: model }),
      ).toMatchObject({ is_open: true, slide_count: 2 });
      const first = await engine.tool("slide_get_page_info", {
        file_id: model,
        page_index: 0,
      });
      const second = await engine.tool("slide_get_page_info", {
        file_id: model,
        page_index: 1,
      });
      expect(JSON.stringify(first)).toContain("修改后的标题");
      expect(JSON.stringify(second)).toContain("保留第二页");
    } finally {
      if (model) await engine.close(model, true);
      await engine.dispose();
      if (template) await rm(template, { force: true });
      await rm(root, { recursive: true, force: true });
    }
  },
);
