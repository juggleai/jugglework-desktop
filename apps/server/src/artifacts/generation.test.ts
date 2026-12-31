import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { FileDeliveryService } from "./delivery.js";
import { generateArtifactFiles } from "../opencode-plugins/artifact-generate.js";
import { createOfficeArtifact } from "../opencode-plugins/office-create.js";
import JSZip from "jszip";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function harness() {
  const root = await mkdtemp(join(tmpdir(), "jugglework-generation-test-"));
  roots.push(root);
  const service = new FileDeliveryService({
    workspace: () => ({ id: "ws_1", path: root }),
    readMessages: async () => [
      {
        info: { id: "msg_assistant", role: "assistant", parentID: "msg_user" },
        parts: [],
      },
    ],
    inspect: async (_, path) => {
      const info = await stat(join(root, path)).catch(() => null);
      return info?.isFile()
        ? {
            value: path,
            name: basename(path),
            preview: "document",
            exists: true,
            size: info.size,
            updatedAt: info.mtimeMs,
          }
        : null;
    },
  });
  service.preparePrompt("ws_1", "ses_1", "run_1", { messageID: "msg_user" });
  const host = {
    prepare: (outputs: string[]) =>
      service.prepareGeneration("ws_1", "ses_1", "msg_assistant", outputs),
    complete: async (generationId: string, exitCode: number | null) => {
      const data = await service.completeGeneration(
        "ws_1",
        "ses_1",
        generationId,
        exitCode,
      );
      const targets = data.turns[0]!.targets.filter(
        (target) =>
          target.key === generationId ||
          target.key.startsWith(`${generationId}:`),
      );
      return {
        ok:
          data.files.length > 0 &&
          targets.every((target) => target.status === "ready"),
        files: data.files,
        targets,
      };
    },
  };
  return { root, service, host };
}

test("真实静默进程无需打印或追加注册，宿主自动收集中文文件并保存原始轮次", async () => {
  const { root, service, host } = await harness();
  const permissions: unknown[] = [];
  const result = (await generateArtifactFiles(
    {
      program: process.execPath,
      args: [
        "-e",
        'require("node:fs").writeFileSync("静默 报告.docx", "saved");',
      ],
    },
    {
      ask: async (request) => {
        permissions.push(request);
      },
    },
    host,
  )) as { ok: boolean; output: string; generationId: string };
  expect(result).toMatchObject({ ok: true, output: "" });
  expect(permissions).toMatchObject([{ permission: "bash", always: [] }]);
  expect(
    (await service.completeGeneration("ws_1", "ses_1", result.generationId, 0))
      .turns[0]?.items,
  ).toHaveLength(1);
  await service.finishRun("ws_1", "ses_1", "run_1");
  const data = await service.list("ws_1", "ses_1");
  expect(data.turns[0]).toMatchObject({
    turnId: "msg_user",
    runIds: ["run_1"],
    status: "ready",
  });
  expect(data.turns[0]?.items[0]?.snapshot).toMatchObject({
    name: "静默 报告.docx",
    sizeBytes: 5,
  });
  expect(await readFile(join(root, data.files[0]!.relativePath), "utf8")).toBe(
    "saved",
  );
});

test("声明生成目录内的相对输出不会重复登记为缺失文件", async () => {
  const { service, host } = await harness();
  const result = (await generateArtifactFiles(
    {
      program: process.execPath,
      args: ["-e", 'require("node:fs").writeFileSync("报告.docx", "saved");'],
      outputs: ["./报告.docx"],
    },
    { ask: async () => {} },
    host,
  )) as {
    ok: boolean;
    generationId: string;
    delivery: { files: unknown[]; targets: Array<{ path?: string; status: string }> };
  };

  expect(result.ok).toBe(true);
  expect(result.delivery.files).toHaveLength(1);
  expect(result.delivery.targets).toHaveLength(2);
  expect(result.delivery.targets.every((target) => target.status === "ready")).toBe(true);
  expect(result.delivery.targets.filter((target) => target.path === "./报告.docx")).toHaveLength(0);
  expect((await service.list("ws_1", "ses_1")).turns[0]?.items).toHaveLength(1);
});

