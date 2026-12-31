import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { getDevV2Profile } from "./dev-v2-profile.mjs";

test("no ambient activation; mixed requests cannot enter either host", () => {
  assert.equal(getDevV2Profile(), null);
  for (const key of ["JUGGLEWORK_V2_MAIN_WINDOW_PROFILE", "JUGGLEWORK_ISOLATED_SESSION_READ_HANDOFF", "JUGGLEWORK_ISOLATED_SESSION_INPUT_HANDOFF"]) {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", `await import('${new URL("./main.mjs", import.meta.url)}')`], {
      env: { JUGGLEWORK_DEV_OPENCODE_V2: "1", [key]: "fixture" }, encoding: "utf8",
    });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "[dev-v2] Isolated development host unavailable");
  }
});

test("synthetic launcher rejects both pin mismatches and an unready host; isolates before host evaluation", t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "jw-profile-test-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  copyFileSync(new URL("./dev-v2-profile.mjs", import.meta.url), join(dir, "profile.mjs"));
  const hash = text => createHash("sha256").update(text).digest("hex");
  for (const tool of ["bun", "opencode"]) writeFileSync(join(dir, tool), tool, { mode: 0o700 });
  writeFileSync(join(dir, "toonFactoryBundle.mjs"), `
    import { readFileSync } from 'node:fs';
    import { createHash } from 'node:crypto';
    export const BUN_TRUSTED_RELEASE = {targets:{'darwin-arm64':{binarySha256:'${hash("bun")}'}}};
    export const sha256File = f => createHash('sha256').update(readFileSync(f)).digest('hex');
  `);
  writeFileSync(join(dir, "main-legacy.mjs"), "throw Error('must not load')");
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from 'node:assert/strict';
    import { registerHooks } from 'node:module';
    import { readFileSync, writeFileSync, statSync } from 'node:fs';
    const dir = process.cwd();
    Object.defineProperties(process, { platform:{value:'darwin'}, arch:{value:'arm64'}, defaultApp:{value:true}, connected:{value:true} });
    registerHooks({ load(url, context, next) {
      if (!url.endsWith('/profile.mjs')) return next(url, context);
      const source = readFileSync(new URL(url),'utf8')
        .replace('/opt/homebrew/bin/bun',dir+'/bun')
        .replace(/52dc2da1[a-f0-9]{56}/,'${hash("opencode")}')
        .replace(/execFileSync\\("\\/usr\\/bin\\/getconf".*?\\.trim\\(\\)/, JSON.stringify(dir))
        .replace('createRequire(import.meta.url)("electron")','globalThis.fixture');
      return {source, format:'module',shortCircuit:true};
    }});
    const { prepareDevV2, startDevV2, getDevV2Profile } = await import('./profile.mjs');
    for(const tool of ['bun','opencode']) {
      writeFileSync(tool,'incorrect');
      assert.throws(prepareDevV2,/SHA-256 mismatch/);
      writeFileSync(tool,tool);
    }
    assert.throws(prepareDevV2,/not opted/);
    writeFileSync('main-legacy.mjs','export const DEV_OPENCODE_V2_READY = true;\\nimport {getDevV2Profile} from "./profile.mjs"; globalThis.loaded = getDevV2Profile();');
    process.env.JUGGLEWORK_DEV_V2_CLOUD = "https://untrusted.invalid";
    assert.throws(prepareDevV2,/Invalid dev v2 Cloud environment/);
    process.env.JUGGLEWORK_DEV_V2_CLOUD = "production";
    const {root,env} = prepareDevV2();
    assert.equal(env.JUGGLEWORK_DEV_V2_CLOUD, "production");
    assert.equal(process.cwd(),root);
    assert.equal(getDevV2Profile(),null);
    assert.equal(statSync(root).mode & 0o777,0o700);
    for(const value of Object.values(process.env)) assert.ok(!value.includes('OLD_STATE'));
    assert.equal(process.env.HOME,root+'/home');
    assert.equal(env.JUGGLEWORK_ELECTRON_REMOTE_DEBUG_PORT,'0');
    process.env.JUGGLEWORK_ELECTRON_START_URL='http://127.0.0.1:55002';
    const paths = {};
    let cdp = true;
    globalThis.fixture = {app:{isReady:()=>false, isPackaged:false,
      commandLine:{getSwitchValue:()=>env.JUGGLEWORK_ELECTRON_USERDATA,hasSwitch:key=>key==='use-mock-keychain'||(cdp&&key==='remote-debugging-port'),appendSwitch(){}},
      setPath:(key,value)=>paths[key]=value,getPath:key=>paths[key],setAppLogsPath:value=>paths.logs=value}};
    await assert.rejects(startDevV2(),/Unexpected Electron/);
    assert.equal(globalThis.loaded,undefined);
    cdp = false;
    await startDevV2();
    assert.deepEqual(globalThis.loaded,{root,bun:dir+'/bun',bin:dir+'/opencode',stateRoot:(await import('node:os')).userInfo().homedir+'/.jugglework-dev-v2'});
    assert.ok(Object.isFrozen(globalThis.loaded));
    for(const key of ['home','sessionData','logs','userData','documents','temp']) assert.equal(paths[key],root+'/'+key);
    assert.throws(()=>fixture.app.commandLine.appendSwitch('remote-debugging-port','9223'),/CDP forbidden/);
  `], { cwd: dir, encoding: "utf8", env: { JUGGLEWORK_DEV_OPENCODE_V2: "1", JUGGLEWORK_DEV_V2_BINARY: join(dir,"opencode"),
    HOME: "OLD_STATE", JUGGLEWORK_DATA_DIR: "OLD_STATE", OPENCODE_CONFIG_CONTENT: "OLD_STATE", ELECTRON_EXTRA_LAUNCH_ARGS: "OLD_STATE" } });
  assert.equal(result.status, 0, result.stderr);
});
