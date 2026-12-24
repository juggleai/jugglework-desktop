import {
  equivalent,
  validateDefinition,
  workflowFormat,
  type Workflow,
  type Definition,
} from "@jugglework/types/workflows";
import type { WorkflowStore } from "./repository.js";

export type Identity = { baseUrl: string; userId: string; organizationId: string; token: string };
const same = (a: Definition | "delete" | undefined, b: Definition) => !!a && a !== "delete" && equivalent(a, b);
const rev = (x: unknown) => {
  if (typeof x !== "string" || !/^[1-9]\d*$/.test(x)) throw Error("无效云端修订");
  return x;
};

/** 仅同步个人已启用定义。每次网络返回后重读当前队列，避免旧回执覆盖新稿。 */
export class WorkflowSync {
  private refreshing?: Promise<void>;
  lastSyncedAt?: number;
  failed = 0;
  available = false;
  constructor(
    private store: WorkflowStore,
    private identity: Identity,
    private signal: AbortSignal,
    private request: typeof fetch = fetch,
  ) {}
  private async call(path: string, init: RequestInit = {}) {
    const { baseUrl, token, userId, organizationId } = this.identity;
    const res = await this.request(baseUrl.replace(/\/+$/, "") + "/api/v1/workflows" + path, {
      ...init,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "x-jugglework-legacy-org-id": organizationId,
        "X-Workflow-User": userId,
        "X-Workflow-Organization": organizationId,
        ...init.headers,
      },
      signal: AbortSignal.any([this.signal, AbortSignal.timeout(15000)]),
    });
    this.signal.throwIfAborted();
    return res;
  }
  /** 完整扫描结束后才对缺失项查询详情。 */
  refresh() {
    return (this.refreshing ??= this.scan().finally(() => {
      this.refreshing = undefined;
    }));
  }
  private async scan() {
    if (!this.identity.token || this.signal.aborted) {
      this.available = false;
      return;
    }
    let failed = 0;
    try {
      const ids = new Map<string, string>();
      let cursor = "";
      do {
        const res = await this.call("?limit=50&after=" + encodeURIComponent(cursor));
        if (!res.ok) {
          this.available = false;
          return;
        }
        const page = (await res.json()) as { items: { id: string; revision: string }[]; nextCursor: string | null };
        for (const row of page.items) {
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(row.id) || ids.has(row.id))
            throw Error("无效的同步索引");
          ids.set(row.id, rev(row.revision));
        }
        if (page.nextCursor !== null && (!page.nextCursor || page.nextCursor <= cursor)) throw Error("无效的分页");
        cursor = page.nextCursor ?? "";
      } while (cursor);
      this.signal.throwIfAborted();
      this.available = true;
      const local = new Map(this.store.all().map((w) => [w.id, w]));
      for (const id of new Set([...ids.keys(), ...local.keys()])) {
        const w = local.get(id);
        if (w?.remoteDeleted || (w?.deleted && !w.pending)) continue;
        try {
          const needsRead = !w || w.sending || ids.get(id) !== w.baseline?.revision || (w.syncError && !w.pending);
          if (needsRead && (await this.read(id, !!w)) === false) continue;
          await this.push(id);
        } catch {
          this.signal.throwIfAborted();
          failed++;
          if (w) {
            const latest = this.store.get(id);
            latest.syncError = "待同步，请检查连接或云端版本";
            this.store.save(latest);
          }
        }
      }
      if (!failed && !this.store.all().some((w) => w.pending || w.remote || w.syncError))
        this.lastSyncedAt = Date.now();
    } catch {
      this.available = false;
    } finally {
      this.failed = failed;
    }
  }
  private gone(w: Workflow) {
    w.paused = true;
    w.nextAt = null;
    w.remoteDeleted = true;
    delete w.syncError;
    delete w.grants;
    if (w.active) w.revokedThrough = w.active.version;
    delete w.sending;
    delete w.pending;
    delete w.remote;
    for (const r of this.store.history(w.id)) {
      if (r.state === "needs_retry" || r.state === "queued") {
        const detail = this.store.detail(r.id);
        detail.state = r.state === "queued" ? "stopped" : "dismissed";
        detail.end = Date.now();
        this.store.record(detail);
      }
    }
    this.store.save(w);
  }
  private async read(id: string, exists: boolean) {
    const res = await this.call("/" + id);
    if (exists && res.status === 410) {
      this.gone(this.store.get(id));
      return false;
    }
    if (exists && res.status === 404) {
      const w = this.store.get(id);
      if (!w.baseline && w.sending) {
        if (w.deleted) {
          delete w.sending;
          delete w.pending;
          this.store.save(w);
          return false;
        }
        return;
      }
    }
    if (!res.ok || res.headers.get("X-Workflow-Format") !== workflowFormat) throw Error("无法读取云端定义");
    const body = (await res.json()) as { definition: unknown; revision: string; id: string };
    this.signal.throwIfAborted();
    const remote = { definition: validateDefinition(body.definition), revision: rev(body.revision) };
    if (body.id !== id || res.headers.get("ETag") !== JSON.stringify(remote.revision)) throw Error("云端版本不一致");
    const w = exists ? this.store.get(id) : this.store.create(remote.definition, id);
    if (w.baseline?.revision === remote.revision) {
      if (w.deleted && w.pending === "delete") delete w.sending;
      delete w.syncError;
      this.store.save(w);
      return;
    }
    if (!exists || same(w.sending, remote.definition) || same(w.pending, remote.definition)) {
      w.baseline = remote;
      delete w.remote;
      delete w.sending;
      delete w.syncError;
      if (same(w.pending, remote.definition)) delete w.pending;
    } else {
      w.remote = remote;
      delete w.sending;
      w.syncError = "云端有更新，请查看差异";
    }
    this.store.save(w);
  }
  private async push(id: string) {
    for (let i = 0; i < 3; i++) {
      const w = this.store.get(id);
      if (w.remoteDeleted || w.remote || (!w.sending && !w.pending)) return;
      const sending = w.sending ?? w.pending!;
      const deleting = sending === "delete";
      if (!w.sending && !deleting && w.baseline && same(sending, w.baseline.definition)) {
        delete w.pending;
        delete w.syncError;
        this.store.save(w);
        return;
      }
      if (deleting && !w.baseline) return;
      const headers: Record<string, string> = w.baseline
        ? { "If-Match": JSON.stringify(w.baseline.revision) }
        : { "If-None-Match": "*" };
      if (!deleting) {
        headers["X-Workflow-Format"] = workflowFormat;
        headers["Content-Type"] = "application/json";
      }
      w.sending = sending;
      this.store.save(w);
      const res = await this.call("/" + id, {
        method: deleting ? "DELETE" : "PUT",
        headers,
        body: deleting ? undefined : JSON.stringify(validateDefinition(sending)),
      });
      if (res.status === 412) {
        if ((await this.read(id, true)) === false) return;
        continue;
      }
      if (res.status === 410) {
        this.gone(this.store.get(id));
        return;
      }
      if (res.status === 413 || res.status === 422) {
        const current = this.store.get(id);
        delete current.sending;
        current.syncError = res.status === 413 ? "定义超过 1 MiB" : "请检查定义或升级版本";
        this.store.save(current);
        return;
      }
      if (!res.ok) throw Error("待同步");
      const revision = deleting ? null : rev(((await res.json()) as { revision: string }).revision);
      this.signal.throwIfAborted();
      const current = this.store.get(id);
      if (!deleting && revision) {
        if (res.headers.get("ETag") !== JSON.stringify(revision)) throw Error("云端版本不一致");
        current.baseline = { definition: sending, revision };
        if (same(current.pending, sending)) delete current.pending;
      } else {
        delete current.pending;
        delete current.baseline;
        current.remoteDeleted = true;
      }
      delete current.sending;
      delete current.syncError;
      this.store.save(current);
      if (deleting) return;
    }
  }
}
