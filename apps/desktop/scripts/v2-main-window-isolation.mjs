import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { acceptanceEnv, ancestorPaths, nativePaths } from "./production-main-acceptance.mjs";

const absolute = (value) => typeof value === "string" && path.isAbsolute(value) &&
  path.resolve(value) === value && !/[\x00-\x1f\x7f]/.test(value);
const info = (name) => lstatSync(name, { bigint: true });
const identity = ({ dev, ino }) => `${dev}:${ino}`;
const denyProfile = () => new Error("Untrusted or non-private v2 main-window profile");

function profileAncestry(root, parent) {
  const uid = process.getuid?.();
  // Match the macOS acceptance boundary; POSIX mode bits alone cannot prove privacy.
  if (process.platform !== "darwin" || !uid || !absolute(root) || !absolute(parent) ||
      root === parent || path.dirname(root) !== parent) throw denyProfile();
  const names = [...ancestorPaths(root).reverse(), root];
  const entries = names.map((name) => {
    const entry = info(name);
    const privateDir = name === root || name === parent;
    if (!entry.isDirectory() || (privateDir
      ? entry.uid !== BigInt(uid) || (entry.mode & 0o7777n) !== 0o700n
      : (entry.uid !== 0n && entry.uid !== BigInt(uid)) || (entry.mode & 0o022n) !== 0n)) throw denyProfile();
    return entry;
  });
  const listing = execFileSync("/bin/ls", ["-dle", ...names], { encoding: "utf8", env: { LC_ALL: "C" }, timeout: 5000 });
  if (/^\s+\d+: /m.test(listing) || realpathSync.native(root) !== root || readdirSync(root).length !== 0) throw denyProfile();
  return entries;
}

// A configured v1 path may not exist yet (e.g. a database). Resolve from its
// longest existing prefix, but fail closed on dangling links or ambiguous I/O.
function legacyPrefix(name) {
  for (let current = name; ; current = path.dirname(current)) {
    try { info(current); }
    catch (error) {
      if (error.code === "ENOENT" && current !== path.dirname(current)) continue;
      throw error;
    }
    return { canonical: realpathSync.native(current), exact: current === name };
  }
}

/** Launcher-only, before seeding/spawning. The launcher creates `trustedParent`
 * and the empty slot with mkdtemp and supplies the real, pre-isolation `legacyHome`
 * and the effective v1 path inventory (including dev paths and overrides outside
 * home, even if not yet created). None of these come from the renderer or profile.
 *
 * Wiring contract: retain exclusive control of the slot; seed only synthetic
 * private paths. Start the child with the planned cwd/env under the
 * production-main-acceptance Seatbelt policy (real home + trusted app artifacts),
 * adding denials for v1 paths outside its private-home rule. Do not use the
 * acceptance seed as a runtime binding or treat the env marker as attestation.
 * In the pre-ready worker, set and verify every native path (logs via
 * setAppLogsPath), install mock keychain and the login-item stub, and resolve
 * the verified v2-only runtime binding before importing the original window
 * host. Keep its standard preload/renderer. A missing or revoked binding is a
 * startup failure, never permission to enter the v1 or isolated-shell path.
 * This plan is a filesystem snapshot, not a sandbox or runtime lease. */
export function prepareV2MainWindowIsolation({ profileRoot, trustedParent, legacyHome, legacyPaths }) {
  let ancestry;
  try { ancestry = profileAncestry(profileRoot, trustedParent); }
  catch { throw denyProfile(); }

  const candidate = identity(ancestry.at(-1));
  const candidateChain = new Set(ancestry.map(identity));
  let overlap;
  try {
    if (!absolute(legacyHome) || !Array.isArray(legacyPaths) || !legacyPaths.length ||
        !info(realpathSync.native(legacyHome)).isDirectory()) throw Error();
    overlap = [legacyHome, ...legacyPaths].some((name) => {
      if (!absolute(name)) throw Error();
      const { canonical, exact } = legacyPrefix(name);
      // File identity catches filesystem aliases (including case-insensitive
      // spellings) without conflating siblings that share a textual prefix.
      if (exact && candidateChain.has(identity(info(canonical)))) return true;
      return [canonical, ...ancestorPaths(canonical)].some((dir) => identity(info(dir)) === candidate);
    });
  } catch { throw new Error("Cannot establish v1 path exclusions"); }
  if (overlap) throw new Error("v2 main-window profile overlaps v1 state");

  // Start with the same empty allowlist and native layout as the original-window
  // acceptance worker. Do not select a legacy engine DB or turn on CDP here.
  const env = acceptanceEnv(profileRoot, 0);
  delete env.OPENCODE_DB;
  delete env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT;
  delete env.JUGGLEWORK_PRODUCTION_ACCEPTANCE_ROOT;
  env.JUGGLEWORK_V2_MAIN_WINDOW_PROFILE = profileRoot;
  return Object.freeze({
    cwd: profileRoot,
    env: Object.freeze(env),
    nativePaths: Object.freeze(Object.fromEntries(nativePaths.map((name) => [name, path.join(profileRoot, name)]))),
  });
}
