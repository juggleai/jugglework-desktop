import { spawn } from "node:child_process";
import { realpath, stat, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const PRESENTATION_GENERATOR_ALIAS = "jugglework:presentation-generator";
const PUBLIC_PAGE_COLLECTOR_ALIAS = "jugglework:web-clone-collect";

async function resolveProgram(input: GenerationInput): Promise<{
  program: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}> {
  const isCollector = input.program === PUBLIC_PAGE_COLLECTOR_ALIAS;
  if (!isCollector && input.program !== PRESENTATION_GENERATOR_ALIAS)
    return { program: input.program, args: input.args, env: process.env };

  if (isCollector && (input.args.length !== 2 || input.args[0] !== "--url" ||
      !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~/-]*)?$/i.test(input.args[1] ?? "") ||
      input.args[1].length > 2048 || input.outputs?.length !== 1 || input.outputs[0] !== "website-evidence.json")) {
    throw new Error("公开页面采集参数无效");
  }

  if (isCollector) {
    const directory = process.env.JUGGLEWORK_WEB_CLONE_SKILL_DIR ?? "";
    const installed = isAbsolute(directory) && await Promise.all([
      readFile(join(directory, ".jugglework-managed-skill.json"), "utf8"),
      stat(join(directory, "SKILL.md")),
    ]).then(([marker, skill]) => skill.isFile() && JSON.parse(marker).owner === "jugglework-desktop:plugin:web-clone").catch(() => false);
    if (!installed) throw new Error("网站复刻插件未安装");
  }

  const runtime = process.env.JUGGLEWORK_NODE_RUNTIME?.trim() ?? "";
  const configuredGenerator = (isCollector ? process.env.JUGGLEWORK_WEB_CLONE_COLLECTOR : process.env.JUGGLEWORK_PRESENTATION_GENERATOR)?.trim() ?? "";
  const label = isCollector ? "JuggleWork 公开页面采集器" : "JuggleWork 演示文稿生成器";
  if (!isAbsolute(runtime) || !isAbsolute(configuredGenerator))
    throw new Error(`${label}未随当前桌面运行时配置`);
  const [runtimePath, generatorPath] = await Promise.all([
    realpath(runtime),
    realpath(configuredGenerator),
  ]);
  const [runtimeInfo, generatorInfo] = await Promise.all([
    stat(runtimePath),
    stat(generatorPath),
  ]);
  if (!runtimeInfo.isFile() || !generatorInfo.isFile())
    throw new Error(`${label}资源不完整`);
  const suffixes = isCollector ? ["/electron/web-clone-collector.mjs", "/host-tools/web-clone-collector.mjs"] : ["/presentation-generator/generate-presentation.mjs"];
  if (!suffixes.some(suffix => generatorPath.replaceAll("\\", "/").endsWith(suffix)))
    throw new Error(`${label}路径无效`);

  return {
    program: runtimePath,
    args: [generatorPath, ...input.args],
    // Electron is the bundled Node runtime in Desktop packages. This flag makes
    // the executable run the trusted script instead of launching another app.
    env: isCollector
      ? { ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}), ELECTRON_RUN_AS_NODE: "1" }
      : { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  };
}

interface GenerationInput {
  program: string;
  args: string[];
  outputs?: string[];
  timeoutMs?: number;
}
interface GenerationContext {
  abort?: AbortSignal;
  ask: (input: {
    permission: string;
    patterns: string[];
    always: string[];
    metadata: Record<string, unknown>;
  }) => Promise<void>;
}
interface GenerationHost {
  renderWebClone?: (url: string, signal: AbortSignal) => Promise<unknown>;
  prepare: (
    outputs: string[],
  ) => Promise<{ generationId: string; outputDirectory: string }>;
  complete: (
    generationId: string,
    exitCode: number | null,
  ) => Promise<{ ok: boolean; files: unknown[]; targets?: unknown[] }>;
}

/**
 * 执行受控文件生成，使用引擎现有 bash 权限请求及取消信号。
 * @param input 可执行程序、参数和可选工作区输出路径，程序在专用交付目录运行
 * @param context 当前工具的真实权限上下文，缺少 ask 时拒绝执行
 * @param host 宿主的分配及完成接口；宿主自行枚举结果，不依赖 stdout
 */
export async function generateArtifactFiles(
  input: GenerationInput,
  context: GenerationContext,
  host: GenerationHost,
): Promise<unknown> {
  if (typeof context?.ask !== "function")
    throw new Error("当前引擎缺少执行权限上下文，无法生成文件");
  const resolved = await resolveProgram(input);
  const command = [input.program, ...input.args].join(" ");
  await context.ask({
    permission: "bash",
    patterns: [command],
    always: [],
    metadata: { command, description: "生成交付文件" },
  });
  const allocation = await host.prepare(input.outputs ?? []);
  const temporary = await mkdtemp(join(tmpdir(), "jugglework-generation-"));
  let exitCode: number | null = null;
  let output = "";
  try {
    const signal = AbortSignal.any([
      ...(context.abort ? [context.abort] : []),
      AbortSignal.timeout(input.timeoutMs ?? 120_000),
    ]);
    exitCode = await new Promise<number | null>((resolve) => {
      // TIPS: 不拼接 Shell，参数原样传递；脚本和缓存应写独立临时目录，专用目录只存交付物。
      const child = spawn(resolved.program, resolved.args, {
        cwd: allocation.outputDirectory,
        signal,
        windowsHide: true,
        env: {
          ...resolved.env,
          JUGGLEWORK_ARTIFACT_DIR: allocation.outputDirectory,
          TMPDIR: temporary,
          TEMP: temporary,
          TMP: temporary,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const append = (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(-64_000);
      };
      child.stdout.on("data", append);
      child.stderr.on("data", append);
      child.once("error", (error) => {
        output = `${output}\n${error.message}`;
      });
      child.once("close", resolve);
    });
    if (input.program === PUBLIC_PAGE_COLLECTOR_ALIAS && exitCode === 42 && host.renderWebClone) {
      exitCode = 1;
      try {
        signal.throwIfAborted();
        const evidence = await host.renderWebClone(input.args[1], signal);
        signal.throwIfAborted();
        await writeFile(join(allocation.outputDirectory, "website-evidence.json"), JSON.stringify(evidence, null, 2) + "\n", { flag: "wx", mode: 0o600 });
        output = "已完成隔离浏览器渲染采集";
        exitCode = 0;
      } catch (error) {
        output += `\n${error instanceof Error ? error.message : "渲染采集失败"}`;
      }
    }
  } catch (error) {
    output = `${output}\n${error instanceof Error ? error.message : "生成失败"}`;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  const delivery = await host.complete(allocation.generationId, exitCode);
  return {
    ok: exitCode === 0 && delivery.ok,
    generationId: allocation.generationId,
    exitCode,
    output,
    delivery,
  };
}
