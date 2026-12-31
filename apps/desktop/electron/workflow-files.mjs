import { open, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** 只按账号、运行和成果标识向本机服务请求已核验的路径，不接受渲染进程指定文件路径。 */
export async function resolveWorkflowResultFile(access, { scope, runId, key }, fetcher) {
  if (!access?.baseUrl || !access.hostToken) throw new Error("本机文件服务不可用");
  if (typeof scope !== "string" || typeof runId !== "string" || !/^[a-f0-9-]{36}$/.test(runId) ||
      typeof key !== "string" || !/^(main|[a-f0-9]{24})$/.test(key)) throw new Error("成果标识无效");
  const url = new URL(`${access.baseUrl}/workflow-runs/${runId}/files/${key}`);
  url.searchParams.set("scope", scope);
  url.searchParams.set("open", "1");
  const response = await fetcher(url.href, {
    headers: { "X-JuggleWork-Host-Token": access.hostToken },
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  const result = await response.json();
  if (!response.ok || typeof result.path !== "string" || !path.isAbsolute(result.path))
    throw new Error(result.message ?? result.error?.message ?? "成果文件不可用");
  return result.path;
}

/** 最多读取 1 MiB 工作流文件，以 Base64 返回原始字节供严格解析。 */
export async function readWorkflowFile(source) {
  const file = await open(source, "r");
  try {
    const buf = Buffer.alloc(1048577);
    let length = 0;
    while (length < buf.length) {
      const { bytesRead } = await file.read(buf, length, buf.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > 1048576) throw new Error("工作流文件超过 1 MiB");
    return buf.subarray(0, length).toString("base64");
  } finally {
    await file.close();
  }
}

/** 在目标目录完成写入后再替换目标，失败时清理临时文件。 */
export async function writeAtomicFile(target, data) {
  const temp = path.join(path.dirname(target), ".jw-" + randomUUID() + ".tmp");
  try {
    await writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true }).catch(() => {});
  }
}
