import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

/** Qualification only: do not point a JuggleWork workspace at this runtime
 * until the v2 session and required-plugin adapters are available. */
export const OPENCODE_V2_CANDIDATE_VERSION = "2.5.0";

export type ManagedOpencodeServer = {
  url: string;
  username: string;
  password: string;
  pid: number | null;
  execution: OpencodeExecutionSnapshot;
  isAlive: () => boolean;
  close: () => Promise<void>;
};

export type OpencodeExecutionEnvEntry = {
  name: string;
  value: string;
  redacted: boolean;
};

export type OpencodeExecutionSnapshot = {
  command: string;
  args: string[];
  cwd: string;
  env: OpencodeExecutionEnvEntry[];
};

const SECRET_ENV_PATTERN = /(TOKEN|PASSWORD|USERNAME|AUTH|SECRET|KEY|CREDENTIAL)/i;

function randomSecret(): string {
  return randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
}

async function findFreePortOnce(hostname: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, hostname, () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === "object") resolve(address.port);
        else reject(new Error("Failed to resolve free port"));
      });
    });
  });
}

async function findFreePort(hostname: string, excludedPorts: number[] = []): Promise<number> {
  const excluded = new Set(
    excludedPorts.filter((port) => Number.isInteger(port) && port > 0 && port <= 65535),
  );
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await findFreePortOnce(hostname);
    if (!excluded.has(port)) return port;
  }
  throw new Error("Failed to resolve free port outside the excluded set");
}