test("内置演示文稿别名不依赖 PATH 中的 node，并且只能执行宿主固定脚本", async () => {
  const { service, host } = await harness();
  const previous = {
    path: process.env.PATH,
    runtime: process.env.JUGGLEWORK_NODE_RUNTIME,
    generator: process.env.JUGGLEWORK_PRESENTATION_GENERATOR,
  };
  const generator = join(
    import.meta.dir,
    "../../../desktop/resources/skills/public-skills/presentation-generator/generate-presentation.mjs",
  );
  try {
    process.env.PATH = "";
    process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
    process.env.JUGGLEWORK_PRESENTATION_GENERATOR = generator;
    const specification = JSON.stringify({
      version: 1,
      template: "minimal",
      outputName: "alias.pptx",
      slides: [{ title: "Bundled runtime" }],
    });
    const result = (await generateArtifactFiles(
      {
        program: "jugglework:presentation-generator",
        args: ["--spec-json", specification, "--output", "alias.pptx"],
        outputs: ["alias.pptx"],
      },
      { ask: async () => {} },
      host,
    )) as { ok: boolean; generationId: string };
    expect(result.ok).toBe(true);
    expect((await service.list("ws_1", "ses_1")).files[0]?.name).toBe("alias.pptx");
  } finally {
    if (previous.path === undefined) delete process.env.PATH;
    else process.env.PATH = previous.path;
    if (previous.runtime === undefined) delete process.env.JUGGLEWORK_NODE_RUNTIME;
    else process.env.JUGGLEWORK_NODE_RUNTIME = previous.runtime;
    if (previous.generator === undefined) delete process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
    else process.env.JUGGLEWORK_PRESENTATION_GENERATOR = previous.generator;
  }
});

test("公开页面别名严格限制参数，采集器拒绝非公网地址且不登记产物", async () => {
  const { root, service, host } = await harness();
  const previousSkill = process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR;
  const { JUGGLEWORK_NODE_RUNTIME: runtime, JUGGLEWORK_WEB_CLONE_COLLECTOR: collector } = process.env;
  const ask = async () => {};
  const input = { program: "jugglework:web-clone-collect", args: ["--url", "https://127.0.0.1/"], outputs: ["website-evidence.json"] };
  try {
    process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
    process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR = join(import.meta.dir, "../../../desktop/electron/web-clone-collector.mjs");
    await expect(generateArtifactFiles({ ...input, outputs: ["wrong.json"] }, { ask }, host)).rejects.toThrow("参数无效");
    await expect(generateArtifactFiles({ ...input, args: ["--url", "https://example.com/?token=sample"] }, { ask }, host)).rejects.toThrow("参数无效");
    process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR = root;
    await expect(generateArtifactFiles(input, { ask }, host)).rejects.toThrow("插件未安装");
    await writeFile(join(root, ".jugglework-managed-skill.json"), JSON.stringify({ owner: "jugglework-desktop:plugin:web-clone" }));
    await writeFile(join(root, "SKILL.md"), "fixture");
    await expect(generateArtifactFiles(input, { ask }, host)).resolves.toMatchObject({ ok: false, exitCode: 1 });
    expect((await service.list("ws_1", "ses_1")).files).toEqual([]);
  } finally {
    if (previousSkill === undefined) delete process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR;
    else process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR = previousSkill;
    if (runtime === undefined) delete process.env.JUGGLEWORK_NODE_RUNTIME;
    else process.env.JUGGLEWORK_NODE_RUNTIME = runtime;
    if (collector === undefined) delete process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR;
    else process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR = collector;
  }
});

