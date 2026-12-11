import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openOpencodeV2BlueprintJournal } from "./opencode-v2-blueprint-journal.js";
import type { V2BlueprintRequest } from "./opencode-v2-blueprint.js";

const identity = { engineId: "synthetic-v2-engine", databaseId: "synthetic-db-epoch" };
const fixtureCredential = "Basic synthetic-transport-credential";
const workspace = { projectID: "fixture-project", directory: "/tmp/blueprint-fixture" };
const template = { id: "welcome", title: "Synthetic private title", openOnFirstLoad: true,
  messages: [{ role: "assistant", text: "Synthetic private starter 🌱" }, { role: "user", text: "Hello" }] };
const input = { workspaceId: "workspace-one", workspace, template, now: 1_750_000_000_000 };

type Journal = Awaited<ReturnType<typeof openOpencodeV2BlueprintJournal>>;
type Snapshot = { info: { id: string; title: string }; messages: unknown[] };

async function withJournalFile(run: (fixture: {
  path: string;
  open: (request: V2BlueprintRequest, scope?: typeof identity) => Promise<Journal>;
  close: (journal: Journal) => void;
}) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "opencode-v2-blueprint-journal-"));
  const path = join(dir, "journal.sqlite");
  const handles = new Set<Journal>();
  const close = (journal: Journal) => { if (handles.delete(journal)) journal.close(); };
  try {
    await run({ path, close, async open(request, scope = identity) {
      const journal = await openOpencodeV2BlueprintJournal({ path, candidate: { ...scope, request } });
      handles.add(journal);
      return journal;
    } });
  } finally {
    for (const journal of handles) close(journal);
    await rm(dir, { recursive: true, force: true });
  }
}

function engine() {
  const sessions = new Map<string, Snapshot>();
  const calls: { method: string; path: string }[] = [];
  const request: V2BlueprintRequest = async (path, init) => {
    calls.push({ path, method: init.method });
    if (init.method === "POST") {
      const snapshot = JSON.parse(init.body) as Snapshot;
      sessions.set(snapshot.info.id, snapshot);
      return Response.json({ data: snapshot.info });
    }
    const id = path.split("/").at(path.endsWith("/export") ? -2 : -1)!;
    const snapshot = sessions.get(id);
    if (!snapshot) return Response.json({ _tag: "SessionNotFoundError", sessionID: id, message: "Missing" }, { status: 404 });
    return Response.json({ data: path.endsWith("/export") ? snapshot : snapshot.info });
  };
  return { sessions, calls, request, posts: () => calls.filter(({ method }) => method === "POST").length };
}

test("the reservation is visible before upstream requests and excludes concurrent imports on another connection", async () => {
  await withJournalFile(async ({ path, open }) => {
    const fake = engine();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = await open(async (route, init) => {
      entered.resolve();
      await release.promise;
      return fake.request(route, init);
    });
    const other = await open(fake.request);
    const pending = first.importStarter(input);
    try {
      await Promise.race([entered.promise, pending]);
      const db = new Database(path, { readonly: true });
      try {
        expect(db.query("SELECT outcome FROM opencode_v2_blueprint_imports").all()).toEqual([{ outcome: "attempt_unconfirmed" }]);
      } finally { db.close(); }
      expect(await other.importStarter(input)).toEqual({ status: "unknown", reason: "attempt_unconfirmed" });
      expect(await other.importStarter({ ...input, template: { ...template, title: "Different starter" } }))
        .toEqual({ status: "conflict", reason: "fingerprint_mismatch" });
      expect(fake.calls).toHaveLength(0);
    } finally {
      release.resolve();
      await pending;
    }
    expect((await pending).status).toBe("confirmed");
    expect(fake.posts()).toBe(1);
  });
});

