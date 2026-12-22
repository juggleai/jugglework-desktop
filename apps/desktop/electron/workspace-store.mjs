// Desktop workspace persistence and bootstrap configuration. This module owns
// on-disk workspace state, per-workspace jugglework.json files, remote workspace
// normalization/discovery, and the workspace-facing command operations.
import { createHash, randomBytes } from "node:crypto";
import { constants, existsSync, readFileSync, statSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { juggleworkWorkspaceDisplayName, selectJuggleWorkWorkspaceForConnection } from "./remote-workspace.mjs";
import { resolveDevModePaths, resolveJuggleWorkServerConfigPath } from "./runtime-config-paths.mjs";
import { exportWorkspaceConfig, importWorkspaceConfig } from "./workspace-archive.mjs";

const MAX_MOTION_BYTES = 1024 * 1024;
const nonBlank = value => typeof value === "string" && value.trim().length > 0;

function motionRegistration(entry) {
  if (entry?.workspaceType === "remote" || entry?.hidden || entry?.fileAssistantManaged ||
      entry?.projectType !== "motion" || !nonBlank(entry.motionProjectId)) return null;
  return { projectType: "motion", motionProjectId: entry.motionProjectId };
}

function validMotionProject(project) {
  if (!nonBlank(project?.id) || !Number.isInteger(project.revision) || project.revision < 1 ||
      !Number.isInteger(project.fps) || project.fps < 1 || project.fps > 120 ||
      !Array.isArray(project.scenes) || !project.scenes.length || project.scenes.length > 1000) return false;
  const ids = new Set();
  for (const scene of project.scenes) {
    if (!nonBlank(scene?.id) || ids.has(scene.id) || !nonBlank(scene.title) ||
        !Number.isInteger(scene.frames) || scene.frames < 1 || scene.frames > project.fps * 3600) return false;
    ids.add(scene.id);
  }
  return true;
}

// Only probe the selected folder, never workspace list/recovery entries.
async function detectMotion(folderPath) {
  const file = path.join(folderPath, "motion.json");
  const eligible = s => s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= MAX_MOTION_BYTES;
  try {
    const before = await lstat(file);
    if (!eligible(before)) return null;
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const current = await handle.stat();
      if (!eligible(current) || before.dev !== current.dev || before.ino !== current.ino) return null;
      const data = Buffer.alloc(current.size);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      if ((await handle.stat()).size !== data.length) return null;
      const project = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
      return validMotionProject(project) ? { projectType: "motion", motionProjectId: project.id } : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null; // A missing, unreadable or invalid manifest is an ordinary folder.
  }
}

const EMPTY_WORKSPACE_LIST = Object.freeze({
  selectedId: "",
  watchedId: null,
  activeId: null,
  workspaces: [],
});

function execResult(ok, stdout = "", stderr = "", status = ok ? 0 : 1) {
  return { ok, status, stdout, stderr };
}

async function pathExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

function parseFirstJsonObject(raw) {
  let inString = false;
  let escaped = false;
  let depth = 0;
  let start = -1;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") {
      if (depth === 0) start = index;
      depth += 1;
      continue;
    }
    if (char === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        try {
          return { ok: true, value: JSON.parse(raw.slice(start, index + 1)) };
        } catch {
          return { ok: false, value: null };
        }
      }
    }
  }

  return { ok: false, value: null };
}