test("仅 SPA 空壳退出码进入宿主渲染并登记结构化证据", async () => {
  const { host } = await harness();
  const fixture = await mkdtemp(join(tmpdir(), "jugglework-web-clone-fixture-"));
  roots.push(fixture);
  const directory = join(fixture, "electron");
  const script = join(directory, "web-clone-collector.mjs");
  await mkdir(directory);
  const previousSkill = process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR;
  const previous = { runtime: process.env.JUGGLEWORK_NODE_RUNTIME, collector: process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR };
  const input = { program: "jugglework:web-clone-collect", args: ["--url", "https://example.com/home"], outputs: ["website-evidence.json"] };
  let calls = 0;
  const renderWebClone = async (url: string) => {
    calls++;
    expect(url).toBe(input.args[1]);
    return { kind: "public-rendered-layout", title: "Synthetic fixture" };
  };
  try {
    process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
    process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR = script;
    process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR = directory;
    await writeFile(join(directory, ".jugglework-managed-skill.json"), JSON.stringify({ owner: "jugglework-desktop:plugin:web-clone" }));
    await writeFile(join(directory, "SKILL.md"), "fixture");
    await writeFile(script, "process.exitCode = 1;");
    await expect(generateArtifactFiles(input, { ask: async () => {} }, { ...host, renderWebClone })).resolves.toMatchObject({ ok: false, exitCode: 1 });
    expect(calls).toBe(0);
    await writeFile(script, "process.exitCode = 42;");
    await expect(generateArtifactFiles(input, { ask: async () => {} }, { ...host, renderWebClone })).resolves.toMatchObject({ ok: true, exitCode: 0, output: "已完成隔离浏览器渲染采集" });
    expect(calls).toBe(1);
  } finally {
    if (previousSkill === undefined) delete process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR;
    else process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR = previousSkill;
    if (previous.runtime === undefined) delete process.env.JUGGLEWORK_NODE_RUNTIME;
    else process.env.JUGGLEWORK_NODE_RUNTIME = previous.runtime;
    if (previous.collector === undefined) delete process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR;
    else process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR = previous.collector;
  }
});

test("内置演示文稿别名拒绝非受信任生成器路径", async () => {
  const { host } = await harness();
  const previousRuntime = process.env.JUGGLEWORK_NODE_RUNTIME;
  const previousGenerator = process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
  try {
    process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
    process.env.JUGGLEWORK_PRESENTATION_GENERATOR = import.meta.filename;
    await expect(generateArtifactFiles(
      { program: "jugglework:presentation-generator", args: [] },
      { ask: async () => {} },
      host,
    )).rejects.toThrow("路径无效");
  } finally {
    if (previousRuntime === undefined) delete process.env.JUGGLEWORK_NODE_RUNTIME;
    else process.env.JUGGLEWORK_NODE_RUNTIME = previousRuntime;
    if (previousGenerator === undefined) delete process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
    else process.env.JUGGLEWORK_PRESENTATION_GENERATOR = previousGenerator;
  }
});

test("专用 Office 创建工具通过同一交付流程产出三种可编辑文件", async () => {
  const previousRuntime = process.env.JUGGLEWORK_NODE_RUNTIME;
  const previousGenerator = process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
  const { root, service, host } = await harness();
  try {
    process.env.JUGGLEWORK_NODE_RUNTIME = process.execPath;
    process.env.JUGGLEWORK_PRESENTATION_GENERATOR = join(import.meta.dir, "../../../desktop/resources/skills/public-skills/presentation-generator/generate-presentation.mjs");
    for (const [kind, content, part] of [
      ["docx", { paragraphs: ["Test report"] }, "word/document.xml"],
      ["xlsx", { sheets: [{ name: "Budget", rows: [["Revenue", 300]] }] }, "xl/worksheets/sheet1.xml"],
      ["pptx", { template: "minimal", slides: [{ title: "Test deck" }] }, "ppt/slides/slide1.xml"],
    ] as const) {
      const name = `office.${kind}`;
      await expect(createOfficeArtifact(kind, { outputName: name, content }, { ask: async () => {} }, host)).resolves.toMatchObject({ ok: true });
      const file = (await service.list("ws_1", "ses_1")).files.find(file => file.name === name)!;
      const archive = await JSZip.loadAsync(await readFile(join(root, file.relativePath)));
      expect(await archive.file(part)?.async("string")).toContain(kind === "xlsx" ? "Revenue" : kind === "docx" ? "Test report" : "Test deck");
    }
  } finally {
    if (previousRuntime === undefined) delete process.env.JUGGLEWORK_NODE_RUNTIME;
    else process.env.JUGGLEWORK_NODE_RUNTIME = previousRuntime;
    if (previousGenerator === undefined) delete process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
    else process.env.JUGGLEWORK_PRESENTATION_GENERATOR = previousGenerator;
  }
});

