import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { createOllamaInstaller, downloadOllamaImage } from "./ollama-installer.mjs";

const openExternal = () => assert.fail("must not open an external download");

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "ollama-installer-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("pins the download contents and refuses redirects outside the official asset hosts", async t => {
  const root = await fixture(t);
  const data = "test disk image";
  const asset = { name: "Ollama.dmg", url: "https://github.com/ollama/ollama/releases/download/test/Ollama.dmg", size: data.length,
    sha256: createHash("sha256").update(data).digest("hex") };
  const destination = path.join(root, "ok");
  await downloadOllamaImage(destination, { asset, fetcher: async () => new Response(data) });
  assert.equal(await readFile(destination, "utf8"), data);
  await assert.rejects(downloadOllamaImage(path.join(root, "modified"), {
    asset, fetcher: async () => new Response(data.replace("test", "fake")),
  }), /integrity/);
  await assert.rejects(downloadOllamaImage(path.join(root, "redirect"), {
    asset, fetcher: async () => Response.redirect("https://example.com/Ollama.dmg"),
  }), /origin/);
});

test("checks policy again, verifies the staged app, and detects it without launching it", async t => {
  const root = await fixture(t);
  const commands = [];
  const installer = createOllamaInstaller({ home: root, temporaryDirectory: root, platform: "darwin", openExternal,
    download: file => writeFile(file, "mock image"),
    execute: async (command, args) => {
      commands.push([command, args[0]]);
      if (args[0] === "attach") {
        const contents = path.join(args[args.indexOf("-mountpoint") + 1], "Ollama.app", "Contents");
        await mkdir(path.join(contents, "MacOS"), { recursive: true });
        await writeFile(path.join(contents, "Info.plist"), "mock plist");
        const binary = path.join(contents, "MacOS", "ollama-app");
        await writeFile(binary, "mock executable");
        await chmod(binary, 0o700);
      }
      if (command.endsWith("/ditto")) await cp(args[0], args[1], { recursive: true });
      return { stdout: "ollama-app\n" };
    },
  });
  let checks = 0;
  await assert.rejects(installer.install(() => {
    if (++checks === 3) throw new Error("policy revoked");
  }), /policy revoked/);
  assert.equal((await installer.status()).installed, false);
  assert.equal(await installer.install(() => {}), "installed");
  assert.equal((await installer.status()).installed, true);
  assert.equal(commands.filter(([cmd]) => cmd.endsWith("/spctl")).length, 2);
  assert.equal(commands.filter(([, action]) => action === "detach").length, 2);
});

test("Windows verifies Authenticode before opening the wizard and checks the installed executable", async t => {
  const root = await fixture(t);
  const target = path.join(root, "Programs", "Ollama");
  const commands = [];
  let valid = false;
  let finished = false;
  const installer = createOllamaInstaller({ home: root, temporaryDirectory: root, platform: "win32", arch: "arm64", localAppData: root, openExternal,
    download: async (file, { asset }) => { assert.equal(asset.name, "OllamaSetup.exe"); await writeFile(file, "mock"); },
    execute: async (file, args, options) => {
      commands.push(path.basename(file));
      if (file.endsWith("powershell.exe")) {
        assert.match(options.env?.JUGGLEWORK_OLLAMA_INSTALLER ?? "", /OllamaSetup\.exe$/);
        if (!valid) throw new Error("invalid signature");
      } else if (finished) {
        assert.ok(args.includes(`/DIR=${target}`));
        await mkdir(target, { recursive: true });
        const executable = path.join(target, "ollama.exe");
        await writeFile(executable, "mock", { mode: 0o700 });
      }
      return { stdout: "" };
    },
  });
  await assert.rejects(installer.install(() => {}), /invalid signature/);
  assert.deepEqual(commands, ["powershell.exe"]);
  valid = true;
  await assert.rejects(installer.install(() => {}), /detectable installation/);
  assert.equal((await installer.status()).installed, false);
  finished = true;
  assert.equal(await installer.install(() => {}), "installed");
  assert.deepEqual(await installer.status(), { installed: true, automatic: true });
});

test("Linux selects the native release and publishes an unpacked user-local install without running it", { skip: process.platform === "win32" }, async t => {
  const root = await fixture(t);
  const payload = path.join(root, "source");
  await mkdir(path.join(payload, "bin"), { recursive: true });
  await writeFile(path.join(payload, "bin", "ollama"), "mock", { mode: 0o700 });
  const data = zstdCompressSync(execFileSync("/usr/bin/tar", ["-cf", "-", "-C", payload, "bin"]));
  const installer = createOllamaInstaller({ home: root, temporaryDirectory: root, platform: "linux", arch: "arm64", openExternal,
    download: async (file, { asset }) => { assert.equal(asset.name, "ollama-linux-arm64.tar.zst"); await writeFile(file, data); },
    execute: async () => assert.fail("must not launch the binary or a system installer"),
  });
  let checks = 0;
  await assert.rejects(installer.install(() => { if (++checks === 3) throw new Error("policy revoked"); }), /policy revoked/);
  assert.equal(await installer.install(() => {}), "installed");
  assert.deepEqual(await installer.status(), { installed: true, automatic: true, managedLinux: true });
  assert.equal(await readFile(path.join(root, ".local/share/JuggleWork/ollama/bin/ollama"), "utf8"), "mock");
});
