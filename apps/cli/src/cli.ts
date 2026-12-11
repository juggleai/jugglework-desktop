#!/usr/bin/env bun
import { readFile, writeFile } from "node:fs/promises";
import { createInterface, type Interface } from "node:readline/promises";
import { emitKeypressEvents, type Key } from "node:readline";
import { stdin, stdout } from "node:process";
import { resolve } from "node:path";
import {
  applyConfig,
  CliArgumentError,
  createSignalController,
  isInteractiveCli,
  parseCliArgs,
  validateCliConfig,
  validateHealthPayload,
  type CliSignal,
  type CliConfigFile,
  type CliOptions,
} from "./args.js";
import { JuggleWorkApiClient, JuggleWorkApiError } from "./api.js";
import { chooseWorkspace, SessionController, type Ask } from "./controller.js";
import { CliRenderer } from "./render.js";
import { createRuntime, type RuntimeConnection } from "./runtime.js";
import { executeCloudCommand, isCloudOnlyCommand } from "./cloud-command.js";
import { CloudHttpError } from "./cloud-client.js";
import { CloudProfileStore, cloudProfilePath } from "./cloud-profiles.js";
import { normalizeCloudUrl } from "./cloud-url.js";
import { CLI_VERSION } from "./version.js";
import { commandHelp, completionScript } from "./help.js";
import { executeDoctor } from "./doctor.js";
import { executeProviderCommand } from "./provider-command.js";
import { cloudWelcomeLabel, hasCloudLogin } from "./welcome.js";
import { chooseCloudOnboarding, isOnboardingEntry } from "./onboarding.js";
import { modelContextLabel, parseModelContext, resolveModelContext, type ModelContext } from "./model-context.js";
import { chooseComposerItem, readCommandComposer } from "./composer.js";
import { loadAvailableModels } from "./model-catalog.js";
import { removeImportedCloudRuntimeProviders, synchronizeCloudRuntime } from "./cloud-runtime-sync.js";
import { isCloudManagedProviderKey } from "@jugglework/cloud-provider";

const CLEANUP_TIMEOUT_MS = 5_000;
const ABORT_TIMEOUT_MS = 1_500;