test("专用 Office 工具拒绝越界文件名和未经许可的创建，不登记残留文件", async () => {
  const { service, host } = await harness();
  const content = { paragraphs: ["test"] };
  await expect(createOfficeArtifact("docx", { outputName: "../bad.docx", content }, { ask: async () => {} }, host)).rejects.toThrow();
  await expect(createOfficeArtifact("docx", { outputName: "blocked.docx", content }, { ask: async () => { throw new Error("denied"); } }, host)).rejects.toThrow("denied");
  expect((await service.list("ws_1", "ses_1")).files).toEqual([]);
});

test("原生图表在 PPTX 和 DOCX 中都有可编辑的内嵌工作簿", async () => {
  const { root, service, host } = await harness();
  const types = ["column", "bar", "line", "area", "pie", "doughnut"];
  const charts = types.map(type => ({ type, categories: ["男生", "女生"], series: [{ name: "人数", values: [51, 49] }] }));
  for (const kind of ["pptx", "docx"] as const) {
    const outputName = `native.${kind}`;
    const content = kind === "pptx" ? { slides: charts.map(chart => ({ title: chart.type, chart })) } : { paragraphs: ["Native charts"], charts };
    expect(await createOfficeArtifact(kind, { outputName, content }, { ask: async () => {} }, host)).toMatchObject({ ok: true });
    const file = (await service.list("ws_1", "ses_1")).files.find(file => file.name === outputName)!;
    const zip = await JSZip.loadAsync(await readFile(join(root, file.relativePath)));
    const base = kind === "pptx" ? "ppt" : "word";
    for (const [index, type] of types.entries()) {
      const n = index + 1;
      const drawing = await zip.file(kind === "pptx" ? `ppt/slides/slide${n}.xml` : "word/document.xml")!.async("string");
      expect(drawing).toContain("<c:chart ");
      expect(drawing).not.toContain("<p:pic>");
      const xml = await zip.file(`${base}/charts/chart${n}.xml`)!.async("string");
      expect(xml).toContain(`<c:${type === "column" ? "bar" : type}Chart>`);
      if (type === "column" || type === "bar") expect(xml).toContain(`<c:barDir val="${type === "column" ? "col" : "bar"}"`);
      expect(xml).toContain("<c:externalData ");
      const rel = await zip.file(`${base}/charts/_rels/chart${n}.xml.rels`)!.async("string");
      expect(rel).not.toContain("TargetMode=");
      const target = /Target="(?:\.\.\/|\/ppt\/)(embeddings\/[^"/]+\.xlsx)"/.exec(rel)?.[1];
      const xlsx = await JSZip.loadAsync(await zip.file(`${base}/${target}`)!.async("nodebuffer"));
      const values = await xlsx.file("xl/worksheets/sheet1.xml")!.async("string");
      expect(values).toContain("<v>51</v>");
      expect(values).toContain("<v>49</v>");
    }
  }
});

test("不支持的图表类型和无效数据不会生成或交付替代文件", async () => {
  const { service, host } = await harness();
  const chart = { type: "scatter", categories: ["A", "B"], series: [{ name: "S", values: [1, 2] }] };
  const permission = { ask: async () => { throw new Error("must reject before permission"); } };
  await expect(createOfficeArtifact("pptx", { outputName: "bad.pptx", content: { slides: [{ title: "Chart", chart }] } }, permission, host)).rejects.toThrow("Invalid option");
  await expect(createOfficeArtifact("docx", { outputName: "bad.docx", content: { paragraphs: [], charts: [{ ...chart, type: "column", categories: ["A"] }] } }, permission, host)).rejects.toThrow("exactly one value");
  expect((await service.list("ws_1", "ses_1")).files).toEqual([]);
});