test("a confirmed fingerprint returns the same receipt after reopen without network", async () => {
  await withJournalFile(async ({ open, close }) => {
    const fake = engine();
    const first = await open(fake.request);
    const receipt = await first.importStarter(input);
    expect(receipt.status).toBe("confirmed");
    close(first);
    const second = await open(fake.request);
    const before = fake.calls.length;
    const reordered = { messages: template.messages.map(({ role, text }) => ({ text, role })),
      title: template.title, openOnFirstLoad: template.openOnFirstLoad, id: template.id };
    expect(await second.importStarter({ ...input, template: reordered, now: input.now + 100 })).toEqual(receipt);
    for (const changed of [
      { ...template, title: "Changed" },
      { ...template, openOnFirstLoad: false },
      { ...template, messages: template.messages.slice().reverse() },
      { ...template, messages: [{ role: "assistant", text: "Changed" }, template.messages[1]!] },
    ]) {
      expect(await second.importStarter({ ...input, template: changed })).toEqual({ status: "conflict", reason: "fingerprint_mismatch" });
    }
    expect(fake.calls).toHaveLength(before);
    expect(fake.posts()).toBe(1);
  });
});

test("engine, database epoch, workspace and template each delimit the reservation", async () => {
  await withJournalFile(async ({ open }) => {
    const fake = engine();
    const journal = await open(fake.request);
    const otherEngine = await open(fake.request, { ...identity, engineId: "different-engine" });
    const otherDatabase = await open(fake.request, { ...identity, databaseId: "different-db-epoch" });
    const results = await Promise.all([
      journal.importStarter(input), otherEngine.importStarter(input), otherDatabase.importStarter(input),
      journal.importStarter({ ...input, workspaceId: "other-workspace" }),
      journal.importStarter({ ...input, template: { ...template, id: "other-template" } }),
    ]);
    expect(results.every((result) => result.status === "confirmed")).toBe(true);
    expect(fake.sessions.size).toBe(5);
    expect(fake.posts()).toBe(5);
    expect(await journal.importStarter({ ...input, workspace: { ...workspace, projectID: "other-project" } }))
      .toEqual({ status: "conflict", reason: "fingerprint_mismatch" });
    expect(fake.posts()).toBe(5);
  });
});

test("a partial batch preserves per-template outcomes, even when an ambiguous write left an exact session", async () => {
  await withJournalFile(async ({ path: journalPath, open, close }) => {
    const fake = engine();
    const batch = ["success", "lost-receipt", "engine-conflict", "partial-export", "not-started"].map((id) => ({
      ...input, template: { ...template, id, title: id },
    }));
    const journal = await open(async (path, init) => {
      const response = await fake.request(path, init);
      if (init.method === "POST") {
        const { info } = JSON.parse(init.body) as Snapshot;
        if (info.title === "lost-receipt" || info.title === "engine-conflict") {
          await response.body?.cancel();
          if (info.title === "lost-receipt") throw new Error(`Dropped receipt after fixture commit: ${fixtureCredential}`);
          // Simulate an identical row written by a competitor between GET and POST.
          return new Response(null, { status: 409 });
        }
      } else if (path.endsWith("/export") && response.ok) {
        const { data } = await response.json() as { data: Snapshot };
        return Response.json({ data: data.info.title === "partial-export" ? { ...data, messages: [] } : data });
      }
      return response;
    });
    const [confirmed, lost, conflict, partial] = await Promise.all(batch.slice(0, 4).map((item) => journal.importStarter(item)));
    expect(confirmed.status).toBe("confirmed");
    expect(lost).toEqual({ status: "unknown", reason: "receipt_unconfirmed" });
    expect(conflict).toEqual({ status: "conflict", reason: "engine_conflict" });
    expect(partial).toEqual({ status: "unknown", reason: "readback_unconfirmed" });
    expect([...fake.sessions.values()].map(({ info }) => info.title)).toEqual(batch.slice(0, 4).map(({ template }) => template.title));
    close(journal);

    const reopened = await open(fake.request);
    const callsBefore = fake.calls.length;
    expect(await Promise.all(batch.slice(0, 4).map((item) => reopened.importStarter(item))))
      .toEqual([confirmed, lost, conflict, partial]);
    expect(fake.calls).toHaveLength(callsBefore);
    expect((await reopened.importStarter(batch[4]!)).status).toBe("confirmed");
    expect(fake.posts()).toBe(5);
    close(reopened);
    const bytes = await readFile(journalPath);
    for (const privateValue of ["lost-receipt", template.messages[0]!.text, fixtureCredential, workspace.directory]) {
      expect(bytes.includes(Buffer.from(privateValue))).toBe(false);
    }
  });
});