async function settleWithin(task: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolvePromise) => {
    timer = setTimeout(() => resolvePromise(false), timeoutMs);
  });
  try {
    return await Promise.race([task.then(() => true), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function readConfig(path: string): Promise<CliConfigFile> {
  try {
    const text = await readFile(path, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text) as unknown;
    } catch {
      throw new CliArgumentError("CLI config contains invalid JSON.");
    }
    return validateCliConfig(value);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    const message = error instanceof CliArgumentError
      ? error.message
      : "CLI config could not be read.";
    throw new CliArgumentError(`Unable to read CLI config ${path}: ${message}`);
  }
}

async function readStdinPrompt(): Promise<string | null> {
  if (stdin.isTTY) return null;
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").trim() || null;
}

async function readOutputSchema(path: string | null): Promise<Record<string, unknown> | null> {
  if (!path) return null;
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8")) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) throw new CliArgumentError(`Output schema ${path} contains invalid JSON.`);
    throw new CliArgumentError(`Unable to read output schema ${path}.`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CliArgumentError(`Output schema ${path} must contain a JSON object.`);
  }
  return value as Record<string, unknown>;
}

const SLASH_COMMANDS = [
  ["model", "Show or select model and reasoning effort"],
  ["org", "Show or switch Cloud organization"],
  ["permissions", "Show or change Server-authoritative approval mode"],
  ["status", "Show runtime and task status"],
  ["plan", "Show the current runtime task plan"],
  ["new", "Start a new session"],
  ["sessions", "List recent sessions"],
  ["resume", "Resume a session"],
  ["fork", "Fork the selected or specified session"],
  ["workspace", "List Server workspaces and workspace command guidance"],
  ["connect", "Show Connect status guidance"],
  ["mcp", "Show MCP configuration guidance"],
  ["skills", "Show skills guidance"],
  ["extensions", "Show extensions guidance"],
  ["compact", "Compact the selected session using --model"],
  ["copy", "Print the last response as copy-ready text"],
  ["doctor", "Show the diagnostic command to run"],
  ["logout", "Sign out of JuggleWork Cloud and return to login"],
  ["help", "Search all available commands"],
  ["stop", "Stop the active task"],
  ["exit", "Exit JuggleWork"],
] as const;

export function searchSlashCommands(query = ""): Array<{ name: string; summary: string }> {
  const needle = query.trim().toLowerCase();
  return SLASH_COMMANDS
    .filter(([name, summary]) => !needle || name.includes(needle) || summary.toLowerCase().includes(needle))
    .map(([name, summary]) => ({ name, summary }));
}

function printInteractiveHelp(query = ""): void {
  const needle = query.trim().toLowerCase();
  const matches = searchSlashCommands(query);
  stdout.write(`Commands${needle ? ` matching '${needle}'` : ""}:\n${matches.map(({ name, summary }) => `  /${name.padEnd(13)} ${summary}`).join("\n")}\n`);
}

function clearSignedOutCloudSelection(options: CliOptions, renderer: CliRenderer): void {
  if (options.cloudToken) renderer.warn("A Cloud token was supplied externally. Remove --cloud-token or JUGGLEWORK_CLOUD_TOKEN before the next launch to remain signed out.");
  options.cloudToken = null;
  options.cloudOrg = null;
  if (options.model && isCloudManagedProviderKey(options.model.split("/")[0] ?? "")) {
    options.model = null;
    options.reasoningEffort = null;
  }
}

async function loginScreenAfterLogout(options: CliOptions, renderer: CliRenderer): Promise<"signed-in" | "continue" | "cancel"> {
  while (true) {
    const choice = await chooseCloudOnboarding(options.color);
    if (choice === "cancel" || choice === "continue") return choice;
    try {
      await executeCloudCommand({ ...options, command: { group: "account", action: "login" } }, renderer, choice);
      return "signed-in";
    } catch (error) {
      renderer.error(error instanceof Error ? error.message : String(error));
    }
  }
}

async function repl(controller: SessionController, renderer: CliRenderer, options: CliOptions, initialModel: ModelContext, initialManagedModel: string | null, ownedRuntime: boolean, setTaskKeyCapture: (active: boolean) => void, onInterrupt: () => void): Promise<void> {
  let modelContext = initialModel;
  let managedModel = initialManagedModel;
  let cloudSyncError: string | null = null;
  renderer.info("Type a task or /help for commands.");
  while (true) {
    const entered = await readCommandComposer(renderer, modelContextLabel(modelContext),
      SLASH_COMMANDS.map(([name, summary]) => ({ value: `/${name}`, label: `/${name}`, detail: summary })), onInterrupt);
    if (entered === null) break;
    const input = entered.trim();
    if (!input || input === "/") {
      continue;
    }
    if (!input.startsWith("/")) {
      if (cloudSyncError) {
        renderer.error(`Organization models are not ready: ${cloudSyncError}. Retry with /org <name-or-slug> or run /logout.`);
        continue;
      }
      renderer.submittedPrompt(input);
      renderer.taskContext(modelContextLabel(modelContext), controller.workspace);
      renderer.startWorking();
      let finished = false;
      let stopRequested = false;
      const onKeypress = (_character: string, key: Key) => {
        if (key.ctrl && key.name === "c") {
          onInterrupt();
          return;
        }
        if (key.name !== "escape" || stopRequested) return;
        stopRequested = true;
        void (async () => {
          while (!finished && !controller.currentRun) await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
          if (!finished) await controller.abortCurrentRun();
        })().catch((error) => renderer.error(error instanceof Error ? error.message : String(error)));
      };
      emitKeypressEvents(stdin);
      setTaskKeyCapture(true);
      stdin.on("keypress", onKeypress);
      try {
        await controller.runPrompt(input);
      } catch (error) {
        renderer.error(error instanceof Error ? error.message : String(error));
      } finally {
        finished = true;
        stdin.off("keypress", onKeypress);
        setTaskKeyCapture(false);
        renderer.stopWorking();
      }
      continue;
    }
    const [command, ...rest] = input.slice(1).split(/\s+/);
    try {
      switch (command?.toLowerCase()) {
        case "help": printInteractiveHelp(rest.join(" ")); break;
        case "model":
          if (rest.length > 0) {
            if (!/^[^\s/]+\/.+$/.test(rest[0]!) || rest.length > 2) throw new Error("Usage: /model [provider/model [reasoning-effort]]");
            options.model = rest[0]!;
            options.reasoningEffort = rest[1] ?? null;
            modelContext = await resolveModelContext(controller.api, controller.workspace, options);
            managedModel = null;
          } else {
            const models = await loadAvailableModels(controller.api, controller.workspace);
            if (!models.length) {
              renderer.warn("No connected chat models are available in this workspace.");
              break;
            }
            const selectedModel = await chooseComposerItem(renderer, modelContextLabel(modelContext), "Models · ↑↓ select · Enter choose · Esc cancel",
              models.map((model) => ({ value: model.id, label: `${model.providerName}/${model.model}`, detail: model.label === model.model ? "" : model.label })),
              modelContext.provider && modelContext.model ? `${modelContext.provider}/${modelContext.model}` : undefined);
            if (!selectedModel) break;
            const model = models.find((item) => item.id === selectedModel)!;
            const effortChoices = [{ value: "", label: "Default", detail: "Use the model default" }, ...model.variants.map((variant) => ({ value: variant, label: variant, detail: "" }))];
            const effort = model.variants.length
              ? await chooseComposerItem(renderer, `${model.providerName}/${model.model} · reasoning effort`, "Reasoning effort · ↑↓ select · Enter choose · Esc cancel", effortChoices,
                model.id === `${modelContext.provider}/${modelContext.model}` ? modelContext.reasoningEffort ?? "" : "")
              : "";
            if (effort === null) break;
            options.model = model.id;
            options.reasoningEffort = effort || null;
            modelContext = parseModelContext(options.model, options.reasoningEffort, "cli", model.providerName);
            managedModel = null;
          }
          renderer.info(`Provider: ${modelContext.providerName || modelContext.provider || "runtime default (not reported)"}`);
          renderer.info(`Model: ${modelContext.model ?? "runtime default (not reported)"}`);
          renderer.info(`Reasoning effort: ${modelContext.reasoningEffort ?? "runtime default"}`);
          renderer.info(`Source: ${modelContext.source === "cli" ? "CLI selection" : modelContext.source === "organization" ? "organization default" : modelContext.source === "workspace" ? "workspace configuration" : "runtime default"}`);
          break;
        case "org": {
          try {
            if (ownedRuntime) await controller.api.fenceManagedProviderAuthority();
            await executeCloudCommand({ ...options, command: { group: "org", action: "use", target: rest.length ? rest.join(" ") : null } }, renderer);
            options.cloudOrg = rest.length ? rest.join(" ") : null;
            if (options.model && isCloudManagedProviderKey(options.model.split("/")[0] ?? "")) {
              options.model = null;
              options.reasoningEffort = null;
            }
            const synced = await synchronizeCloudRuntime({ options, api: controller.api, workspace: controller.workspace, renderer, ownedRuntime });
            if (synced.autoModel) options.model = synced.autoModel;
            managedModel = synced.autoModel;
            modelContext = await resolveModelContext(controller.api, controller.workspace, options, synced.autoModel ? "organization" : "cli");
            cloudSyncError = null;
          } catch (error) {
            if (ownedRuntime) cloudSyncError = error instanceof Error ? error.message : String(error);
            throw error;
          }
          break;
        }
        case "permissions": {
          const requested = rest[0]?.toLowerCase();
          if (requested && requested !== "request-approval" && requested !== "full-access") {
            throw new Error("Usage: /permissions [request-approval|full-access]");
          }
          await controller.permissions(requested as "request-approval" | "full-access" | undefined);
          break;
        }
        case "new": await controller.createSession(rest.join(" ").trim() || "JuggleWork CLI"); break;
        case "sessions": renderer.sessions(await controller.listSessions()); break;
        case "resume": await controller.selectSession(rest[0] ?? null, false); break;
        case "status": await controller.status(); break;
        case "plan": await controller.plan(); break;
        case "workspace": {
          const { items } = await controller.api.listWorkspaces();
          items.forEach((item) => renderer.info(`${item.id}${item.id === controller.workspace.id ? " *" : ""}  ${item.displayName || item.name || item.path || "Workspace"}`));
          renderer.info("Read-only in this REPL. Use 'jugglework workspace add <path>' or 'jugglework workspace open <id>' before entering a session.");
          break;
        }
        case "fork": await controller.forkSession(rest[0] ?? controller.currentSession?.id ?? null); break;
        case "connect":
          renderer.info("Read-only guidance: use /status for runtime state and 'jugglework doctor' for Cloud/Connect diagnostics. Connect mutation is not exposed by the CLI Server API.");
          break;
        case "mcp":
          renderer.info("Read-only guidance: MCP configuration is managed by the runtime workspace config; this CLI does not expose safe MCP mutation commands yet.");
          break;
        case "skills":
          renderer.info("Read-only guidance: skills are loaded from the workspace/runtime. This CLI does not expose a truthful skills inventory route yet.");
          break;
        case "extensions":
          renderer.info("Read-only guidance: extensions are runtime-managed. This CLI does not expose enable/disable APIs.");
          break;
        case "compact": await controller.compact(); break;
        case "copy":
          if (!controller.lastResponse) throw new Error("No assistant response is available to copy.");
          renderer.info("Copy-ready response (clipboard access is not available to this CLI):");
          stdout.write(`${controller.lastResponse}\n`);
          break;
        case "doctor":
          renderer.info("Read-only guidance: run 'jugglework doctor' outside this REPL for a fresh redacted diagnostic report.");
          break;
        case "logout": {
          if (ownedRuntime) {
            try {
              await removeImportedCloudRuntimeProviders(controller.api, controller.workspace);
            } catch (error) {
              renderer.warn(`Imported providers will be cleaned up on the next CLI startup: ${error instanceof Error ? error.message : String(error)}`);
            }
          } else renderer.warn("Connected Server providers were left unchanged; sign-out affects only this CLI's Cloud profile.");
          await executeCloudCommand({ ...options, command: { group: "account", action: "logout" } }, renderer);
          clearSignedOutCloudSelection(options, renderer);
          managedModel = null;
          cloudSyncError = null;
          const choice = await loginScreenAfterLogout(options, renderer);
          if (choice === "cancel") return;
          await controller.createSession();
          if (choice === "signed-in") {
            try {
              const synced = await synchronizeCloudRuntime({ options, api: controller.api, workspace: controller.workspace, renderer, ownedRuntime });
              if (synced.autoModel) options.model = synced.autoModel;
              managedModel = synced.autoModel;
              modelContext = await resolveModelContext(controller.api, controller.workspace, options, synced.autoModel ? "organization" : "cli");
            } catch (error) {
              cloudSyncError = error instanceof Error ? error.message : String(error);
              renderer.error(cloudSyncError);
            }
          } else {
            modelContext = await resolveModelContext(controller.api, controller.workspace, options);
          }
          break;
        }
        case "stop":
          if (!await controller.abortCurrentRun()) renderer.info("No active task to stop.");
          break;
        case "exit":
        case "quit": return;
        default: renderer.warn(`Unknown command /${command || ""}. Type /help.`);
      }
    } catch (error) {
      renderer.error(error instanceof Error ? error.message : String(error));
    }
  }
}

async function execute(options: CliOptions, renderer: CliRenderer): Promise<number> {
  let runtime: RuntimeConnection | null = null;
  let rl: Interface | null = null;
  const closeQuestion = () => rl?.close();
  let controller: SessionController | null = null;
  let taskKeyCapture = false;
  let receivedSignal: CliSignal | null = null;
  let resolveShutdown!: (exitCode: number) => void;
  const shutdown = new Promise<number>((resolvePromise) => { resolveShutdown = resolvePromise; });
  const signalController = createSignalController({
    hasActiveRun: () => controller?.currentRun != null,
    abortActiveRun: async () => { await controller?.abortCurrentRun(); },
    beginShutdown: (signal, exitCode) => {
      renderer.ensureLine();
      rl?.close();
      void (async () => {
        if (signal !== "SIGINT" && controller?.currentRun) {
          try {
            await settleWithin(controller.abortCurrentRun(), ABORT_TIMEOUT_MS);
          } catch (error) {
            renderer.error(error instanceof Error ? error.message : String(error));
          }
        }
        resolveShutdown(exitCode);
      })();
    },
    forceExit: (exitCode) => process.exit(exitCode),
    reportError: (error) => renderer.error(error instanceof Error ? error.message : String(error)),
  });
  const signalHandlers = {
    SIGINT: () => { receivedSignal = "SIGINT"; signalController.handle("SIGINT"); },
    SIGTERM: () => { receivedSignal = "SIGTERM"; signalController.handle("SIGTERM"); },
    SIGHUP: () => { receivedSignal = "SIGHUP"; signalController.handle("SIGHUP"); },
  };
  process.on("SIGINT", signalHandlers.SIGINT);
  process.on("SIGTERM", signalHandlers.SIGTERM);
  process.on("SIGHUP", signalHandlers.SIGHUP);

  try {
    const execMode = options.command.group === "runtime" && options.command.action === "exec";
    const interactive = !execMode && isInteractiveCli(options, stdin.isTTY === true, stdout.isTTY === true);
    const ask: Ask | null = interactive ? async (question) => {
      const questionRl = createInterface({ input: stdin, output: stdout, terminal: true });
      rl = questionRl;
      questionRl.on("SIGINT", signalHandlers.SIGINT);
      try {
        return await questionRl.question(question);
      } finally {
        questionRl.off("SIGINT", signalHandlers.SIGINT);
        questionRl.close();
        if (rl === questionRl) rl = null;
        if (taskKeyCapture && stdin.isTTY) stdin.setRawMode(true);
      }
    } : null;

    runtime = await createRuntime(options);
    const api = new JuggleWorkApiClient(runtime.url, runtime.token, runtime.hostToken);
    validateHealthPayload(await api.health());
    if (options.command.group === "workspace") {
      if (options.command.action === "list") {
        const result = await api.listWorkspaces();
        if (options.json) renderer.event("workspaces", result);
        else result.items.forEach((item) => renderer.info(`${item.id}${item.id === result.activeId ? " *" : ""}  ${item.displayName || item.name || item.path || "Workspace"}`));
        return 0;
      }
      if (!options.command.target) throw new Error(`workspace ${options.command.action} requires a target.`);
      const workspaceTarget = options.command.target;
      if (options.command.action === "add") {
        const result = await api.addLocalWorkspace(resolve(workspaceTarget));
        renderer.info(`Workspace added: ${result.activeId}${result.persisted ? "" : " (Server did not persist the registry change)"}.`);
        return 0;
      }
      const available = await api.listWorkspaces();
      const exact = available.items.find((item) => item.id === workspaceTarget);
      const prefixes = available.items.filter((item) => item.id.startsWith(workspaceTarget));
      const selected = exact ?? (prefixes.length === 1 ? prefixes[0] : null);
      if (!selected) throw new Error(prefixes.length > 1 ? `Workspace prefix ${options.command.target} is ambiguous.` : `Workspace ${options.command.target} was not found.`);
      const result = await api.activateWorkspace(selected.id);
      renderer.info(`Workspace opened: ${result.workspace.displayName || result.workspace.name || result.workspace.path || result.workspace.id}.`);
      return 0;
    }
    const workspace = await chooseWorkspace(api, options, ask);
    const needsTaskModel = options.command.group === "runtime"
      ? options.command.action !== "status" && options.command.action !== "sessions"
      : options.command.group === "session" && options.command.action === "resume";
    const synced = needsTaskModel ? await synchronizeCloudRuntime({ options, api, workspace, renderer, ownedRuntime: runtime.owned }) : null;
    if (synced?.autoModel) options.model = synced.autoModel;
    const modelContext = await resolveModelContext(api, workspace, options, synced?.autoModel ? "organization" : "cli");
    if (interactive && !options.prompt && options.command.group === "runtime" && options.command.action !== "status" && options.command.action !== "sessions") {
      renderer.welcome({
        workspace,
        model: modelContextLabel(modelContext),
        sandbox: options.sandbox,
        approval: options.approval,
        cloud: await cloudWelcomeLabel(options),
        owned: runtime.owned,
      });
    } else {
      renderer.banner(workspace, runtime.url, runtime.owned);
    }
    controller = new SessionController(api, workspace, options, renderer, ask);
    const activeController = controller;

    const command = async (): Promise<number> => {
      const groupedResume = options.command.group === "session" && options.command.action === "resume";
      if (options.command.group === "session" && !groupedResume) {
        const sessionCommand = options.command;
        if (sessionCommand.action === "list") renderer.sessions(await activeController.listSessions());
        else if (sessionCommand.action === "show") await activeController.showSession(sessionCommand.target!);
        else if (sessionCommand.action === "fork") await activeController.forkSession(sessionCommand.target);
        else if (sessionCommand.action === "queue") await activeController.queueSession(sessionCommand.target!, sessionCommand.value!);
        else if (sessionCommand.action === "rename") await activeController.renameSession(sessionCommand.target!, sessionCommand.value!);
        else if (sessionCommand.action === "archive") await activeController.archiveSession(sessionCommand.target!, true);
        else if (sessionCommand.action === "unarchive") await activeController.archiveSession(sessionCommand.target!, false);
        else if (sessionCommand.action === "delete") await activeController.deleteSession(sessionCommand.target!, options.force);
        return 0;
      }
      if (options.command.group !== "runtime" && !groupedResume) throw new Error("Cloud command reached runtime dispatch.");
      if (options.command.group === "runtime" && options.command.action === "sessions") {
        renderer.sessions(await activeController.listSessions());
        return 0;
      }
      if (options.command.group === "runtime" && options.command.action === "status") {
        await activeController.status();
        return 0;
      }
      if (options.command.group === "session" && options.command.action === "resume") {
        await activeController.selectSession(options.command.target, false);
      } else if (options.command.group === "runtime" && (options.command.action === "resume" || (execMode && options.continueLatest))) {
        await activeController.selectSession(options.sessionId, options.continueLatest);
      }

      let prompt = options.prompt;
      let context: string | null = null;
      let outputSchema: Record<string, unknown> | null = null;
      if (execMode) {
        const input = await readStdinPrompt();
        if (prompt) context = input;
        else prompt = input;
        outputSchema = await readOutputSchema(options.outputSchema);
      } else if (!prompt && !interactive && options.command.group === "runtime" && options.command.action === "run") {
        prompt = await readStdinPrompt();
      }
      if (prompt) {
        const result = await activeController.runPrompt(prompt, { context, outputSchema });
        if (execMode && options.outputLastMessage) await writeFile(options.outputLastMessage, result.text, "utf8");
        return result.aborted ? 130 : 0;
      }
      if (!interactive) {
        throw new Error("No prompt was provided. Pass a prompt argument, pipe text on stdin, or run in an interactive terminal.");
      }
      await repl(activeController, renderer, options, modelContext, synced?.autoModel ?? null, runtime!.owned, (active) => {
        taskKeyCapture = active;
        if (stdin.isTTY) stdin.setRawMode(active);
      }, signalHandlers.SIGINT);
      return signalController.isShuttingDown() ? 130 : 0;
    };
    return await Promise.race([command(), shutdown]);
  } finally {
    process.off("SIGINT", signalHandlers.SIGINT);
    process.off("SIGTERM", signalHandlers.SIGTERM);
    process.off("SIGHUP", signalHandlers.SIGHUP);
    closeQuestion();
    // The composer resumes stdin; a live TTY keeps the Linux CLI running
    // after /exit even once the embedded runtime has stopped.
    if (stdin.isTTY) {
      stdin.setRawMode(false);
      stdin.pause();
    }
    if (runtime && !await settleWithin(runtime.stop(), CLEANUP_TIMEOUT_MS)) {
      renderer.warn(`Runtime cleanup exceeded ${CLEANUP_TIMEOUT_MS / 1000} seconds; exiting.`);
    }
    if (receivedSignal === "SIGINT" && controller?.currentSession) {
      renderer.sessionExit(controller.currentSession.id);
    }
  }
}

async function cleanupOwnedCloudProvidersForLogout(options: CliOptions, renderer: CliRenderer): Promise<void> {
  if (options.serverUrl || options.cloudToken) return;
  const urls = normalizeCloudUrl(options.cloudUrl);
  const profile = await new CloudProfileStore(cloudProfilePath(options.configPath)).get(urls.origin);
  if (!profile) return;
  let runtime: RuntimeConnection | null = null;
  try {
    runtime = await createRuntime(options);
    const api = new JuggleWorkApiClient(runtime.url, runtime.token, runtime.hostToken);
    const workspace = await chooseWorkspace(api, options, null);
    const removed = await removeImportedCloudRuntimeProviders(api, workspace);
    if (removed.length) renderer.info(`Removed ${removed.length} imported Cloud provider(s) from this CLI workspace before sign-out.`);
  } catch (error) {
    renderer.warn(`Cloud sign-out will leave this workspace's imported providers until the CLI can start and clean them up: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    if (runtime && !await settleWithin(runtime.stop(), CLEANUP_TIMEOUT_MS)) {
      renderer.warn(`Runtime cleanup exceeded ${CLEANUP_TIMEOUT_MS / 1000} seconds during sign-out.`);
    }
  }
}

export async function main(argv = process.argv.slice(2), candidateDispatch?: (options: CliOptions) => Promise<number>): Promise<number> {
  let base: CliOptions;
  try {
    base = parseCliArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const literalIndex = argv.indexOf("--");
    const optionArgs = literalIndex < 0 ? argv : argv.slice(0, literalIndex);
    if (optionArgs.includes("--json")) new CliRenderer({ json: true, color: false }).error(message);
    else process.stderr.write(`${message}\n\n${commandHelp()}`);
    return error instanceof CliArgumentError ? 2 : 1;
  }
  const renderer = new CliRenderer({
    json: base.json,
    color: base.color,
    exec: base.command.group === "runtime" && base.command.action === "exec",
  });
  if (base.help) {
    const text = commandHelp(base.helpTopic);
    if (base.json) renderer.event("help", { topic: base.helpTopic, text });
    else stdout.write(text);
    return 0;
  }
  if (base.version) {
    if (base.json) renderer.event("version", { version: CLI_VERSION });
    else stdout.write(`${CLI_VERSION}\n`);
    return 0;
  }
  try {
    // The offline candidate has no product runtime binding. Dispatch before
    // loading user configuration, onboarding, Cloud, or the stable manager.
    if (candidateDispatch) return await candidateDispatch(base);
    const config = await readConfig(base.configPath);
    const options = applyConfig(base, config);
    renderer.registerSecretValues([options.token, options.hostToken, options.cloudToken]);
    if (options.command.group === "meta") {
      stdout.write(completionScript(options.command.shell));
      return 0;
    }
    if (options.command.group === "diagnostics") return await executeDoctor(options, renderer);
    if (isCloudOnlyCommand(options.command)) {
      if (options.command.group === "account" && options.command.action === "logout") await cleanupOwnedCloudProvidersForLogout(options, renderer);
      const result = await executeCloudCommand(options, renderer);
      if (options.command.group !== "account" || options.command.action !== "logout" || result !== 0 ||
        !isInteractiveCli(options, stdin.isTTY === true, stdout.isTTY === true)) return result;
      clearSignedOutCloudSelection(options, renderer);
      if (await loginScreenAfterLogout(options, renderer) === "cancel") return 0;
      options.command = { group: "runtime", action: "run" };
      return await execute(options, renderer);
    }
    if (options.command.group === "provider") return await executeProviderCommand(options, renderer);
    if (isOnboardingEntry(options, isInteractiveCli(options, stdin.isTTY === true, stdout.isTTY === true)) && !await hasCloudLogin(options)) {
      const choice = await chooseCloudOnboarding(options.color);
      if (choice === "cancel") return 130;
      if (choice !== "continue") {
        await executeCloudCommand({ ...options, command: { group: "account", action: "login" } }, renderer, choice);
      }
    }
    return await execute(options, renderer);
  } catch (error) {
    if (error instanceof CloudHttpError) {
      renderer.error(`${error.message} [${error.code}]`);
    } else if (error instanceof JuggleWorkApiError && error.code) {
      renderer.error(`${error.message} [${error.code}]`);
    } else {
      renderer.error(error instanceof Error ? error.message : String(error));
    }
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main();
}