test("PPTX 专用生成器缺失时失败且不交付文件", async () => {
  const { service, host } = await harness();
  const previous = process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
  try {
    delete process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
    await expect(createOfficeArtifact("pptx", { outputName: "missing.pptx", content: { slides: [{ title: "Missing" }] } }, { ask: async () => {} }, host)).rejects.toThrow();
    expect((await service.list("ws_1", "ses_1")).files).toEqual([]);
  } finally {
    if (previous === undefined) delete process.env.JUGGLEWORK_PRESENTATION_GENERATOR;
    else process.env.JUGGLEWORK_PRESENTATION_GENERATOR = previous;
  }
});

test("生成目录之外的声明输出仍作为独立路径校验", async () => {
  const { host } = await harness();
  const result = (await generateArtifactFiles(
    {
      program: process.execPath,
      args: ["-e", 'require("node:fs").writeFileSync("报告.docx", "saved");'],
      outputs: ["artifacts/final/报告.docx"],
    },
    { ask: async () => {} },
    host,
  )) as {
    ok: boolean;
    delivery: { files: unknown[]; targets: Array<{ path?: string; status: string }> };
  };

  expect(result.ok).toBe(false);
  expect(result.delivery.files).toHaveLength(1);
  expect(result.delivery.targets).toContainEqual(expect.objectContaining({
    path: "artifacts/final/报告.docx",
    status: "failed",
  }));
});

test("拒绝权限或缺少权限上下文时，不分配目录、不执行程序", async () => {
  let allocated = false;
  const host = {
    prepare: async () => {
      allocated = true;
      throw new Error("must not run");
    },
    complete: async () => ({ ok: false, files: [] }),
  };
  const input = {
    program: process.execPath,
    args: ["-e", 'throw new Error("should not execute")'],
  };
  await expect(
    generateArtifactFiles(
      input,
      {
        ask: async () => {
          throw new Error("denied");
        },
      },
      host,
    ),
  ).rejects.toThrow("denied");
  await expect(
    generateArtifactFiles(
      input,
      {} as Parameters<typeof generateArtifactFiles>[1],
      host,
    ),
  ).rejects.toThrow("权限上下文");
  expect(allocated).toBe(false);
});

test("失败进程的残留和重启前未确认退出的结果均不发布，不自动重跑", async () => {
  const { service, host } = await harness();
  const result = (await generateArtifactFiles(
    {
      program: process.execPath,
      args: [
        "-e",
        'require("node:fs").writeFileSync("残留.docx", "partial");process.exit(1);',
      ],
    },
    { ask: async () => {} },
    host,
  )) as { ok: boolean; generationId: string };
  expect(result.ok).toBe(false);
  await service.finishRun("ws_1", "ses_1", "run_1");
  const data = await service.retry("ws_1", "ses_1", "msg_user");
  expect(data.files).toHaveLength(0);
  expect(data.turns[0]).toMatchObject({ status: "failed", items: [] });
  expect(data.turns[0]?.targets[0]).toMatchObject({
    status: "failed",
    retryable: false,
  });
  const other = await harness();
  await other.service.prepareGeneration("ws_1", "ses_1", "msg_assistant", []);
  expect(
    (await other.service.synchronize("ws_1", "ses_1", true)).turns[0],
  ).toMatchObject({ status: "failed", items: [] });
});

test("零输出不能伪报成功，完成回调重放不发布失败残留", async () => {
  const { service, host } = await harness();
  const result = (await generateArtifactFiles(
    { program: process.execPath, args: ["-e", ""] },
    { ask: async () => {} },
    host,
  )) as { ok: boolean; generationId: string };
  expect(result.ok).toBe(false);
  expect(
    (await service.completeGeneration("ws_1", "ses_1", result.generationId, 0))
      .files,
  ).toHaveLength(0);
});