async function writeJsonFileAtomic(outputPath, value) {
  const content = `${JSON.stringify(value, null, 2)}\n`;
  JSON.parse(content);
  await mkdir(path.dirname(outputPath), { recursive: true });
  const tempPath = `${outputPath}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tempPath, content, "utf8");
  await rename(tempPath, outputPath);
}

async function readJsonFile(targetPath, fallback) {
  try {
    const raw = await readFile(targetPath, "utf8");
    try {
      return JSON.parse(raw);
    } catch (error) {
      const recovered = parseFirstJsonObject(raw);
      if (recovered.ok) {
        console.warn(`[json] recovered ${targetPath} from trailing invalid data`, error);
        await writeJsonFileAtomic(targetPath, recovered.value);
        return recovered.value;
      }
      throw error;
    }
  } catch {
    return fallback;
  }
}

// The bootstrap CLI (packages/jugglework-bootstrap) and this app must agree on
// where desktop-bootstrap.json lives: %LOCALAPPDATA% on Windows, XDG_CONFIG_HOME
// (falling back to ~/.config) elsewhere. Resolved once at module load so a
// mid-session process.env mutation (runtime.mjs buildChildEnv ->
// Object.assign(process.env)) can never retarget reads to a different file.
const DEFAULT_DESKTOP_BOOTSTRAP_PATH = (() => {
  // Same precedence as the CLI's configHomeDir(): XDG_CONFIG_HOME everywhere,
  // then LOCALAPPDATA on Windows, then ~/.config.
  const configHome =
    process.env.XDG_CONFIG_HOME?.trim() ||
    (process.platform === "win32" ? process.env.LOCALAPPDATA?.trim() : "") ||
    path.join(os.homedir(), process.platform === "win32" ? path.join("AppData", "Local") : ".config");
  return path.join(configHome, "jugglework", "desktop-bootstrap.json");
})();

// Older builds resolved the default as ~/.config on every OS, ignoring
// LOCALAPPDATA and XDG_CONFIG_HOME. Keep reading that file when the canonical one
// is missing so existing installs keep their deployment config.
const LEGACY_DESKTOP_BOOTSTRAP_PATH = path.join(os.homedir(), ".config", "jugglework", "desktop-bootstrap.json");
const DESKTOP_BOOTSTRAP_FILENAME = "desktop-bootstrap.json";
const STANDARD_DESKTOP_INSTALLER_PATTERN = /^jugglework-(?:mac-(?:arm64|x64)-.+\.dmg|win-x64-.+\.exe)$/i;
const HOSTED_DESKTOP_WEB_URL = "https://work.juggle.im";
const HOSTED_DESKTOP_API_URL = "https://work.juggle.im";

function bootstrapUrlOrigin(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try {
    return new URL(value.trim()).origin;
  } catch {
    return value.trim().replace(/\/+$/, "");
  }
}

function isHostedDesktopBootstrapConfig(config) {
  const baseUrlOrigin = bootstrapUrlOrigin(config?.baseUrl);
  return baseUrlOrigin === HOSTED_DESKTOP_WEB_URL || baseUrlOrigin === HOSTED_DESKTOP_API_URL;
}

export function createWorkspaceStore({ app, defaultDenBaseUrl, defaultRequireSignin, forceRequireSignin }) {
  function desktopBootstrapPath() {
    if (process.env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH?.trim()) {
      return process.env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH.trim();
    }
    // Dev mode swaps process.env.HOME to the sandboxed dev-data home midway
    // through startup (runtime.mjs buildChildEnv -> Object.assign(process.env)),
    // which changes what os.homedir() returns. Resolve the dev-data home
    // deterministically so early and late IPC reads target the same file.
    if (process.env.JUGGLEWORK_DEV_MODE === "1") {
      return path.join(
        app.getPath("userData"),
        "jugglework-dev-data",
        "home",
        ".config",
        "jugglework",
        "desktop-bootstrap.json",
      );
    }
    return DEFAULT_DESKTOP_BOOTSTRAP_PATH;
  }

  function legacyDesktopBootstrapPath() {
    const primary = desktopBootstrapPath();
    if (primary === DEFAULT_DESKTOP_BOOTSTRAP_PATH && LEGACY_DESKTOP_BOOTSTRAP_PATH !== primary) {
      return LEGACY_DESKTOP_BOOTSTRAP_PATH;
    }
    return null;
  }

  function workspaceStatePath() {
    return path.join(app.getPath("userData"), "jugglework-workspaces.json");
  }

  function juggleworkServerTokenStorePath() {
    return path.join(app.getPath("userData"), "jugglework-server-tokens.json");
  }

  function juggleworkServerConfigPath() {
    const env = process.env.JUGGLEWORK_DEV_MODE === "1"
      ? { ...process.env, ...resolveDevModePaths(app.getPath("userData")) }
      : process.env;
    return resolveJuggleWorkServerConfigPath(env);
  }

  // Earlier Electron alpha builds copied Tauri's jugglework-workspaces.json into
  // an Electron-only workspace-state.json. Keep importing that file when the
  // shared canonical file is missing, but write jugglework-workspaces.json going
  // forward so Tauri rollback and Electron both read the same desktop state.
  function legacyElectronWorkspaceStatePath() {
    return path.join(app.getPath("userData"), "workspace-state.json");
  }

  async function migrateLegacyElectronWorkspaceStateIfNeeded() {
    const current = workspaceStatePath();
    const legacy = legacyElectronWorkspaceStatePath();
    try {
      if (existsSync(current)) return false;
      if (!existsSync(legacy)) return false;
      await mkdir(path.dirname(current), { recursive: true });
      const raw = await readFile(legacy, "utf8");
      await writeFile(current, raw, "utf8");
      console.info("[migration] copied workspace-state.json to jugglework-workspaces.json");
      return true;
    } catch (error) {
      console.warn("[migration] legacy Electron workspace-state copy failed", error);
      return false;
    }
  }

  function normalizeDesktopBootstrapConfig(input) {
    const baseUrl = typeof input?.baseUrl === "string" ? input.baseUrl.trim() : "";
    if (!baseUrl) {
      throw new Error("baseUrl is required");
    }

    // The handoff grant is a one-time, short-lived (~5 min) desktop sign-in
    // token written to this machine-local config by the bootstrap CLI. The app
    // exchanges it once on boot and then rewrites this file with `handoff: null`
    // (see den-auth-provider) so it is never reusable. It is intentionally kept
    // in plaintext here because it is single-use and local-only; do not persist
    // long-lived secrets in this file.
    const handoffInput = input?.handoff;
    const handoff = handoffInput && typeof handoffInput === "object"
      ? {
          grant: typeof handoffInput.grant === "string" ? handoffInput.grant.trim() : "",
          denBaseUrl: typeof handoffInput.denBaseUrl === "string" ? handoffInput.denBaseUrl.trim() : "",
          orgId: typeof handoffInput.orgId === "string" ? handoffInput.orgId.trim() : "",
          orgName: typeof handoffInput.orgName === "string" ? handoffInput.orgName.trim() : "",
          orgSlug: typeof handoffInput.orgSlug === "string" ? handoffInput.orgSlug.trim() : "",
          skillId: typeof handoffInput.skillId === "string" ? handoffInput.skillId.trim() : "",
          skillTitle: typeof handoffInput.skillTitle === "string" ? handoffInput.skillTitle.trim() : "",
          createdAt: typeof handoffInput.createdAt === "string" ? handoffInput.createdAt.trim() : "",
        }
      : null;
    const normalizedHandoff = handoff?.grant && handoff.denBaseUrl && handoff.orgId && handoff.orgName && handoff.skillId && handoff.skillTitle
      ? handoff
      : null;
    const preparedInput = input?.prepared;
    const prepared = preparedInput && typeof preparedInput === "object"
      ? {
          orgId: typeof preparedInput.orgId === "string" ? preparedInput.orgId.trim() : "",
          orgName: typeof preparedInput.orgName === "string" ? preparedInput.orgName.trim() : "",
          orgSlug: typeof preparedInput.orgSlug === "string" ? preparedInput.orgSlug.trim() : "",
          skillId: typeof preparedInput.skillId === "string" ? preparedInput.skillId.trim() : "",
          skillTitle: typeof preparedInput.skillTitle === "string" ? preparedInput.skillTitle.trim() : "",
          skillsDir: typeof preparedInput.skillsDir === "string" ? preparedInput.skillsDir.trim() : "",
          skillPath: typeof preparedInput.skillPath === "string" ? preparedInput.skillPath.trim() : "",
          preparedAt: typeof preparedInput.preparedAt === "string" ? preparedInput.preparedAt.trim() : "",
        }
      : null;
    const normalizedPrepared = prepared?.orgId && prepared.orgName && prepared.skillId && prepared.skillTitle && prepared.skillPath
      ? prepared
      : null;
    const claimLinksInput = Array.isArray(input?.claimLinks) ? input.claimLinks : [];
    const claimLinks = claimLinksInput.flatMap((link) => {
      if (!link || typeof link !== "object") return [];
      const id = typeof link.id === "string" ? link.id.trim() : "";
      const role = typeof link.role === "string" ? link.role.trim() : "";
      const token = typeof link.token === "string" ? link.token.trim() : "";
      const url = typeof link.url === "string" ? link.url.trim() : "";
      const expiresAt = typeof link.expiresAt === "string" ? link.expiresAt.trim() : "";
      return id && role && url && expiresAt ? [{ id, role, ...(token ? { token } : {}), url, expiresAt }] : [];
    });
    const writtenAt = typeof input?.writtenAt === "string" ? input.writtenAt.trim() : "";
    const apiBaseUrl = typeof input?.apiBaseUrl === "string" ? input.apiBaseUrl.trim() : "";
    const brandAppName = typeof input?.brandAppName === "string" ? input.brandAppName.trim().slice(0, 64) : "";
    const brandLogoUrl = typeof input?.brandLogoUrl === "string" ? input.brandLogoUrl.trim() : "";
    const brandIconUrl = typeof input?.brandIconUrl === "string" ? input.brandIconUrl.trim() : "";

    return {
      baseUrl,
      ...(apiBaseUrl ? { apiBaseUrl } : {}),
      requireSignin: forceRequireSignin || input?.requireSignin === true,
      ...(brandAppName ? { brandAppName } : {}),
      ...(brandLogoUrl ? { brandLogoUrl } : {}),
      ...(brandIconUrl ? { brandIconUrl } : {}),
      ...(writtenAt ? { writtenAt } : {}),
      ...(claimLinks.length > 0 ? { claimLinks } : {}),
      ...(normalizedHandoff ? { handoff: normalizedHandoff } : {}),
      ...(normalizedPrepared ? { prepared: normalizedPrepared } : {}),
    };
  }

  function desktopBootstrapCandidateTimeMs(candidate) {
    const writtenAt = typeof candidate.parsed?.writtenAt === "string" ? candidate.parsed.writtenAt.trim() : "";
    const writtenAtMs = writtenAt ? Date.parse(writtenAt) : Number.NaN;
    return Number.isFinite(writtenAtMs) ? writtenAtMs : candidate.mtimeMs;
  }

  function compareDesktopBootstrapCandidates(left, right) {
    const classDifference = Number(!isHostedDesktopBootstrapConfig(left.normalized)) - Number(!isHostedDesktopBootstrapConfig(right.normalized));
    return classDifference || desktopBootstrapCandidateTimeMs(left) - desktopBootstrapCandidateTimeMs(right);
  }

  async function readDesktopBootstrapCandidate(candidatePath) {
    let exists = false;
    let mtimeMs = 0;
    try {
      const stats = await stat(candidatePath);
      exists = true;
      mtimeMs = stats.mtimeMs;
    } catch {
      // Missing paths are normal; keep the read error below for diagnostics.
    }

    try {
      const raw = await readFile(candidatePath, "utf8");
      const parsed = JSON.parse(raw);
      return {
        ok: true,
        path: candidatePath,
        exists: true,
        raw,
        parsed,
        normalized: normalizeDesktopBootstrapConfig(parsed),
        mtimeMs,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        path: candidatePath,
        exists,
        raw: null,
        parsed: null,
        normalized: null,
        mtimeMs,
        error,
      };
    }
  }

  function readDesktopBootstrapCandidateSync(candidatePath) {
    let exists = false;
    let mtimeMs = 0;
    try {
      const stats = statSync(candidatePath);
      exists = true;
      mtimeMs = stats.mtimeMs;
    } catch {
      // Missing paths are normal; keep the read error below for diagnostics.
    }

    try {
      const raw = readFileSync(candidatePath, "utf8");
      const parsed = JSON.parse(raw);
      return {
        ok: true,
        path: candidatePath,
        exists: true,
        raw,
        parsed,
        normalized: normalizeDesktopBootstrapConfig(parsed),
        mtimeMs,
        error: null,
      };
    } catch (error) {
      return {
        ok: false,
        path: candidatePath,
        exists,
        raw: null,
        parsed: null,
        normalized: null,
        mtimeMs,
        error,
      };
    }
  }

  async function migrateLegacyDesktopBootstrapConfig(configPath, legacyCandidate) {
    try {
      await mkdir(path.dirname(configPath), { recursive: true });
      await writeFile(configPath, legacyCandidate.raw, "utf8");
      console.info("[desktop-bootstrap] migrated legacy config", {
        from: legacyCandidate.path,
        to: configPath,
      });
    } catch (migrationError) {
      console.warn("[desktop-bootstrap] legacy config migration failed", migrationError);
    }
  }

  function bundleSearchRoots() {
    const roots = [];
    const override = process.env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR?.trim();
    if (override) roots.push(path.resolve(override));
    for (const name of ["downloads", "desktop"]) {
      try {
        const candidate = app.getPath(name);
        if (candidate) roots.push(candidate);
      } catch {
        // Electron can omit a shell path in constrained environments.
      }
    }
    return Array.from(new Set(roots));
  }

  async function directoryContainsStandardDesktopInstaller(directory) {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.some((entry) => entry.isFile() && STANDARD_DESKTOP_INSTALLER_PATTERN.test(entry.name));
    } catch {
      return false;
    }
  }

  async function bundledDesktopBootstrapPaths() {
    const candidates = [];
    for (const root of bundleSearchRoots()) {
      candidates.push(path.join(root, DESKTOP_BOOTSTRAP_FILENAME));
      try {
        const entries = await readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            candidates.push(path.join(root, entry.name, DESKTOP_BOOTSTRAP_FILENAME));
          }
        }
      } catch {
        // A missing Downloads/Desktop directory is normal in headless runs.
      }
    }
    return Array.from(new Set(candidates));
  }

  async function importBundledDesktopBootstrapConfigIfPreferred() {
    const configPath = desktopBootstrapPath();
    const primary = await readDesktopBootstrapCandidate(configPath);
    const legacyPath = legacyDesktopBootstrapPath();
    const legacy = legacyPath ? await readDesktopBootstrapCandidate(legacyPath) : null;
    const installedCandidates = [primary, legacy].filter((candidate) => candidate?.ok);
    installedCandidates.sort((left, right) => compareDesktopBootstrapCandidates(right, left));
    const installed = installedCandidates[0];
    if (installed && !isHostedDesktopBootstrapConfig(installed.normalized)) return false;

    const bundledCandidates = [];
    for (const candidatePath of await bundledDesktopBootstrapPaths()) {
      if (!(await directoryContainsStandardDesktopInstaller(path.dirname(candidatePath)))) continue;
      const candidate = await readDesktopBootstrapCandidate(candidatePath);
      if (candidate.ok) bundledCandidates.push(candidate);
    }
    bundledCandidates.sort((left, right) => compareDesktopBootstrapCandidates(right, left));
    const newest = bundledCandidates[0];
    if (!newest || (installed && compareDesktopBootstrapCandidates(newest, installed) <= 0)) return false;

    try {
      await writeJsonFileAtomic(configPath, newest.normalized);
      console.info("[desktop-bootstrap] imported organization download bundle", {
        from: newest.path,
        to: configPath,
      });
      return true;
    } catch (error) {
      console.warn("[desktop-bootstrap] organization download import failed", error);
      return false;
    }
  }

  async function getDesktopBootstrapConfig() {
    const configPath = desktopBootstrapPath();
    const primary = await readDesktopBootstrapCandidate(configPath);
    const legacyPath = legacyDesktopBootstrapPath();
    const legacy = legacyPath ? await readDesktopBootstrapCandidate(legacyPath) : null;

    if (primary.ok && legacy?.ok) {
      if (compareDesktopBootstrapCandidates(legacy, primary) > 0) {
        await migrateLegacyDesktopBootstrapConfig(configPath, legacy);
        return { ...legacy.normalized, fromFile: true };
      }
      return { ...primary.normalized, fromFile: true };
    }

    if (primary.ok) return { ...primary.normalized, fromFile: true };

    if (legacy?.ok) {
      await migrateLegacyDesktopBootstrapConfig(configPath, legacy);
      return { ...legacy.normalized, fromFile: true };
    }

    console.warn("[desktop-bootstrap] falling back to defaults", {
      path: configPath,
      error: primary.error instanceof Error ? primary.error.message : String(primary.error),
    });
    return {
      baseUrl: defaultDenBaseUrl,
      requireSignin: defaultRequireSignin,
      fromFile: false,
    };
  }

  function readDesktopBootstrapConfigSync() {
    const configPath = desktopBootstrapPath();
    const primary = readDesktopBootstrapCandidateSync(configPath);
    const legacyPath = legacyDesktopBootstrapPath();
    const legacy = legacyPath ? readDesktopBootstrapCandidateSync(legacyPath) : null;

    if (primary.ok && legacy?.ok) {
      return {
        ...(compareDesktopBootstrapCandidates(legacy, primary) > 0 ? legacy.normalized : primary.normalized),
        fromFile: true,
      };
    }

    if (primary.ok) return { ...primary.normalized, fromFile: true };
    if (legacy?.ok) return { ...legacy.normalized, fromFile: true };

    return {
      baseUrl: defaultDenBaseUrl,
      requireSignin: defaultRequireSignin,
      fromFile: false,
    };
  }

  async function debugDesktopBootstrapConfig() {
    const configPath = desktopBootstrapPath();
    const legacyPath = legacyDesktopBootstrapPath();
    const result = {
      path: configPath,
      legacyPath,
      legacyExists: legacyPath ? existsSync(legacyPath) : false,
      home: os.homedir(),
      envHome: process.env.HOME ?? null,
      envOverride: process.env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH ?? null,
      exists: existsSync(configPath),
      raw: null,
      parsed: null,
      normalized: null,
      error: null,
    };

    try {
      result.raw = await readFile(configPath, "utf8");
      result.parsed = JSON.parse(result.raw);
      result.normalized = normalizeDesktopBootstrapConfig(result.parsed);
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error);
    }

    return result;
  }

  async function setDesktopBootstrapConfig(config) {
    const normalized = normalizeDesktopBootstrapConfig(config);
    const outputPath = desktopBootstrapPath();
    const stamped = { ...normalized, writtenAt: new Date().toISOString() };
    await writeJsonFileAtomic(outputPath, stamped);
    return stamped;
  }

  async function clearDesktopBootstrapFiles() {
    await rm(desktopBootstrapPath(), { force: true });
    const legacyPath = legacyDesktopBootstrapPath();
    if (legacyPath) {
      await rm(legacyPath, { force: true });
    }
  }

  async function clearDesktopBootstrapConfig() {
    await clearDesktopBootstrapFiles();
    return undefined;
  }

  function defaultWorkspaceJuggleWorkConfig(workspacePath, preset = null) {
    return {
      version: 1,
      workspace: workspacePath
        ? {
            name: path.basename(workspacePath) || "Workspace",
            createdAt: Date.now(),
            preset: preset || null,
          }
        : null,
      authorizedRoots: workspacePath ? [workspacePath] : [],
      reload: null,
    };
  }

  async function normalizeLocalWorkspacePath(rawPath) {
    const trimmed = String(rawPath ?? "").trim();
    if (!trimmed) return "";
    const expanded = trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
    const resolved = path.resolve(expanded);
    return realpath(resolved).catch(() => resolved);
  }

  function normalizeWorkspacePathKey(value) {
    const trimmed = String(value ?? "").trim();
    return trimmed ? path.resolve(trimmed).replace(/\\/g, "/").toLowerCase() : "";
  }

  function normalizeRecoveredWorkspacePath(value) {
    const trimmed = String(value ?? "").trim();
    if (!trimmed) return "";
    if (process.platform !== "win32") return trimmed;
    return trimmed
      .replace(/^\\\\\?\\UNC\\/i, "\\\\")
      .replace(/^\\\\\?\\/i, "")
      .replace(/^\/\/\?\/UNC\//i, "//")
      .replace(/^\/\/\?\//i, "")
      .replace(/\//g, "\\");
  }

  function isRecord(value) {
    return typeof value === "object" && value !== null;
  }

  async function recoverWorkspacesFromTokenStore() {
    const store = await readJsonFile(juggleworkServerTokenStorePath(), null);
    if (!isRecord(store) || !isRecord(store.workspaces)) return [];

    const candidates = [];
    for (const [rawPath, entry] of Object.entries(store.workspaces)) {
      const normalizedInput = normalizeRecoveredWorkspacePath(rawPath);
      if (!normalizedInput) continue;
      const workspacePath = await normalizeLocalWorkspacePath(normalizedInput);
      if (!(await pathExists(workspacePath))) continue;
      candidates.push({
        path: workspacePath,
        updatedAt: isRecord(entry) && typeof entry.updatedAt === "number" ? entry.updatedAt : 0,
      });
    }

    candidates.sort((left, right) => right.updatedAt - left.updatedAt);
    const seen = new Set();
    return candidates.flatMap((candidate) => {
      const key = normalizeWorkspacePathKey(candidate.path);
      if (!key || seen.has(key)) return [];
      seen.add(key);
      return [normalizeWorkspaceEntry({
        id: localWorkspaceId(candidate.path),
        name: path.basename(candidate.path) || "Workspace",
        displayName: path.basename(candidate.path) || "Workspace",
        path: candidate.path,
        preset: "starter",
        workspaceType: "local",
      })];
    });
  }

  async function forgetWorkspaceToken(workspacePath) {
    const workspaceKey = normalizeWorkspacePathKey(workspacePath);
    if (!workspaceKey) return;

    const store = await readJsonFile(juggleworkServerTokenStorePath(), null);
    if (!isRecord(store) || !isRecord(store.workspaces)) return;

    const workspaces = { ...store.workspaces };
    let changed = false;
    for (const storedPath of Object.keys(workspaces)) {
      if (normalizeWorkspacePathKey(normalizeRecoveredWorkspacePath(storedPath)) !== workspaceKey) continue;
      delete workspaces[storedPath];
      changed = true;
    }
    if (changed) {
      await writeJsonFileAtomic(juggleworkServerTokenStorePath(), { ...store, workspaces });
    }
  }

  async function recoverWorkspacesFromServerConfig() {
    const config = await readJsonFile(juggleworkServerConfigPath(), null);
    if (!isRecord(config) || !Array.isArray(config.workspaces)) return [];

    const seen = new Set();
    const workspaces = [];
    for (const entry of config.workspaces) {
      if (!isRecord(entry)) continue;
      const workspaceType = entry.workspaceType === "remote" ? "remote" : "local";
      const rawPath = typeof entry.path === "string" ? entry.path.trim() : "";
      const normalizedPath = workspaceType === "local"
        ? await normalizeLocalWorkspacePath(normalizeRecoveredWorkspacePath(rawPath))
        : rawPath;
      if (workspaceType === "local" && (!normalizedPath || !(await pathExists(normalizedPath)))) continue;

      const baseUrl = typeof entry.baseUrl === "string" ? entry.baseUrl.trim() : "";
      const directory = typeof entry.directory === "string" && entry.directory.trim() ? entry.directory.trim() : null;
      const remoteType = entry.remoteType === "opencode" ? "opencode" : "jugglework";
      const juggleworkWorkspaceId = typeof entry.juggleworkWorkspaceId === "string" ? entry.juggleworkWorkspaceId.trim() : "";
      const id = typeof entry.id === "string" && entry.id.trim()
        ? entry.id.trim()
        : workspaceType === "remote"
          ? remoteType === "jugglework"
            ? juggleworkRemoteWorkspaceId(baseUrl, juggleworkWorkspaceId)
            : remoteWorkspaceId(baseUrl, directory)
          : localWorkspaceId(normalizedPath);
      const key = workspaceType === "remote" ? id : normalizeWorkspacePathKey(normalizedPath);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      workspaces.push(normalizeWorkspaceEntry({
        ...entry,
        id,
        path: normalizedPath,
        name: typeof entry.name === "string" && entry.name.trim()
          ? entry.name.trim()
          : path.basename(normalizedPath) || "Workspace",
        displayName: typeof entry.displayName === "string" ? entry.displayName : undefined,
        preset: typeof entry.preset === "string" && entry.preset.trim() ? entry.preset.trim() : "starter",
        workspaceType,
        ...(workspaceType === "remote" ? { remoteType, baseUrl, directory } : {}),
      }));
    }
    return workspaces;
  }

  async function recoverWorkspacesFromKnownState() {
    const fromServerConfig = await recoverWorkspacesFromServerConfig();
    if (fromServerConfig.length > 0) return fromServerConfig;
    return recoverWorkspacesFromTokenStore();
  }

  function stableWorkspaceId(value) {
    return `ws_${createHash("sha256").update(String(value)).digest("hex").slice(0, 12)}`;
  }

  function localWorkspaceId(workspacePath) {
    return stableWorkspaceId(workspacePath);
  }

  function remoteWorkspaceId(baseUrl, directory) {
    const key = String(directory ?? "").trim()
      ? `remote::${baseUrl}::${String(directory).trim()}`
      : `remote::${baseUrl}`;
    return stableWorkspaceId(key);
  }

  function parseJuggleWorkWorkspaceIdFromUrl(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      const segments = url.pathname.split("/").filter(Boolean);
      const workspaceIndex = segments.indexOf("workspace");
      const legacyIndex = segments.indexOf("w");
      const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
      return mountIndex >= 0 && segments[mountIndex + 1]
        ? decodeURIComponent(segments[mountIndex + 1])
        : null;
    } catch {
      const match = raw.match(/\/(?:workspace|w)\/([^/?#]+)/);
      if (!match?.[1]) return null;
      try {
        return decodeURIComponent(match[1]);
      } catch {
        return match[1];
      }
    }
  }

  function stripJuggleWorkWorkspaceMount(input) {
    const raw = String(input ?? "").trim();
    if (!raw) return null;
    try {
      const url = new URL(raw);
      const segments = url.pathname.split("/").filter(Boolean);
      const workspaceIndex = segments.indexOf("workspace");
      const legacyIndex = segments.indexOf("w");
      const mountIndex = workspaceIndex >= 0 ? workspaceIndex : legacyIndex;
      if (mountIndex >= 0 && segments[mountIndex + 1]) {
        const prefix = segments.slice(0, mountIndex).join("/");
        url.pathname = prefix ? `/${prefix}` : "/";
      }
      return url.toString().replace(/\/+$/, "");
    } catch {
      return raw.replace(/\/(?:workspace|w)\/[^/?#]+.*$/, "").replace(/\/+$/, "") || raw;
    }
  }

  function juggleworkRemoteWorkspaceId(hostUrl, workspaceId) {
    const remoteWorkspaceId = String(workspaceId ?? "").trim() || parseJuggleWorkWorkspaceIdFromUrl(hostUrl);
    if (remoteWorkspaceId) return `rem_${remoteWorkspaceId}`;
    return `rem_${createHash("sha256").update(`jugglework::${hostUrl}`).digest("hex").slice(0, 12)}`;
  }

  async function fetchJuggleWorkWorkspaceList(hostUrl, token, hostToken) {
    const url = `${String(hostUrl ?? "").replace(/\/+$/, "")}/workspaces`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    const headers = new Headers();
    const bearerToken = String(token ?? "").trim();
    const hostAuthToken = String(hostToken ?? "").trim();
    if (bearerToken) headers.set("Authorization", `Bearer ${bearerToken}`);
    if (hostAuthToken) headers.set("X-JuggleWork-Host-Token", hostAuthToken);

    try {
      const electron = await import("electron").catch(() => null);
      const fetcher = typeof electron?.net?.fetch === "function" ? electron.net.fetch.bind(electron.net) : fetch;
      const response = await fetcher(url, {
        headers,
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`JuggleWork workspace discovery failed (${response.status} ${response.statusText || "HTTP error"})`);
      }
      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  async function discoverJuggleWorkWorkspace({ hostUrl, token, hostToken, directory }) {
    const list = await fetchJuggleWorkWorkspaceList(hostUrl, token, hostToken);
    return selectJuggleWorkWorkspaceForConnection(list, directory);
  }

  function normalizeWorkspaceEntry(input) {
    return {
      id: String(input.id),
      name: String(input.name ?? "Workspace"),
      path: String(input.path ?? ""),
      preset: String(input.preset ?? "starter"),
      workspaceType: input.workspaceType === "remote" ? "remote" : "local",
      ...(input.fileAssistantManaged === true ? { fileAssistantManaged: true } : {}),
      ...(input.hidden === true ? { hidden: true } : {}),
      ...motionRegistration(input),
      ...(input.workspaceType !== 'remote' && !input.hidden && input.projectType === 'game' && input.gameProjectId
        ? { projectType: 'game', gameProjectId: input.gameProjectId } : {}),
      remoteType: input.remoteType ?? null,
      baseUrl: input.baseUrl ?? null,
      directory: input.directory ?? null,
      displayName: input.displayName ?? null,
      juggleworkHostUrl: input.juggleworkHostUrl ?? null,
      juggleworkToken: input.juggleworkToken ?? null,
      juggleworkClientToken: input.juggleworkClientToken ?? null,
      juggleworkHostToken: input.juggleworkHostToken ?? null,
      juggleworkWorkspaceId: input.juggleworkWorkspaceId ?? null,
      juggleworkWorkspaceName: input.juggleworkWorkspaceName ?? null,
      sandboxBackend: input.sandboxBackend ?? null,
      sandboxRunId: input.sandboxRunId ?? null,
      sandboxContainerName: input.sandboxContainerName ?? null,
    };
  }

  function isOrdinaryWorkspace(workspace) {
    return !workspace.fileAssistantManaged && !workspace.hidden;
  }

  async function readWorkspaceJuggleWorkConfig(workspacePath) {
    const juggleworkPath = path.join(workspacePath, ".opencode", "jugglework.json");
    if (!(await pathExists(juggleworkPath))) {
      return defaultWorkspaceJuggleWorkConfig(workspacePath);
    }
    const raw = await readFile(juggleworkPath, "utf8");
    return JSON.parse(raw);
  }

  async function writeWorkspaceJuggleWorkConfig(workspacePath, config) {
    const juggleworkPath = path.join(workspacePath, ".opencode", "jugglework.json");
    await mkdir(path.dirname(juggleworkPath), { recursive: true });
    await writeFile(juggleworkPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    return execResult(true, `Wrote ${juggleworkPath}`);
  }

  async function writeWorkspaceState(nextState) {
    const outputPath = workspaceStatePath();
    const workspaces = Array.isArray(nextState?.workspaces) ? nextState.workspaces : [];
    const ordinarySelection = (id) => workspaces.some((workspace) => workspace.id === id && !isOrdinaryWorkspace(workspace))
      ? workspaces.find(isOrdinaryWorkspace)?.id ?? "" : id;
    const selectedId = ordinarySelection(String(nextState?.selectedId ?? nextState?.activeId ?? ""));
    const watchedId = ordinarySelection(typeof nextState?.watchedId === "string" ? nextState.watchedId : "");
    const output = {
      ...nextState,
      // Tauri's Rust state uses selectedWorkspaceId/watchedWorkspaceId on disk
      // with activeId as a legacy alias. Keep Electron's selectedId/watchedId
      // too so older Electron builds can still read the same file.
      selectedId,
      selectedWorkspaceId: selectedId,
      watchedId: watchedId || null,
      watchedWorkspaceId: watchedId,
      activeId: selectedId || null,
    };
    await writeJsonFileAtomic(outputPath, output);
    return output;
  }

  async function readWorkspaceState() {
    const workspaceStateExists = existsSync(workspaceStatePath());
    const state = await readJsonFile(workspaceStatePath(), EMPTY_WORKSPACE_LIST);
    let selectedId =
      typeof state?.selectedId === "string"
        ? state.selectedId
        : typeof state?.selectedWorkspaceId === "string"
          ? state.selectedWorkspaceId
          : typeof state?.activeId === "string"
            ? state.activeId
            : "";
    let watchedId =
      typeof state?.watchedId === "string"
        ? state.watchedId
        : typeof state?.watchedWorkspaceId === "string"
          ? state.watchedWorkspaceId
          : null;
    let activeId = typeof state?.activeId === "string" ? state.activeId : null;
    let workspaces = Array.isArray(state?.workspaces) ? state.workspaces : [];
    let changed = false;
    if (!workspaceStateExists && process.env.JUGGLEWORK_DESKTOP_DISABLE_WORKSPACE_RECOVERY !== "1") {
      const recoveredWorkspaces = await recoverWorkspacesFromKnownState();
      if (recoveredWorkspaces.length > 0) {
        const selectedWorkspace = recoveredWorkspaces.find(isOrdinaryWorkspace);
        console.info("[migration] recovered desktop workspaces from persisted JuggleWork state", {
          count: recoveredWorkspaces.length,
          selectedWorkspaceId: selectedWorkspace?.id ?? null,
        });
        selectedId = selectedWorkspace?.id ?? "";
        watchedId = selectedWorkspace?.id ?? null;
        activeId = selectedWorkspace?.id ?? null;
        workspaces = recoveredWorkspaces;
        changed = true;
      }
    }
    const idMap = new Map();
    const migratedWorkspaces = workspaces.map((entry) => {
      const workspace = entry && typeof entry === "object" ? entry : normalizeWorkspaceEntry(entry ?? {});
      if (workspace.workspaceType !== "remote" || workspace.remoteType !== "jugglework") return workspace;

      const remoteWorkspaceId = String(workspace.juggleworkWorkspaceId ?? "").trim()
        || parseJuggleWorkWorkspaceIdFromUrl(workspace.juggleworkHostUrl)
        || parseJuggleWorkWorkspaceIdFromUrl(workspace.baseUrl);
      if (!remoteWorkspaceId) return workspace;

      const hostUrl = stripJuggleWorkWorkspaceMount(workspace.juggleworkHostUrl) || stripJuggleWorkWorkspaceMount(workspace.baseUrl);
      const nextId = juggleworkRemoteWorkspaceId(hostUrl ?? workspace.baseUrl, remoteWorkspaceId);
      idMap.set(workspace.id, nextId);
      const nextWorkspace = {
        ...workspace,
        id: nextId,
        baseUrl: hostUrl,
        juggleworkWorkspaceId: remoteWorkspaceId,
        juggleworkHostUrl: hostUrl,
      };
      if (workspace.id !== nextWorkspace.id || workspace.baseUrl !== nextWorkspace.baseUrl || workspace.juggleworkWorkspaceId !== nextWorkspace.juggleworkWorkspaceId || workspace.juggleworkHostUrl !== nextWorkspace.juggleworkHostUrl) {
        changed = true;
      }
      return nextWorkspace;
    });
    // Older desktop state can contain multiple JuggleWork remote entries that
    // normalize to the same rem_<workspaceId> after stripping worker mounts.
    // Collapse them here so React never receives duplicate workspace keys.
    const workspaceIndexById = new Map();
    const dedupedWorkspaces = [];
    for (const workspace of migratedWorkspaces) {
      const workspaceId = String(workspace?.id ?? "").trim();
      if (!workspaceId) {
        dedupedWorkspaces.push(workspace);
        continue;
      }
      const existingIndex = workspaceIndexById.get(workspaceId);
      if (existingIndex === undefined) {
        workspaceIndexById.set(workspaceId, dedupedWorkspaces.length);
        dedupedWorkspaces.push(workspace);
        continue;
      }
      // Keep the later entry: normal mutations replace-then-push refreshed
      // remote workspaces, and there is no persisted updatedAt to compare.
      dedupedWorkspaces[existingIndex] = workspace;
      changed = true;
    }

    const migratedSelectedId = idMap.get(selectedId) ?? selectedId;
    const migratedWatchedId = watchedId ? idMap.get(watchedId) ?? watchedId : null;
    const migratedActiveId = activeId ? idMap.get(activeId) ?? activeId : null;
    if (migratedSelectedId !== selectedId || migratedWatchedId !== watchedId || migratedActiveId !== activeId) changed = true;

    // A workspace can be removed by an older build, an interrupted migration,
    // or an external state repair while its selection aliases are left behind.
    // Never let those dangling IDs prevent the desktop runtime from booting.
    const workspaceIds = new Set(
      dedupedWorkspaces
        .filter(isOrdinaryWorkspace)
        .map((workspace) => String(workspace?.id ?? "").trim())
        .filter(Boolean),
    );
    const fallbackWorkspaceId = String(
      dedupedWorkspaces.find((workspace) => isOrdinaryWorkspace(workspace) && String(workspace?.id ?? "").trim())?.id ?? "",
    ).trim();
    const resolvedSelectedId = workspaceIds.has(migratedSelectedId)
      ? migratedSelectedId
      : workspaceIds.has(migratedActiveId)
        ? migratedActiveId
        : fallbackWorkspaceId;
    const resolvedWatchedId = migratedWatchedId && workspaceIds.has(migratedWatchedId)
      ? migratedWatchedId
      : resolvedSelectedId || null;
    const resolvedActiveId = resolvedSelectedId || null;
    if (
      resolvedSelectedId !== migratedSelectedId
      || resolvedWatchedId !== migratedWatchedId
      || resolvedActiveId !== migratedActiveId
    ) {
      console.warn("[workspace] repaired dangling desktop workspace selection", {
        selectedWorkspaceId: migratedSelectedId || null,
        activeWorkspaceId: migratedActiveId,
        watchedWorkspaceId: migratedWatchedId,
        fallbackWorkspaceId: resolvedSelectedId || null,
      });
      changed = true;
    }

    const nextState = {
      selectedId: resolvedSelectedId,
      watchedId: resolvedWatchedId,
      activeId: resolvedActiveId,
      workspaces: dedupedWorkspaces,
    };

    if (changed) {
      return writeWorkspaceState(nextState);
    }
    return nextState;
  }

  async function syncGameWorkspaces(entries) {
    const games = entries.filter(w => w.projectType === 'game' && w.gameProjectId && !w.hidden && w.workspaceType === 'local');
    if (!games.length) return;
    const state = await readWorkspaceState();
    let changed = false;
    for (const { id, name, path, preset, gameProjectId } of games) {
      const old = state.workspaces.find(w => w.id === id);
      if (!old) {
        state.workspaces.push(normalizeWorkspaceEntry({ id, name, path, preset, projectType: 'game', gameProjectId }));
      } else {
        if (old.path !== path || old.workspaceType === 'remote' || old.fileAssistantManaged ||
            (!old.hidden && old.projectType === 'game' && old.gameProjectId === gameProjectId)) continue;
        delete old.hidden;
        delete old.motionProjectId;
        Object.assign(old, { projectType: 'game', gameProjectId });
      }
      changed = true;
    }
    if (changed) await writeWorkspaceState(state);
  }

  async function mutateWorkspaceState(mutator) {
    const current = await readWorkspaceState();
    const next = await mutator({ ...current, workspaces: [...current.workspaces] });
    // 普通更新/重新登记不负责解除 Server 分配的内部分类。
    const currentById = new Map(current.workspaces.map((workspace) => [workspace.id, workspace]));
    next.workspaces = next.workspaces.map((workspace) => ({
      ...workspace,
      ...(currentById.get(workspace.id)?.fileAssistantManaged === true ? { fileAssistantManaged: true } : {}),
      ...(currentById.get(workspace.id)?.hidden === true ? { hidden: true } : {}),
      ...(currentById.get(workspace.id)?.projectType === 'game' && currentById.get(workspace.id).path === workspace.path
        ? { projectType: 'game', gameProjectId: currentById.get(workspace.id).gameProjectId } : {}),
    }));
    return writeWorkspaceState(next);
  }

  async function listLocalWorkspacePaths() {
    return (await readWorkspaceState())
      .workspaces
      .filter((entry) => entry?.workspaceType !== "remote")
      .map((entry) => String(entry?.path ?? "").trim())
      .filter(Boolean);
  }

  function workspacePathKey(workspace) {
    return normalizeWorkspacePathKey(workspace.path);
  }

  async function setSelectedWorkspace(workspaceId) {
    return mutateWorkspaceState((state) => {
      state.selectedId = workspaceId;
      state.activeId = workspaceId || null;
      return state;
    });
  }

  async function setRuntimeActiveWorkspace(workspaceId) {
    return mutateWorkspaceState((state) => {
      state.watchedId = typeof workspaceId === "string" && workspaceId.trim() ? workspaceId : null;
      return state;
    });
  }

  async function createWorkspace(input = {}) {
    const rawFolderPath = String(input.folderPath ?? "").trim();
    if (!rawFolderPath) throw new Error("folderPath is required");
    const folderPath = await normalizeLocalWorkspacePath(rawFolderPath);
    await mkdir(folderPath, { recursive: true });
    const preset = String(input.preset ?? "starter");
    const requestedWorkspaceId = String(input.workspaceId ?? "").trim();
    const workspace = normalizeWorkspaceEntry({
      // TIPS: 服务端工作区注册表是 ID 的权威来源。显式传入 ID 可避免
      // Electron realpath 与服务端 path.resolve 对符号链接归一化不同。
      id: requestedWorkspaceId || localWorkspaceId(folderPath),
      name: String(input.name ?? (path.basename(folderPath) || "Workspace")),
      displayName: String(input.name ?? (path.basename(folderPath) || "Workspace")),
      path: folderPath,
      preset,
      workspaceType: "local",
    });
    await mkdir(path.join(folderPath, ".opencode"), { recursive: true });
    const juggleworkConfigPath = path.join(folderPath, ".opencode", "jugglework.json");
    if (!(await pathExists(juggleworkConfigPath))) {
      await writeWorkspaceJuggleWorkConfig(folderPath, defaultWorkspaceJuggleWorkConfig(folderPath, preset));
    }

    return mutateWorkspaceState(async (state) => {
      const key = workspacePathKey(workspace);
      const previous = state.workspaces.find(entry => entry.workspaceType !== "remote" && workspacePathKey(entry) === key);
      if (!requestedWorkspaceId && previous?.projectType) workspace.id = previous.id;
      if (state.workspaces.some(entry => entry.id === workspace.id && entry.workspaceType === "remote")) {
        throw new Error("Local workspace ID conflicts with a remote workspace");
      }
      if (previous?.projectType === "game") {
        Object.assign(workspace, { projectType: "game", gameProjectId: previous.gameProjectId });
      } else if ((!previous || isOrdinaryWorkspace(previous)) && isOrdinaryWorkspace(input) &&
                 input.workspaceType !== "remote" && input.projectType !== "game") {
        const motion = motionRegistration(input) ?? motionRegistration(previous) ??
          (input.projectType == null ? await detectMotion(folderPath) : null);
        if (motion) Object.assign(workspace, motion);
      }
      state.workspaces = state.workspaces.filter(
        (entry) => entry.workspaceType === "remote" || (entry.id !== workspace.id && normalizeWorkspacePathKey(entry.path) !== key),
      );
      state.workspaces.push(workspace);
      if (input.registerOnly !== true) {
        state.selectedId = workspace.id;
        state.activeId = workspace.id;
        state.watchedId = workspace.id;
      }
      return state;
    });
  }

  async function createRemoteWorkspace(input = {}) {
    const baseUrl = String(input.baseUrl ?? "").trim();
    if (!baseUrl) throw new Error("baseUrl is required");
    if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
      throw new Error("baseUrl must start with http:// or https://");
    }
    const remoteType = input.remoteType === "opencode" ? "opencode" : "jugglework";
    const directory = typeof input.directory === "string" && input.directory.trim() ? input.directory.trim() : null;
    const rawJuggleWorkHostUrl = typeof input.juggleworkHostUrl === "string" && input.juggleworkHostUrl.trim()
      ? input.juggleworkHostUrl.trim()
      : null;
    const juggleworkHostUrl = remoteType === "jugglework"
      ? stripJuggleWorkWorkspaceMount(rawJuggleWorkHostUrl ?? baseUrl)
      : rawJuggleWorkHostUrl;
    const juggleworkWorkspaceId = typeof input.juggleworkWorkspaceId === "string" && input.juggleworkWorkspaceId.trim()
      ? input.juggleworkWorkspaceId.trim()
      : remoteType === "jugglework"
        ? parseJuggleWorkWorkspaceIdFromUrl(rawJuggleWorkHostUrl) || parseJuggleWorkWorkspaceIdFromUrl(baseUrl)
        : null;
    let resolvedJuggleWorkWorkspaceId = juggleworkWorkspaceId;
    let resolvedJuggleWorkWorkspaceName = input.juggleworkWorkspaceName ?? null;
    if (remoteType === "jugglework" && !resolvedJuggleWorkWorkspaceId) {
      const discovered = await discoverJuggleWorkWorkspace({
        hostUrl: juggleworkHostUrl ?? baseUrl,
        token: input.juggleworkToken,
        hostToken: input.juggleworkHostToken,
        directory,
      });
      if (!discovered?.id) {
        throw new Error(
          directory
            ? `JuggleWork server has no workspace matching ${directory}.`
            : "JuggleWork server returned no workspaces.",
        );
      }
      resolvedJuggleWorkWorkspaceId = String(discovered.id).trim();
      resolvedJuggleWorkWorkspaceName = juggleworkWorkspaceDisplayName(discovered);
    }
    const id = remoteType === "jugglework"
      ? juggleworkRemoteWorkspaceId(juggleworkHostUrl ?? baseUrl, resolvedJuggleWorkWorkspaceId)
      : remoteWorkspaceId(baseUrl, directory);
    const workspace = normalizeWorkspaceEntry({
      id,
      name: String(input.displayName ?? resolvedJuggleWorkWorkspaceName ?? "Remote workspace"),
      displayName: input.displayName ?? null,
      path: directory ?? "",
      preset: "remote",
      workspaceType: "remote",
      remoteType,
      baseUrl: remoteType === "jugglework" ? (juggleworkHostUrl ?? baseUrl) : baseUrl,
      directory,
      juggleworkHostUrl,
      juggleworkToken: input.juggleworkToken ?? null,
      juggleworkClientToken: input.juggleworkClientToken ?? null,
      juggleworkHostToken: input.juggleworkHostToken ?? null,
      juggleworkWorkspaceId: resolvedJuggleWorkWorkspaceId,
      juggleworkWorkspaceName: resolvedJuggleWorkWorkspaceName,
      sandboxBackend: input.sandboxBackend ?? null,
      sandboxRunId: input.sandboxRunId ?? null,
      sandboxContainerName: input.sandboxContainerName ?? null,
    });
    return mutateWorkspaceState((state) => {
      state.workspaces = state.workspaces.filter((entry) => entry.id !== workspace.id);
      state.workspaces.push(workspace);
      state.selectedId = workspace.id;
      state.activeId = workspace.id;
      return state;
    });
  }

  async function updateRemoteWorkspace(input = {}) {
    const workspaceId = String(input.workspaceId ?? "").trim();
    if (!workspaceId) throw new Error("workspaceId is required");
    const { workspaceId: _workspaceId, ...patch } = input;
    return mutateWorkspaceState(async (state) => {
      const existing = state.workspaces.find((entry) => entry.id === workspaceId);
      if (!existing) return state;

      let nextWorkspace = { ...existing, ...patch };
      const nextRemoteType = nextWorkspace.remoteType === "opencode" ? "opencode" : "jugglework";
      if (nextRemoteType === "jugglework") {
        const rawHostUrl = typeof nextWorkspace.juggleworkHostUrl === "string" && nextWorkspace.juggleworkHostUrl.trim()
          ? nextWorkspace.juggleworkHostUrl.trim()
          : null;
        const nextBaseUrl = String(nextWorkspace.baseUrl ?? "").trim();
        const hostUrl = stripJuggleWorkWorkspaceMount(rawHostUrl ?? nextBaseUrl);
        const directory = typeof nextWorkspace.directory === "string" && nextWorkspace.directory.trim()
          ? nextWorkspace.directory.trim()
          : null;
        const parsedWorkspaceId = parseJuggleWorkWorkspaceIdFromUrl(rawHostUrl) || parseJuggleWorkWorkspaceIdFromUrl(nextBaseUrl);
        let remoteWorkspaceId = parsedWorkspaceId || (
          typeof nextWorkspace.juggleworkWorkspaceId === "string" && nextWorkspace.juggleworkWorkspaceId.trim()
            ? nextWorkspace.juggleworkWorkspaceId.trim()
            : null
        );
        let remoteWorkspaceName = nextWorkspace.juggleworkWorkspaceName ?? null;
        if (!remoteWorkspaceId) {
          const discovered = await discoverJuggleWorkWorkspace({
            hostUrl: hostUrl ?? nextBaseUrl,
            token: nextWorkspace.juggleworkToken,
            hostToken: nextWorkspace.juggleworkHostToken,
            directory,
          });
          if (!discovered?.id) {
            throw new Error(
              directory
                ? `JuggleWork server has no workspace matching ${directory}.`
                : "JuggleWork server returned no workspaces.",
            );
          }
          remoteWorkspaceId = String(discovered.id).trim();
          remoteWorkspaceName = juggleworkWorkspaceDisplayName(discovered);
        }
        const nextId = juggleworkRemoteWorkspaceId(hostUrl ?? nextBaseUrl, remoteWorkspaceId);
        nextWorkspace = normalizeWorkspaceEntry({
          ...nextWorkspace,
          id: nextId,
          baseUrl: hostUrl ?? nextBaseUrl,
          juggleworkHostUrl: hostUrl,
          directory,
          remoteType: "jugglework",
          juggleworkWorkspaceId: remoteWorkspaceId,
          juggleworkWorkspaceName: remoteWorkspaceName,
        });
        if (nextId !== workspaceId) {
          if (state.selectedId === workspaceId) state.selectedId = nextId;
          if (state.activeId === workspaceId) state.activeId = nextId;
          if (state.watchedId === workspaceId) state.watchedId = nextId;
        }
      }

      state.workspaces = state.workspaces.map((entry) =>
        entry.id === workspaceId ? nextWorkspace : entry,
      );
      return state;
    });
  }

  async function updateWorkspaceDisplayName(input = {}) {
    const workspaceId = String(input.workspaceId ?? "").trim();
    if (!workspaceId) throw new Error("workspaceId is required");
    return mutateWorkspaceState((state) => {
      state.workspaces = state.workspaces.map((entry) =>
        entry.id === workspaceId ? { ...entry, displayName: input.displayName ?? null } : entry,
      );
      return state;
    });
  }

  async function forgetWorkspace(workspaceId) {
    if (!workspaceId) throw new Error("workspaceId is required");
    let workspacePath = "";
    const nextState = await mutateWorkspaceState((state) => {
      const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
      if (workspace?.workspaceType !== "remote") workspacePath = String(workspace?.path ?? "");
      state.workspaces = state.workspaces.filter((entry) => entry.id !== workspaceId);
      if (state.selectedId === workspaceId) state.selectedId = "";
      if (state.activeId === workspaceId) state.activeId = null;
      if (state.watchedId === workspaceId) state.watchedId = null;
      return state;
    });
    await forgetWorkspaceToken(workspacePath);
    return nextState;
  }

  async function addAuthorizedRoot(input = {}) {
    const workspacePath = String(input.workspacePath ?? "").trim();
    const authorizedRoot = String(input.folderPath ?? input.authorizedRoot ?? "").trim();
    if (!workspacePath || !authorizedRoot) {
      throw new Error("workspacePath and folderPath are required");
    }
    const config = await readWorkspaceJuggleWorkConfig(workspacePath);
    if (!Array.isArray(config.authorizedRoots)) {
      config.authorizedRoots = [];
    }
    if (!config.authorizedRoots.includes(authorizedRoot)) {
      config.authorizedRoots.push(authorizedRoot);
    }
    return writeWorkspaceJuggleWorkConfig(workspacePath, config);
  }

  async function exportConfig(input = {}) {
    const workspaceId = String(input.workspaceId ?? "").trim();
    const outputPath = String(input.outputPath ?? "").trim();
    if (!workspaceId) throw new Error("workspaceId is required");
    if (!outputPath) throw new Error("outputPath is required");
    const state = await readWorkspaceState();
    const workspace = state.workspaces.find((entry) => entry.id === workspaceId);
    if (!workspace) throw new Error("Unknown workspaceId");
    return exportWorkspaceConfig({ workspace, outputPath });
  }

  async function importConfig(input = {}) {
    const archivePath = String(input.archivePath ?? "").trim();
    const targetDirRaw = String(input.targetDir ?? "").trim();
    if (!archivePath) throw new Error("archivePath is required");
    if (!targetDirRaw) throw new Error("targetDir is required");
    const targetDir = await normalizeLocalWorkspacePath(targetDirRaw);
    const imported = await importWorkspaceConfig({
      archivePath,
      targetDir,
      name: input.name ?? null,
    });
    const workspace = normalizeWorkspaceEntry({
      id: localWorkspaceId(targetDir),
      name: imported.workspaceName,
      displayName: null,
      path: targetDir,
      preset: imported.preset,
      workspaceType: "local",
    });
    return mutateWorkspaceState((state) => {
      const key = workspacePathKey(workspace);
      state.workspaces = state.workspaces.filter(
        (entry) => entry.id !== workspace.id && normalizeWorkspacePathKey(entry.path) !== key,
      );
      state.workspaces.push(workspace);
      state.selectedId = workspace.id;
      state.activeId = workspace.id;
      state.watchedId = workspace.id;
      return state;
    });
  }

  async function resetJuggleWorkState() {
    await rm(workspaceStatePath(), { force: true });
    await clearDesktopBootstrapFiles();
    return undefined;
  }

  return {
    addAuthorizedRoot,
    createRemoteWorkspace,
    createWorkspace,
    clearDesktopBootstrapConfig,
    debugDesktopBootstrapConfig,
    defaultWorkspaceJuggleWorkConfig,
    exportConfig,
    forgetWorkspace,
    getDesktopBootstrapConfig,
    importConfig,
    importBundledDesktopBootstrapConfigIfPreferred,
    listLocalWorkspacePaths,
    migrateLegacyElectronWorkspaceStateIfNeeded,
    readDesktopBootstrapConfigSync,
    readWorkspaceJuggleWorkConfig,
    readWorkspaceState,
    resetJuggleWorkState,
    setDesktopBootstrapConfig,
    setRuntimeActiveWorkspace,
    setSelectedWorkspace,
    syncGameWorkspaces,
    updateRemoteWorkspace,
    updateWorkspaceDisplayName,
    writeWorkspaceJuggleWorkConfig,
    writeWorkspaceState,
  };
}