test("an occupied preflight ID never becomes an owned session or retries", async () => {
  await withJournalFile(async ({ open, close }) => {
    const calls: string[] = [];
    const occupied: V2BlueprintRequest = async (path, init) => {
      calls.push(init.method);
      return Response.json({ data: { id: path.split("/").at(-1), title: template.title } });
    };
    const journal = await open(occupied);
    const outcome = { status: "not_sent", reason: "id_occupied" } as const;
    expect(await journal.importStarter(input)).toEqual(outcome);
    close(journal);
    expect(await (await open(occupied)).importStarter(input)).toEqual(outcome);
    expect(calls).toEqual(["GET"]);
  });
});

test("a process exit during POST leaves the reservation consumed", async () => {
  await withJournalFile(async ({ path, open }) => {
    const moduleURL = new URL("./opencode-v2-blueprint-journal.ts", import.meta.url).href;
    const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", `
      import { openOpencodeV2BlueprintJournal } from ${JSON.stringify(moduleURL)};
      const journal = await openOpencodeV2BlueprintJournal({ path: ${JSON.stringify(path)}, candidate: {
        ...${JSON.stringify(identity)}, request: async (path, init) => {
          if (init.method === "POST") process.exit(73);
          return Response.json({ _tag: "SessionNotFoundError", sessionID: path.split("/").at(-1), message: "Missing" }, { status: 404 });
        },
      } });
      await journal.importStarter(${JSON.stringify(input)});
    `], { stdout: "ignore", stderr: "inherit" });
    expect(await child.exited).toBe(73);
    const fake = engine();
    const journal = await open(fake.request);
    expect(await journal.importStarter(input)).toEqual({ status: "unknown", reason: "attempt_unconfirmed" });
    expect(fake.calls).toHaveLength(0);
  });
});

test("an on-disk reservation is required for POST and a failed outcome write never confirms", async () => {
  await withJournalFile(async ({ path, open, close }) => {
    const fake = engine();
    const journal = await open(fake.request);
    const db = new Database(path);
    try {
      db.exec(`CREATE TRIGGER fail_reserve BEFORE INSERT ON opencode_v2_blueprint_imports
        BEGIN SELECT RAISE(ABORT, 'Synthetic reservation write failure'); END`);
      await expect(journal.importStarter(input)).rejects.toThrow("Synthetic reservation write failure");
      expect(fake.calls).toHaveLength(0);
      db.exec(`DROP TRIGGER fail_reserve;
        CREATE TRIGGER fail_finish BEFORE UPDATE ON opencode_v2_blueprint_imports
        BEGIN SELECT RAISE(ABORT, 'Synthetic outcome write failure'); END`);
      expect(await journal.importStarter(input)).toEqual({ status: "unknown", reason: "attempt_unconfirmed" });
    } finally { db.close(); }
    close(journal);
    expect(fake.posts()).toBe(1);
    const before = fake.calls.length;
    expect(await (await open(fake.request)).importStarter(input)).toEqual({ status: "unknown", reason: "attempt_unconfirmed" });
    expect(fake.calls).toHaveLength(before);
  });
});

test("missing candidate database identity or an in-memory journal fails closed", async () => {
  await withJournalFile(async ({ path }) => {
    const fake = engine();
    await expect(openOpencodeV2BlueprintJournal({ path, candidate: { ...identity, databaseId: "", request: fake.request } }))
      .rejects.toThrow(TypeError);
    await expect(openOpencodeV2BlueprintJournal({ path: ":memory:", candidate: { ...identity, request: fake.request } }))
      .rejects.toThrow(TypeError);
    expect(await Bun.file(path).exists()).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});