export async function createManagedOpencodeServer(options: {
  bin?: string;
  cwd: string;
  hostname?: string;
  port?: number;
  excludedPorts?: number[];
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  candidate?: { version: typeof OPENCODE_V2_CANDIDATE_VERSION; config?: Record<string, unknown> };
}): Promise<ManagedOpencodeServer> {
  const candidate = options.candidate;
  const hostname = options.hostname ?? "127.0.0.1";
  const command = options.bin?.trim() || "opencode";
  if (candidate && (candidate.version !== OPENCODE_V2_CANDIDATE_VERSION || !isAbsolute(command) ||
    hostname !== "127.0.0.1" || options.env !== undefined)) {
    throw new Error("OpenCode v2 qualification requires the pinned version, an absolute binary path, loopback, and isolated environment.");
  }
  const port = options.port ?? await findFreePort(hostname, options.excludedPorts);
  const username = candidate ? "opencode" : randomSecret();
  const password = randomSecret();
  const args = ["serve", "--hostname", hostname, "--port", String(port), ...(candidate ? [] : ["--cors", "*"])];
  let configContent: string | undefined;
  if (candidate) {
    // Qualification only. Do not accept agent, plugin, MCP, or permission
    // settings through this entry point; those need the host approval adapter.
    const allowed = new Set(["model", "small_model", "enabled_providers", "provider"]);
    const config = candidate.config ?? {};
    if (Object.keys(config).some((key) => !allowed.has(key))) {
      throw new Error("OpenCode v2 qualification only accepts provider and model configuration.");
    }
    configContent = JSON.stringify({ ...config, permission: { "*": "deny" },
      policies: [{ action: "tool.use", resource: "*", effect: "deny" }],
    });
  }
  const stateDir = candidate ? await mkdtemp(join(tmpdir(), "jugglework-opencode-v2-")) : undefined;
  const removeCandidateState = async () => {
    if (stateDir) await rm(stateDir, { recursive: true, force: true });
  };
  if (stateDir) {
    try {
      await mkdir(join(stateDir, "tmp"));
    } catch (error) {
      await removeCandidateState();
      throw error;
    }
  }
  const overrides = stateDir ? {
    HOME: stateDir,
    USERPROFILE: stateDir,
    APPDATA: join(stateDir, "config"),
    LOCALAPPDATA: join(stateDir, "data"),
    TMPDIR: join(stateDir, "tmp"),
    TEMP: join(stateDir, "tmp"),
    TMP: join(stateDir, "tmp"),
    XDG_CONFIG_HOME: join(stateDir, "config"),
    XDG_DATA_HOME: join(stateDir, "data"),
    XDG_CACHE_HOME: join(stateDir, "cache"),
    XDG_STATE_HOME: join(stateDir, "state"),
    OPENCODE_DB: join(stateDir, "candidate.db"),
    OPENCODE_PASSWORD: password,
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    OPENCODE_CONFIG_CONTENT: configContent,
  } : {
    ...(options.env ?? {}),
    OPENCODE_SERVER_USERNAME: username,
    OPENCODE_SERVER_PASSWORD: password,
  };
  const env = { ...(candidate ? { PATH: process.env.PATH } : process.env), ...overrides };
  const injectedEnv = Object.entries(overrides)
    .filter((entry): entry is [string, string] => typeof entry[1] === "string")
    .map(([name, value]) => {
      const redacted = name === "OPENCODE_CONFIG_CONTENT" || SECRET_ENV_PATTERN.test(name);
      return { name, value: redacted ? "<redacted>" : value, redacted };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
  let child: ChildProcess;
  try {
    child = spawn(command, args, { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    await removeCandidateState();
    throw error;
  }

  let closePromise: Promise<void> | null = null;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => { if (!child.pid) resolve(); });
  });

  const close = (): Promise<void> => {
    closePromise ??= (async () => {
      const stopped = () => !child.pid || child.exitCode !== null || child.signalCode !== null;
      if (stopped()) return removeCandidateState();
      if (!child.killed) child.kill("SIGTERM");
      const timeout = new Promise<void>((resolve) => {
        setTimeout(() => resolve(), 1000);
      });
      await Promise.race([exited, timeout]);
      if (!stopped()) {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process already exited.
        }
        await Promise.race([exited, new Promise<void>((resolve) => setTimeout(() => resolve(), 500))]);
      }
      if (!stopped()) {
        throw new Error("Managed OpenCode did not exit after SIGKILL.");
      }
      await removeCandidateState();
    })().catch((error) => {
      closePromise = null;
      throw error;
    });
    return closePromise;
  };

  let url: string;
  try {
    url = await new Promise<string>((resolve, reject) => {
      const tailLimit = 8192;
      let diagnosticTail = "";
      let partialLine = "";
      let checkingCandidate = false;
      const abort = new AbortController();
      const timeout = setTimeout(() => fail(new Error(`Timeout waiting for OpenCode server after ${options.timeoutMs ?? 15000}ms`)), options.timeoutMs ?? 15000);
      function cleanup() {
        abort.abort();
        clearTimeout(timeout);
        child.stdout?.off("data", onStdout).resume();
        child.stderr?.off("data", onStderr).resume();
        child.off("exit", onExit);
        child.off("error", fail);
      }
      function fail(error: Error) {
        cleanup();
        reject(error);
      }
      function onExit(code: number | null) {
        fail(new Error(`OpenCode server exited with code ${code}${!candidate && diagnosticTail.trim() ? `\n${diagnosticTail.trim()}` : ""}`));
      }
      function onStderr(chunk: Buffer) {
        diagnosticTail = (diagnosticTail + chunk.toString()).slice(-tailLimit);
      }
      function onStdout(chunk: Buffer) {
        const text = chunk.toString();
        diagnosticTail = (diagnosticTail + text).slice(-tailLimit);
        const lines = (partialLine + text).split("\n");
        partialLine = lines.pop()!.slice(-tailLimit);
        for (const line of lines) {
          if (!line.startsWith(candidate ? "server listening" : "opencode server listening")) continue;
          if (checkingCandidate) return;
          const match = line.match(/on\s+(https?:\/\/[^\s]+)/);
          if (candidate) {
            const expectedUrl = `http://127.0.0.1:${port}`;
            if (match?.[1] !== expectedUrl) return fail(new Error("Candidate advertised an unexpected listener URL"));
            checkingCandidate = true;
            void (async () => {
              const probe = (authorization?: string) => fetch(`${expectedUrl}/api/info`, {
                redirect: "error",
                signal: abort.signal,
                headers: { accept: "application/json", ...(authorization ? { authorization } : {}) },
              });
              const anonymous = await probe();
              await anonymous.body?.cancel();
              if (anonymous.status !== 401) throw new Error("Candidate listener did not reject an unauthenticated request");
              const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
              const response = await probe(authorization);
              if (!response.ok) {
                await response.body?.cancel();
                throw new Error(`Candidate readiness authentication failed: HTTP ${response.status}`);
              }
              const info = await response.json().catch(() => null) as { version?: unknown; pid?: unknown } | null;
              if (info?.version !== candidate.version || info.pid !== child.pid) {
                throw new Error("Candidate readiness returned an unexpected engine identity");
              }
              cleanup();
              resolve(expectedUrl);
            })().catch((error: Error) => { if (!abort.signal.aborted) fail(error); });
            return;
          }
          if (!match?.[1]) return fail(new Error(`Failed to parse OpenCode server URL from: ${line.slice(0, tailLimit)}`));
          cleanup();
          resolve(match[1]);
          return;
        }
      }
      child.stdout?.on("data", onStdout);
      child.stderr?.on("data", onStderr);
      child.once("exit", onExit);
      child.once("error", fail);
    });
  } catch (error) {
    await close();
    throw error;
  }

  return {
    url,
    username,
    password,
    pid: child.pid ?? null,
    execution: {
      command,
      args,
      cwd: options.cwd,
      env: injectedEnv,
    },
    isAlive() {
      return child.exitCode === null && child.signalCode === null;
    },
    close,
  };
}
