import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectSteps, workflowLimit, decodeWorkflow, encodeWorkflow, equivalent } from "@jugglework/types/workflows";
import { openRuntimeSqliteDatabase } from "../runtime-db.js";
import { automationSqliteAdapter } from "../automation/sqlite.js";
import { WorkflowStore, migrate } from "./repository.js";
import { WorkflowSync } from "./sync.js";

const baseUrl = process.env.JW_WORKFLOW_TEST_URL;
const organizationId = process.env.JW_WORKFLOW_TEST_ORG;
// Go 测试提供临时回环服务、隔离仓储和两个会话。
test(
  "SQLite → 真实组织中间件 → 定义仓储：双账号交换、回执丢失、全新设备恢复、冲突与删除",
  { skip: !baseUrl },
  async () => {
    assert.match(baseUrl!, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(organizationId?.startsWith("workflow-test-"));
    const dir = mkdtempSync(join(tmpdir(), "jw-sync-"));
    const handles: ReturnType<typeof automationSqliteAdapter>[] = [];
    const writes: string[] = [];
    let lose = false;
    const request = (async (url: string, init: RequestInit) => {
      assert.equal(init.redirect, "error");
      if (init.method === "PUT") {
        const definition = JSON.parse(String(init.body));
        assert.deepEqual(Object.keys(definition), ["name", "nodes", "edges"]);
        assert.doesNotMatch(
          String(init.body),
          /private-file|local-agent|materials|private-folder|sessionID|defaultModel|diagnostic|isolated|toolMode|onPermission|grants|private-grant|revokedThrough/,
        );
        writes.push(String((init.headers as Record<string, string>)["If-Match"] ?? "*"));
      }
      const response = await fetch(url, init);
      if (lose && init.method === "PUT" && response.ok) {
        lose = false;
        throw Error("lost receipt");
      }
      return response;
    }) as typeof fetch;
    async function device(userId: string) {
      const db = automationSqliteAdapter(await openRuntimeSqliteDatabase(join(dir, handles.length + ".sqlite")));
      handles.push(db);
      migrate(db);
      const store = new WorkflowStore(db, userId);
      const sync = new WorkflowSync(
        store,
        { token: "local-" + userId, baseUrl: baseUrl!, organizationId: organizationId!, userId },
        new AbortController().signal,
        request,
      );
      return { store, sync };
    }
    try {
      const a = await device("alice"),
        b = await device("bob");
      const sample = decodeWorkflow(
        readFileSync(
          new URL(
            "../../../../openspec/changes/add-desktop-workflows/contracts/minutes.workflow.json",
            import.meta.url,
          ),
        ),
      );
      const w = a.store.create(sample);
      w.grants = [
        {
          id: "private-grant",
          protocol: "v2",
          project: "local",
          action: "read",
          resources: ["private-file"],
          created: Date.now(),
        },
      ];
      w.binding = {
        toolMode: "full",
        onPermission: "stop",
        file: "private-file",
        isolated: { g: true },
        assistants: { g: "local-agent" },
        materials: { g: [{ kind: "folder", path: "/private-folder", recursive: true }] },
      };
      w.pending = sample;
      a.store.save(w);
      lose = true;
      await a.sync.refresh();
      assert.equal(lose, false);
      assert.ok(a.store.get(w.id).sending);
      const next = a.store.get(w.id);
      next.pending = { ...sample, name: "新版 📌" };
      a.store.save(next);
      await a.sync.refresh();
      assert.deepEqual(writes, ["*", '"1"']);
      assert.equal(a.store.get(w.id).baseline?.revision, "2");
      await b.sync.refresh();
      assert.equal(b.store.all().length, 0);
      const copy = b.store.create(decodeWorkflow(Buffer.from(encodeWorkflow(sample))));
      assert.notEqual(copy.id, w.id);
      assert.deepEqual(copy.binding, {});
      assert.equal(copy.active, undefined);
      copy.pending = copy.definition;
      b.store.save(copy);
      await b.sync.refresh();
      assert.equal(b.store.get(copy.id).baseline?.revision, "1");
      const release = decodeWorkflow(
        readFileSync(
          new URL(
            "../../../../openspec/changes/add-desktop-workflows/contracts/release.workflow.json",
            import.meta.url,
          ),
        ),
      );
      const exported = b.store.create(release);
      exported.binding = {
        android: "private-file/android",
        ios: "private-file/ios",
        defaultModel: { providerID: "private", modelID: "private" },
      };
      b.store.save(exported);
      const reverse = a.store.create(decodeWorkflow(Buffer.from(encodeWorkflow(exported.definition))));
      assert.notEqual(reverse.id, exported.id);
      assert.deepEqual(reverse.binding, {});
      assert.deepEqual(reverse.models, {});
      assert.equal(reverse.active, undefined);
      const fresh = await device("alice");
      await fresh.sync.refresh();
      const recovered = fresh.store.get(w.id);
      assert.equal(recovered.definition.name, "新版 📌");
      assert.deepEqual(recovered.binding, {});
      assert.equal(recovered.grants, undefined);
      assert.deepEqual(recovered.models, {});
      assert.equal(recovered.active, undefined);
      assert.deepEqual(fresh.store.history(w.id), []);
      recovered.pending = { ...sample, name: "另一个设备" };
      fresh.store.save(recovered);
      await fresh.sync.refresh();
      const local = a.store.get(w.id);
      local.pending = { ...sample, name: "本机离线修改" };
      a.store.save(local);
      await a.sync.refresh();
      assert.equal(a.store.get(w.id).remote?.definition.name, "另一个设备");
      const remove = fresh.store.get(w.id);
      remove.deleted = true;
      remove.pending = "delete";
      fresh.store.save(remove);
      await fresh.sync.refresh();
      await a.sync.refresh();
      await b.sync.refresh();
      assert.equal(a.store.get(w.id).remoteDeleted, true);
      assert.ok(equivalent(b.store.get(copy.id).definition, sample));
      assert.equal(b.store.get(copy.id).remoteDeleted, undefined);
      // 两端对紧凑文件的字节预算必须一致，包含封套、非 BMP、转义控制符和字面反斜线。
      const limit = structuredClone(sample);
      const agent = limit.nodes[2];
      assert.ok(agent.kind === "agent");
      agent.prompt = "中📌<>&\u2028\u2029\\u2028";
      for (let i = 0; i < 12; i++) limit.nodes.splice(-1, 0, { ...agent, id: "n" + i, prompt: "x" });
      limit.edges = connectSteps(limit.nodes);
      let left = workflowLimit - Buffer.byteLength(encodeWorkflow(limit));
      for (const n of limit.nodes) {
        if (n.kind !== "agent" || n.id === "g") continue;
        const units = Math.min(15990, Math.floor(left / 6));
        n.prompt += "\u0001".repeat(units);
        left -= 6 * units;
        if (left < 6) {
          n.prompt += "a".repeat(left);
          break;
        }
      }
      const bytes = Buffer.from(encodeWorkflow(limit));
      assert.equal(bytes.length, workflowLimit);
      const large = b.store.get(copy.id);
      large.pending = decodeWorkflow(bytes);
      b.store.save(large);
      await b.sync.refresh();
      assert.equal(b.store.get(copy.id).baseline?.revision, "2");
      const other = await device("bob");
      await other.sync.refresh();
      assert.ok(equivalent(other.store.get(copy.id).definition, limit));
      agent.prompt += "x";
      assert.throws(() => encodeWorkflow(limit), /1 MiB/);
      const response = await fetch(baseUrl + "/api/v1/workflows/" + copy.id, {
        method: "PUT",
        headers: {
          Authorization: "Bearer local-bob",
          "x-jugglework-legacy-org-id": organizationId!,
          "X-Workflow-Organization": organizationId!,
          "X-Workflow-User": "bob",
          "Content-Type": "application/json",
          "If-Match": '"2"',
          "X-Workflow-Format": "jugglework.workflow/v1",
        },
        body: JSON.stringify(limit),
      });
      assert.equal(response.status, 413);
    } finally {
      for (const db of handles) db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
