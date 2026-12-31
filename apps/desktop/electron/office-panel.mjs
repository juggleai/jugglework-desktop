import { getOfficeDocumentKind } from "@jugglework/types/office";
import { app, WebContentsView, dialog, session } from "electron";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { waitForOfficeTransfer } from "./office-transfer.mjs";
import { readOfficePageSelection } from "./office-page-selection.mjs";
import { readOfficePageText } from "./office-page-text.mjs";
import { revealOfficePageSelection } from "./office-page-reveal.mjs";
import { officeSelectionFailure } from "./office-selection-bridge.mjs";
import { ManagedRuntimeClientError } from "./managed-runtime-client.mjs";
import {
  waitForSheetPageCommit,
  waitForSlidePageCommit,
  waitForWordPageCommit,
  isSlidePageComposing,
  installSlideKeyboardGuard,
} from "./office-page-commit.mjs";

/**
 * 承载唯一存活的 Office 页面；隐藏或切换标签时保留模型和撤销记录。
 * @param {{ getWindow: () => Electron.BrowserWindow | null, getWindows?: () => Electron.BrowserWindow[], resolveWindow?: (sender: Electron.WebContents) => Electron.BrowserWindow | null, authorizeReferences?: (event: Electron.IpcMainInvokeEvent, input: any) => (() => void) | void, authorizeTarget?: (event: Electron.IpcMainInvokeEvent, input: any) => (() => void) | void, authorizeContext?: (event: Electron.IpcMainInvokeEvent, input: any) => (() => void) | void, onDocumentClosed?: (id: string) => void, onOpenFile?: (window: Electron.BrowserWindow, input: { workspaceId: string, sessionId: string }) => Promise<void>, composer?: { request: (input: any) => Promise<any> }, client: { getJson: (path: string, options?: { signal?: AbortSignal }) => Promise<any>, postJson: (path: string, body: unknown) => Promise<any>, postHostJson?: (path: string, body: unknown, options?: { signal?: AbortSignal }) => Promise<any> }, resources: ReturnType<import('./office-resources.mjs').createOfficeResources> | (() => ReturnType<import('./office-resources.mjs').createOfficeResources>), platform?: NodeJS.Platform, arch?: string }} options 宿主窗口、资源服务、已有 Server 客户端及平台能力
 */
export function createOfficePanel({
  getWindow,
  getWindows = () => [],
  resolveWindow,
  authorizeReferences,
  authorizeTarget,
  authorizeContext,
  onDocumentClosed,
  onOpenFile,
  composer,
  client,
  resources,
  platform = process.platform,
  arch = process.arch,
}) {
  const views = new Map();
  const assignedWindows = new Map();
  const visibleDocuments = new Map();
  const hosts = new Map();
  const reopening = new Set();
  const generations = new Map();
  const getResources = () =>
    typeof resources === "function" ? resources() : resources;
  const requireTransferSupport = () => {
    // TIPS: 首次创建页面不等于跨窗口迁移；仅开放已验证平台，不能关闭重开来冒充状态保留。
    if (platform !== "darwin" || arch !== "arm64")
      throw new Error(
        "当前平台暂不支持跨窗口接续编辑，请先保存并关闭文档，再在目标窗口重新打开",
      );
  };
  const windows = () =>
    [...new Set([getWindow(), ...getWindows()])].filter(
      (window) => window && !window.isDestroyed(),
    );
  const publishLocation = (documentId) => {
    for (const window of windows())
      window.webContents.send("jugglework:office:location", {
        documentId,
        here: assignedWindows.get(documentId) === window.id,
      });
  };
  const base = (workspaceId, documentId) =>
    `/workspace/${encodeURIComponent(workspaceId)}/office/${encodeURIComponent(documentId)}`;
  const publishDocument = (document) => {
    for (const window of windows())
      window.webContents.send("jugglework:office:document", document);
  };
  const save = async (workspaceId, documentId) => {
    try {
      return (await client.postJson(`${base(workspaceId, documentId)}/save`, {})).document;
    } catch (error) {
      if (error?.serverCode === "office_file_changed")
        throw new Error("原文件已在外部修改或移走，未覆盖原件。关闭文档时可以另存内部副本或放弃内部修改。", { cause: error });
      throw error;
    }
  };
  const cancelCapture = (entry) => {
    const task = entry?.captureRequest;
    if (!task) return;
    entry.captureRequest = null;
    task.controller.abort();
  };
  const hide = (documentId, window) => {
    const entry = views.get(documentId);
    if (
      window &&
      (entry
        ? entry.window.id !== window.id
        : assignedWindows.get(documentId) !== window.id)
    )
      return;
    for (const [id, visible] of visibleDocuments)
      if (visible === documentId && (!window || window.id === id))
        visibleDocuments.delete(id);
    if (entry) {
      cancelCapture(entry);
      const host = hosts.get(entry.window.id);
      if (
        host?.focusedDocument === documentId &&
        (!window ||
          window.isDestroyed() ||
          (window.isVisible() && !window.isMinimized()))
      )
        host.focusedDocument = null;
      entry.view.setVisible(false);
      // TIPS: SDK 页面隐藏后仍可能请求输入焦点；临时卸下存活 view，避免菜单点击被原生层截走。
      if (entry.attached && !entry.window.isDestroyed())
        entry.window.contentView.removeChildView(entry.view);
      entry.attached = false;
    }
  };
  /** 宿主布局随页面生命周期失效；只卸下原生视图，不关闭文档模型。 */
  const observeHost = (window) => {
    const existing = hosts.get(window.id);
    if (existing) return existing;
    const host = {
      revision: 0,
      active: window.isFocused(),
      focusedDocument: null,
      focusRevision: 0,
      dispose: () => {},
    };
    const suspend = (preserveFocus = false) => {
      const focusedDocument = preserveFocus ? host.focusedDocument : null;
      host.revision++;
      visibleDocuments.delete(window.id);
      for (const [id, entry] of views)
        if (entry.window.id === window.id) hide(id, window);
      host.focusedDocument = focusedDocument;
    };
    const navigate = (_event, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) suspend();
    };
    const requestLayout = () => {
      // TIPS: 聚焦只要求重新测量；卸下有效视图会丢失原输入焦点。隐藏及导航由各自事件卸载。
      host.revision++;
      if (!window.isDestroyed())
        window.webContents.send("jugglework:office:layout-invalidated");
    };
    const focus = () => {
      host.active = true;
      requestLayout();
    };
    const suspendWindow = () => {
      host.active = false;
      suspend(true);
    };
    const releaseFocus = () => {
      host.focusedDocument = null;
      // TIPS: 用户已开始操作宿主页，之前仍在等待 Server 的显式激活也必须放弃抢焦点。
      host.focusRevision++;
    };
    const hostInput = (_event, input) => {
      if (input.type === "mouseDown" || input.type === "keyDown")
        releaseFocus();
    };
    const closed = () => {
      suspend();
      host.dispose();
    };
    const events = [
      [window.webContents, "did-start-navigation", navigate],
      [window.webContents, "render-process-gone", () => suspend()],
      // TIPS: 失活窗口切回时，Electron 可能先聚焦宿主页再发窗口 focus；这不是用户切换输入目标。
      [
        window.webContents,
        "focus",
        () => {
          if (host.active) releaseFocus();
        },
      ],
      [window.webContents, "before-input-event", hostInput],
      [window.webContents, "before-mouse-event", hostInput],
      [
        window,
        "blur",
        () => {
          host.active = false;
        },
      ],
      [window, "hide", suspendWindow],
      [window, "minimize", suspendWindow],
      [window, "show", requestLayout],
      [window, "restore", requestLayout],
      [window, "focus", focus],
      [window, "closed", closed],
    ];
    for (const [source, event, listener] of events) source.on(event, listener);
    host.dispose = () => {
      for (const [source, event, listener] of events)
        source.removeListener(event, listener);
      hosts.delete(window.id);
    };
    hosts.set(window.id, host);
    return host;
  };
  const destroy = (documentId) => {
    generations.set(documentId, (generations.get(documentId) ?? 0) + 1);
    hide(documentId);
    assignedWindows.delete(documentId);
    const entry = views.get(documentId);
    if (!entry) return;
    // TIPS: 先废弃身份再关闭页面，避免关闭事件或旧加载结果影响恢复后的新 view。
    views.delete(documentId);
    if (entry.attached && !entry.window.isDestroyed())
      entry.window.contentView.removeChildView(entry.view);
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.close();
    entry.disposeProtocol();
  };
  const bounds = (entry, value) => {
    const zoom = entry.window.webContents.getZoomFactor();
    entry.view.setBounds({
      x: Math.round(value.x * zoom),
      y: Math.round(value.y * zoom),
      width: Math.max(1, Math.round(value.width * zoom)),
      height: Math.max(1, Math.round(value.height * zoom)),
    });
  };
  const assign = (documentId, window) => {
    if (reopening.has(documentId)) throw new Error("文档正在保存并重新打开，请稍候");
    if (!window || window.isDestroyed()) throw new Error("目标文件窗口已关闭");
    observeHost(window);
    const entry = views.get(documentId);
    if (entry && entry.window.id !== window.id) {
      requireTransferSupport();
      cancelCapture(entry);
      const previous = entry.window;
      const attached = entry.attached;
      const visible = entry.view.getVisible();
      // TIPS: 重挂成功才提交宿主归属；失败仍保留原页面和模型，不能用关闭重开补救。
      try {
        entry.view.setVisible(false);
        if (attached && !previous.isDestroyed()) {
          previous.contentView.removeChildView(entry.view);
          entry.attached = false;
        }
        window.contentView.addChildView(entry.view);
      } catch (error) {
        if (!previous.isDestroyed()) {
          if (attached && !entry.attached) {
            previous.contentView.addChildView(entry.view);
            entry.attached = true;
          }
          entry.view.setVisible(visible);
        }
        throw error;
      }
      if (visibleDocuments.get(previous.id) === documentId)
        visibleDocuments.delete(previous.id);
      const previousHost = hosts.get(previous.id);
      if (previousHost?.focusedDocument === documentId)
        previousHost.focusedDocument = null;
      entry.window = window;
      entry.attached = true;
    }
    assignedWindows.set(documentId, window.id);
    publishLocation(documentId);
  };
  const transfer = async (documentId, window, isCurrent = () => true) => {
    if (reopening.has(documentId)) throw new Error("文档正在保存并重新打开，请稍候");
    if (!window || window.isDestroyed()) return false;
    const entry = views.get(documentId);
    if (entry && entry.window.id !== window.id) {
      requireTransferSupport();
      if (entry.window.isDestroyed()) return false;
      const controller = new AbortController();
      const stop = () => controller.abort();
      const source = entry.window;
      source.once("closed", stop);
      window.once("closed", stop);
      try {
        const ready = await waitForOfficeTransfer({
          documentId,
          signal: controller.signal,
          readStatus: (signal) =>
            client.getJson(
              `${base(entry.workspaceId, documentId)}/transfer-status`,
              { signal },
            ),
          showWait: (signal) =>
            dialog.showMessageBox(source, {
              type: "info",
              title: "等待文档任务完成",
              message: "文档任务或保存尚未完成，正在等待…",
              detail:
                "完成后会在目标窗口继续编辑。取消等待会保留原窗口的内容和编辑状态。",
              buttons: ["取消等待"],
              cancelId: 0,
              defaultId: 0,
              noLink: true,
              signal,
            }),
        });
        if (!ready || views.get(documentId) !== entry) return false;
      } finally {
        source.removeListener("closed", stop);
        window.removeListener("closed", stop);
      }
    }
    if (!isCurrent()) return false;
    assign(documentId, window);
    return true;
  };
  const show = async (
    { workspaceId, documentId, bounds: rectangle, activate = false, prepareOnly = false },
    window = getWindow(),
    verify = () => {},
  ) => {
    verify();
    if (reopening.has(documentId)) return;
    if (!window || window.isDestroyed()) return;
    const host = observeHost(window);
    const revision = host.revision;
    const generation = generations.get(documentId) ?? 0;
    const focusRevision = host.focusRevision;
    // TIPS: 刷新/隐藏使旧布局失效；异步查询返回后也不能把旧视图重新挂回聊天界面。
    const isCurrent = () => {
      try { verify(); } catch { return false; }
      return host.revision === revision &&
      (generations.get(documentId) ?? 0) === generation &&
      !reopening.has(documentId) &&
      !window.isDestroyed() &&
      (prepareOnly || window.isVisible()) &&
      !window.isMinimized();
    };
    /** 仅恢复所属可见页面的原焦点；用户已经转向聊天或请求过期时不接管输入。 */
    const restoreFocus = (entry) => {
      if (
        isCurrent() &&
        views.get(documentId) === entry &&
        visibleDocuments.get(window.id) === documentId &&
        assignedWindows.get(documentId) === window.id &&
        window.isFocused() &&
        ((activate && host.focusRevision === focusRevision) ||
          host.focusedDocument === documentId)
      )
        entry.view.webContents.focus();
    };
    if (!isCurrent()) return;
    const wasVisible = visibleDocuments.get(window.id) === documentId;
    // TIPS: 只在用户激活内容区时交接编辑页面；后台尺寸更新不能抢走另一窗口的输入焦点。
    if (!prepareOnly && activate && assignedWindows.get(documentId) !== window.id) {
      const transferred = await transfer(documentId, window, isCurrent);
      if (!isCurrent()) return;
      if (!transferred) return { here: false };
    }
    if (
      assignedWindows.has(documentId) &&
      assignedWindows.get(documentId) !== window.id
    ) {
      if (prepareOnly) requireTransferSupport();
      return { here: false };
    }
    if (!prepareOnly) {
      assignedWindows.set(documentId, window.id);
      visibleDocuments.set(window.id, documentId);
      for (const [id, entry] of views)
        if (id !== documentId && entry.window.id === window.id) hide(id, window);
    }
    let entry = views.get(documentId);
    if (!entry) {
      const document = (await client.getJson(base(workspaceId, documentId)))
        .document;
      if (
        !document?.previewUrl ||
        !["opening", "ready", "saving"].includes(document.state)
      )
        throw new Error(document?.error ?? "文档不可用");
      const preview = new URL(document.previewUrl);
      if (
        preview.protocol !== "http:" ||
        preview.hostname !== "127.0.0.1" ||
        preview.pathname !==
          `/static/${getOfficeDocumentKind(document.relativePath)}/pc.html`
      )
        throw new Error("Office 页面地址无效");
      // TIPS: 查询期间可能切换标签或关闭面板，过期请求不能重新显示页面。
      if (
        (!prepareOnly && (visibleDocuments.get(window.id) !== documentId || assignedWindows.get(documentId) !== window.id)) ||
        !isCurrent()
      )
        return;
      entry = views.get(documentId);
      if (entry) {
        if (prepareOnly) return { here: false };
        if (!entry.attached) {
          window.contentView.addChildView(entry.view);
          entry.attached = true;
        }
        bounds(entry, rectangle);
        entry.view.setVisible(true);
        restoreFocus(entry);
        return { here: true };
      }
      const partition = session.fromPartition(`office-${documentId}`);
      const kind = getOfficeDocumentKind(document.relativePath);
      const commit = { error: null };
      const resourceService = getResources();
      const resourceHost = {
        documentId,
        origin: preview.origin,
        filePath: preview.searchParams.get("localFilePath"),
        kind,
        // TIPS: 本机文件集合没有聊天能力，不能展示点击后必然被拒绝的 AI 编辑入口。
        selectionUi: Boolean(composer) && document.ownerSessionId !== "file-browser",
        commit,
        save: () => save(workspaceId, documentId),
        onCoreFailure: () => failPage(),
      };
      const resourceSession = resourceService.attach(partition, resourceHost);
      const preventDownload = (event) => {
        event.preventDefault();
      };
      partition.on("will-download", preventDownload);
      let view;
      try {
        view = new WebContentsView({
          webPreferences: {
            session: partition,
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            ...(composer ? { preload: fileURLToPath(new URL("./office-selection-preload.cjs", import.meta.url)) } : {}),
          },
        });
      } catch (error) {
        resourceSession.dispose();
        partition.removeListener("will-download", preventDownload);
        throw error;
      }
      entry = {
        view,
        window,
        workspaceId,
        pageId: document.pageId,
        ownerSessionId: document.ownerSessionId,
        kind,
        commit,
        resourceSession,
        attached: false,
        disposeProtocol() {
          resourceSession.dispose();
          partition.removeListener("will-download", preventDownload);
        },
      };
      // TIPS: 先登记存活页面再加载，重复 show 不会并发建立第二份文档模型。
      views.set(documentId, entry);
      view.setVisible(false);
      view.webContents.on("focus", () => {
        const currentHost = hosts.get(entry.window.id);
        if (
          currentHost &&
          views.get(documentId) === entry &&
          entry.attached &&
          visibleDocuments.get(entry.window.id) === documentId
        )
          currentHost.focusedDocument = documentId;
      });
      view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      view.webContents.on("will-navigate", (event, target) => {
        if (target !== document.previewUrl) event.preventDefault();
      });
      view.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) cancelCapture(entry);
      });
      view.webContents.on("before-input-event", async (event, input) => {
        if (!(input.control || input.meta) || input.type !== "keyDown") return;
        const key = input.key.toLowerCase();
        if (["s", "w", "o"].includes(key)) event.preventDefault();
        // TIPS: 组合期间只阻止文档快捷键，不执行宿主动作；直接放行会触发 SDK 自身保存。
        if (input.isComposing) return;
        if (kind === "slide" && ["s", "w", "o"].includes(key)) {
          try {
            const composing = await view.webContents.executeJavaScript(
              `(${isSlidePageComposing.toString()})()`,
            );
            if (composing !== false || views.get(documentId) !== entry) return;
          } catch {
            return;
          }
        }
        if (key === "s" && !input.shift)
          void save(workspaceId, documentId).catch((error) =>
            dialog.showErrorBox("文档保存失败", error.message),
          );
        if (key === "w")
          void close(workspaceId, documentId).catch((error) =>
            dialog.showErrorBox("文档关闭失败", error.message),
          );
        if (key === "o" && !input.shift)
          void onOpenFile?.(entry.window, {
            workspaceId,
            sessionId: document.ownerSessionId,
          }).catch((error) =>
            dialog.showErrorBox("文件打开失败", error.message),
          );
      });
      const failPage = () => {
        if (views.get(documentId) !== entry) return;
        destroy(documentId);
        // TIPS: 页面与原生进程分别存活；页面故障也必须由 Server 停写，不能仅隐藏空白视图。
        void client
          .postJson(`${base(workspaceId, documentId)}/page-failed`, {})
          .then(({ document }) => publishDocument(document))
          .catch((error) =>
            dialog.showErrorBox("文档故障状态同步失败", error.message),
          );
      };
      view.webContents.on("render-process-gone", failPage);
      if (kind === "slide")
        view.webContents.on("dom-ready", () => {
          void view.webContents
            .executeJavaScript(`(${installSlideKeyboardGuard.toString()})()`)
            .catch(failPage);
        });
      void view.webContents.loadURL(document.previewUrl).catch(failPage);
    }
    if (prepareOnly) return { here: false };
    if (
      !isCurrent() ||
      !views.has(documentId) ||
      visibleDocuments.get(window.id) !== documentId ||
      assignedWindows.get(documentId) !== window.id
    )
      return;
    if (!entry.attached) {
      window.contentView.addChildView(entry.view);
      entry.attached = true;
    }
    bounds(entry, rectangle);
    entry.view.setVisible(true);
    if (!wasVisible || activate)
      await client.postJson(`${base(workspaceId, documentId)}/context`, {
        pageId: entry.pageId,
        activate: true,
      });
    if (!isCurrent()) return;
    restoreFocus(entry);
    return { here: true };
  };
  /** 系统模态框位于原生编辑视图上方，两宿主共用，不靠网页 z-index 遮盖 WebContentsView。 */
  const askSwitch = async (window, input) => {
    if (!composer || input.sessionId === "file-browser") return null;
    const guard = await composer.request({ action: "guard", ...input, windowId: window?.id });
    if (!guard.needsConfirmation) return null;
    const closing = Boolean(input.closingDocumentId);
    const choice = await dialog.showMessageBox(window?.isVisible() ? window : getWindow(), {
      type: "question", title: closing ? "确认关闭文件" : "确认切换文件", message: closing ? "确认关闭文件" : "确认切换文件",
      detail: closing ? "对话框有文档选区。如果关闭当前文件，当前选区将被清空。是否确认关闭？" : "对话框有文档选区。如果切换查看新文件，当前选区将被清空。是否确认切换？",
      buttons: ["取消", "确认"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice.response !== 1) return false;
    return guard;
  };
  const finishSwitch = async (input, guard) => {
    if (!guard) return true;
    const result = await composer.request({ action: "clear", ...input, windowId: guard.windowId ?? input.windowId, epoch: guard.epoch, scope: guard.scope, referenceIds: guard.referenceIds, guards: guard.guards });
    if (!result.ok) return false;
    if (result.releaseIds?.length) {
      try { await client.postJson(`/workspace/${encodeURIComponent(input.workspaceId)}/office/selection-references/release`, { sessionId: input.sessionId, referenceIds: result.releaseIds }); }
      catch (error) { console.warn("Office 草稿登记释放失败，保留服务端记录", String(error)); }
    }
    return true;
  };
  /** 先确认和准备目标，成功后才清理草稿引用；文件读取、引擎或页面失败都保留原选择。 */
  const confirmFileTarget = async (window, input, verify = () => {}, onCreated = undefined) => {
    verify();
    if (!composer || input.sessionId === "file-browser") return true;
    input = { ...input, windowId: window?.id };
    const initial = await composer.request({ action: "guard", ...input });
    verify();
    if (!initial.needsConfirmation) return true;
    const target = await client.postJson(`/workspace/${encodeURIComponent(input.workspaceId)}/office/check-open-target`, { sessionId: input.sessionId, path: input.path });
    verify();
    const guardInput = { ...input, path: target.path, targetDocumentId: target.documentId };
    const guard = await askSwitch(window, guardInput);
    verify();
    if (guard === false) return false;
    if (!guard) return true;
    let prepared = null, committed = false;
    const cleanupPrepared = async () => {
      if (!prepared || assignedWindows.has(prepared.documentId)) return;
      await client.postJson(`${base(input.workspaceId, prepared.documentId)}/close`, { decision: "discard", onlyIfClean: true, sessionId: input.sessionId });
      destroy(prepared.documentId);
    };
    try {
    if (target.office && !input.readOnly) {
      const result = await client.postJson(`/workspace/${encodeURIComponent(input.workspaceId)}/office/open`, { sessionId: input.sessionId, path: target.path, activate: false }).catch(error => {
        if (error?.serverCode === "office_file_not_writable") throw new Error("原文件为只读或没有写入权限，不能打开编辑。请先在系统中确认文件写入权限后重试。", { cause: error });
        throw error;
      });
      const document = result.document;
      if (result.created === true && document.workspaceId === input.workspaceId && document.ownerSessionId === input.sessionId) prepared = document;
      verify();
      await show({ workspaceId: input.workspaceId, documentId: document.documentId, prepareOnly: true, bounds: { x: 0, y: 0, width: 1, height: 1 } }, window, verify);
      const deadline = Date.now() + 30_000;
      for (;;) {
        const current = (await client.getJson(base(input.workspaceId, document.documentId))).document;
        verify();
        if (current.state === "ready") break;
        if (current.state !== "opening" || Date.now() >= deadline) throw new Error(current.error ?? "目标文档尚未准备完成，请重试");
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (assignedWindows.has(document.documentId) && assignedWindows.get(document.documentId) !== window.id) {
        const status = await client.getJson(`${base(input.workspaceId, document.documentId)}/transfer-status`);
        verify();
        if (status.reason) throw new Error("请等待文档相关任务结束及交付完成后再切换");
      }
    }
    if (!window || window.isDestroyed()) return false;
    verify();
    committed = await finishSwitch(input, guard);
    // 布尔 API 保持不变；完整打开链负责在标签接管前回收预检新模型。
    if (committed && prepared && onCreated) onCreated(prepared, cleanupPrepared);
    return committed;
    } finally {
      // TIPS: 仅清理本次预检新建且尚未分配到任何窗口的模型，不触及已有标签或可见编辑内容。
      if (!committed && prepared && !assignedWindows.has(prepared.documentId)) {
        try {
          await cleanupPrepared();
        } catch (error) { console.warn("Office 预检模型清理失败，保留服务端记录", prepared.documentId, String(error)); }
      }
    }
  };
  /** 保存前等待调用文档的真实页面提交完成，旧页面不能确认恢复后的新模型。 */
  const prepareSave = async ({ workspaceId, documentId, pageId }) => {
    const entry = views.get(documentId);
    if (
      !entry ||
      entry.workspaceId !== workspaceId ||
      entry.pageId !== pageId ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error("文档编辑页面已失效，不能确认保存");
    const prepare =
      entry.kind === "doc"
        ? waitForWordPageCommit
        : entry.kind === "sheet"
          ? waitForSheetPageCommit
          : entry.kind === "slide"
            ? waitForSlidePageCommit
            : null;
    if (!prepare) throw new Error("此文档格式没有页面提交适配");
    await entry.view.webContents.executeJavaScript(
      `(${prepare.toString()})()`,
    );
    if (
      views.get(documentId) !== entry ||
      entry.view.webContents.isDestroyed()
    )
      throw new Error("文档编辑页面已失效，不能确认保存");
    if (entry.commit.error) throw entry.commit.error;
  };
  const closeDocument = async (workspaceId, documentId, verify = () => {}, reopenTarget = null) => {
    verify();
    if (reopening.has(documentId) && !reopenTarget)
      throw new Error("文档正在保存并重新打开，请稍候");
    let document = (await client.getJson(base(workspaceId, documentId)))
      .document;
    verify();
    if (!document.dirty && document.state === "ready" && views.has(documentId)) {
      // TIPS: 输入或撤销/重做可能仍在页面缓冲中；先确认提交，再读取 dirty，避免静默保存关闭。
      await prepareSave({ workspaceId, documentId, pageId: document.pageId });
      document = (await client.getJson(base(workspaceId, documentId))).document;
      verify();
    }
    const sourceWindow = views.get(documentId)?.window ?? getWindow();
    if (reopenTarget) {
      if (document.state !== "ready") throw new Error("文档尚未就绪，请稍候再打开独立窗口");
      const status = await client.getJson(`${base(workspaceId, documentId)}/transfer-status`);
      verify();
      if (status.reason) throw new Error("请等待文档相关任务结束及交付完成后重试");
    }
    const guardInput = { workspaceId, sessionId: document.ownerSessionId, closingDocumentId: documentId };
    const selectionGuard = await askSwitch(sourceWindow, guardInput);
    verify();
    if (selectionGuard === false) return false;
    let decision = "save";
    if (
      reopenTarget || document.dirty ||
      document.state === "opening" ||
      document.state === "error"
    ) {
      const options = {
        type: /** @type {const} */ ("question"),
        title: reopenTarget ? "在独立窗口重新打开" : "关闭文档",
        message: reopenTarget ? `保存并在独立窗口重新打开“${document.name}”？` : `是否保存“${document.name}”的修改？`,
        ...(reopenTarget ? { detail: "当前平台暂不支持无损接续编辑。将先保存并关闭原编辑会话，再打开同一文件；光标、选区和撤销历史不会保留。取消后保留原文档。" } : {}),
        buttons: reopenTarget ? ["保存并转到独立窗口", "取消"] : ["保存并关闭", "放弃修改", "取消"],
        defaultId: 0,
        cancelId: reopenTarget ? 1 : 2,
        noLink: true,
      };
      const window = views.get(documentId)?.window ?? getWindow();
      const result = await (window
        ? dialog.showMessageBox(window, options)
        : dialog.showMessageBox(options));
      verify();
      if (reopenTarget ? result.response !== 0 : result.response === 2) return false;
      decision = result.response === 0 ? "save" : "discard";
    }
    if (selectionGuard) {
      const current = await composer.request({ action: "guard", ...guardInput });
      verify();
      if (current.epoch !== selectionGuard.epoch || current.scope !== selectionGuard.scope) return false;
    }
    if (reopenTarget && (reopenTarget.isDestroyed() || sourceWindow?.isDestroyed())) return false;
    try {
      const result = await client.postJson(`${base(workspaceId, documentId)}/close`, {
        decision,
        ...(decision === "discard" && document.pageId && document.engineFileId
          ? { pageId: document.pageId, engineFileId: document.engineFileId } : {}),
      });
      if (reopenTarget && result.document?.state !== "closed")
        throw new Error("未确认原文档会话已关闭，已停止重新打开");
    } catch (error) {
      if (reopenTarget || error?.status !== 409) throw error;
      verify();
      if (error.serverCode === "office_run_active") {
        if (sourceWindow && !sourceWindow.isDestroyed()) await dialog.showMessageBox(sourceWindow, {
          type: "info", title: "暂不能关闭文档",
          message: "文档相关任务仍在运行或交付，文档保持打开。",
          detail: "请在任务和交付完成后再次关闭。", buttons: ["知道了"], noLink: true,
        });
        return false;
      }
      if (decision !== "save" || !document.engineFileId || !document.pageId ||
          !["office_file_changed", "office_save_failed"].includes(error.serverCode)) throw error;
      if (!sourceWindow || sourceWindow.isDestroyed()) return false;
      const conflict = error.serverCode === "office_file_changed";
      const choice = await dialog.showMessageBox(sourceWindow, {
        type: "warning", title: conflict ? "原文件已变化" : "无法确认保存",
        message: conflict ? `“${document.name}”已在外部修改或移走，未覆盖原件。` : `未能确认“${document.name}”的保存结果。`,
        detail: "另存为会把当前编辑内容写到新文件。放弃内部修改将关闭当前文档，保留磁盘上的文件。",
        buttons: ["另存为并关闭", "放弃内部修改", "取消"], defaultId: 2, cancelId: 2, noLink: true,
      });
      if (choice.response !== 0 && choice.response !== 1) return false;
      verify();
      const expected = { pageId: document.pageId, engineFileId: document.engineFileId };
      let path;
      if (choice.response === 0) {
        const result = await dialog.showSaveDialog(sourceWindow, {
          title: "另存为新文件并关闭", defaultPath: document.name.replace(/(\.[^.]+)$/, "-内部副本$1"),
        });
        if (result.canceled || !result.filePath) return false;
        path = result.filePath;
      }
      if (selectionGuard) {
        const current = await composer.request({ action: "guard", ...guardInput });
        if (current.epoch !== selectionGuard.epoch || current.scope !== selectionGuard.scope) return false;
      }
      verify();
      if (sourceWindow.isDestroyed() || (views.has(documentId) && views.get(documentId)?.window !== sourceWindow)) return false;
      if (path && !client.postHostJson) throw new Error("本机另存服务不可用，文档保持打开");
      const result = path
        ? await client.postHostJson?.(`${base(workspaceId, documentId)}/close-to-copy`, { ...expected, path })
        : await client.postJson(`${base(workspaceId, documentId)}/close`, { ...expected, decision: "discard" });
      if (result?.document?.state !== "closed" || result.document.documentId !== documentId)
        throw new Error("未能确认文档关闭，请保留当前窗口核对文件。");
    }
    destroy(documentId);
    // TIPS: 模型已关闭是不可回退的事实，草稿桥退出不能阻止宿主同步移除该标签。
    try { await finishSwitch(guardInput, selectionGuard); } catch (error) { console.warn("Office 关闭后清理选区失败", documentId, String(error)); }
    for (const window of windows())
      window.webContents.send("jugglework:office:closed", {
        documentId,
        workspaceId,
        path: document.relativePath,
        sessionId: document.ownerSessionId,
      });
    // TIPS: 退出或重启中途取消时，已经关闭的模型也必须同步移除标签。
    onDocumentClosed?.(documentId);
    return true;
  };
  /** 关闭失败保留模型与宿主，只转换可信错误码，不透传服务端正文或文件路径。 */
  const close = async (workspaceId, documentId, verify = () => {}, reopenTarget = null) => {
    try {
      return await closeDocument(workspaceId, documentId, verify, reopenTarget);
    } catch (error) {
      if (!(error instanceof ManagedRuntimeClientError)) throw error;
      const messages = {
        office_file_changed: "原文件已在外部修改或移走，未覆盖原件。请先核对文件。",
        office_copy_target: "请选择可写位置和同格式的新文件名，文档保持打开。",
        office_document_in_use: "不能覆盖已打开的文档，请选择新文件名。",
        office_copy_pending: "尚未确认副本保存并关闭，请保留当前窗口并核对副本。",
        office_save_failed: "未能确认保存，请保留当前窗口并核对文件。",
        office_file_not_writable: "原文件为只读或没有写入权限，未能保存关闭。文档保持打开，请先在系统中确认文件写入权限后再保存。",
        office_readonly_required: "原文件为只读或没有写入权限，未能保存关闭。文档保持打开，请先在系统中确认文件写入权限后再保存。",
        office_not_ready: "文档尚未就绪，未能关闭。请等待加载或保存完成后重试。",
        office_selection_save_blocked: "文档选区操作仍在运行或尚未核对，未能保存关闭。请核对修改后重试。",
        office_model_invalidated: "文档模型已失效，未能确认保存关闭。请保留当前窗口并核对文件状态。",
        office_run_active: "请等待文档相关任务结束及交付完成后重试",
      };
      const message = error.serverCode && Object.hasOwn(messages, error.serverCode) ? messages[error.serverCode]
        : error.code === "timeout" ? "关闭请求超时，尚未确认保存或关闭结果。请保留当前窗口，待服务恢复后核对文件状态再重试。"
        : error.code === "unavailable" ? "本地文档服务暂不可用，未能确认保存关闭。请保留当前窗口，待服务恢复后重试。"
        : "未能确认文档保存关闭，请保留当前窗口并检查文件写入权限及本地文档服务后重试。";
      throw new Error(message, { cause: error });
    }
  };
  /** 显式保存关闭重开，不冒充存活页面迁移；只有文件窗口入口可选择此降级流程。 */
  const openInWindow = async (document, window, restore, isCurrent = () => true, onCreated = (_document) => {}) => {
    const verify = () => { if (!isCurrent()) throw new Error("文件窗口来源已关闭"); };
    verify();
    const documentId = document.documentId;
    const entry = views.get(documentId);
    if (!entry || entry.window.id === window.id || (platform === "darwin" && arch === "arm64"))
      return await transfer(documentId, window, isCurrent) ? document : null;
    if (reopening.has(documentId)) throw new Error("文档正在保存并重新打开，请稍候");
    const source = entry.window;
    reopening.add(documentId);
    // 使已经在途的布局失效，而不仅阻止新的 show；取消后由 finally 触发重新测量。
    observeHost(source).revision++;
    try {
      if (!await close(document.workspaceId, documentId, verify, window)) return null;
      // close 的服务端响应确认模型已释放；同时等待旧页面真正销毁，避免重开时资源仍被占用。
      const released = entry.view.webContents.isDestroyed() ? Promise.resolve() : new Promise((resolve, reject) => {
          const contents = entry.view.webContents;
          const done = () => { clearTimeout(timer); resolve(undefined); };
          const timer = setTimeout(() => { contents.removeListener("destroyed", done); reject(new Error("原文档页面尚未释放，请稍后从文件列表重新打开")); }, 5000);
          contents.once("destroyed", done);
        });
      let failedDocument = null;
      const reopen = async (host, verifyHost = () => {}) => {
        await released;
        verifyHost();
        if (host.isDestroyed()) throw new Error("目标文件窗口已关闭");
        // TIPS: open 的启动失败会保留 error 会话；用户选择恢复后必须 recover 该身份，普通 open 只会复用错误。
        const failed = failedDocument;
        const { document: opened, created } = failed
          ? await client.postJson(`${base(failed.workspaceId, failed.documentId)}/recover`, {})
          : await client.postJson(`/workspace/${encodeURIComponent(document.workspaceId)}/office/open`, {
              sessionId: document.ownerSessionId, path: document.relativePath,
            });
        if (created === true && opened.workspaceId === document.workspaceId && opened.ownerSessionId === document.ownerSessionId) onCreated(opened);
        verifyHost();
        if (failed) destroy(failed.documentId);
        if (opened.state === "error") {
          failedDocument = opened;
          throw new Error(opened.error ?? "文档重新打开失败");
        }
        if (host.isDestroyed()) throw new Error("目标文件窗口已关闭");
        // 使用新模型身份；原 documentId 只用于阻止旧布局请求重建页面。
        reopening.delete(documentId);
        assign(opened.documentId, host);
        return opened;
      };
      try {
        return await reopen(window, verify);
      } catch (error) {
        verify();
        const choice = await dialog.showMessageBox(!source.isDestroyed() ? source : getWindow(), {
          type: "error", title: "独立窗口打开失败", message: "文档已保存，但未能在独立窗口重新打开。",
          detail: `${error.message}\n可在原窗口重新打开同一文件；已保存的内容仍在原路径。`,
          buttons: ["在原窗口重新打开", "稍后从文件列表打开"], defaultId: 0, cancelId: 1, noLink: true,
        });
        if (choice.response === 0 && !source.isDestroyed()) {
          const opened = await reopen(source);
          await restore(source, opened);
          // 原宿主已接回模型，不再属于目标窗口失败回滚可回收的模型。
          onCreated(undefined);
          source.show(); source.focus();
          // 主窗口可能已离开聊天路由；事件已发送不代表恢复成功，必须看到真实页面建立。
          const deadline = Date.now() + 5000;
          while (views.get(opened.documentId)?.window.id !== source.id) {
            if (source.isDestroyed() || Date.now() >= deadline)
              throw new Error("原窗口尚未完成恢复。文件已保存，请从文件列表重新打开同一路径");
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        }
        return null;
      }
    } finally {
      reopening.delete(documentId);
      if (views.get(documentId) === entry && !source.isDestroyed()) {
        publishLocation(documentId);
        source.webContents.send("jugglework:office:layout-invalidated");
      }
    }
  };
  return {
    /** 原生页面已绑定身份，渲染层只报告显示区域。 */
    registerIpc(ipcMain) {
      ipcMain.handle("jugglework:office:reveal-selection", async (event, input) => {
        const window = owner(event);
        const verify = authorizeReferences?.(event, input) || (() => {});
        const { reference } = await client.postJson(`/workspace/${encodeURIComponent(input.workspaceId)}/office/selection-references/reveal`, { sessionId: input.sessionId, referenceId: input.referenceId });
        verify();
        const entry = views.get(reference.documentId);
        if (!entry || entry.pageId !== reference.sourcePageId || entry.workspaceId !== input.workspaceId ||
          entry.window !== window ||
          entry.view.webContents.isDestroyed() || !entry.attached || visibleDocuments.get(entry.window.id) !== reference.documentId)
          throw new Error("请先打开选区所属文件，再点击标签定位");
        entry.window.show(); entry.window.focus(); entry.view.webContents.focus();
        await entry.view.webContents.executeJavaScript(`(${revealOfficePageSelection.toString()})(${JSON.stringify(reference.locator)})`);
        return { ok: true };
      });
      ipcMain.handle("jugglework:office:confirm-file-switch", (event, input) => confirmFileTarget(owner(event), input, authorizeContext?.(event, input) || undefined));
      ipcMain.handle("jugglework:office:release-selections", (event, input) => {
        owner(event);
        authorizeReferences?.(event, input);
        return client.postJson(`/workspace/${encodeURIComponent(input.workspaceId)}/office/selection-references/release`, { sessionId: input.sessionId, referenceIds: input.referenceIds });
      });
      const pageSource = (event) => {
        const source = [...views].find(([, entry]) => entry.view.webContents === event.sender);
        if (!composer || !source || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame)
          throw new Error("选区所属页面已失效");
        const [documentId, entry] = source;
        return { documentId, entry };
      };
      ipcMain.handle("jugglework:office:selection-capture", async (event, input) => {
        const { documentId, entry } = pageSource(event);
        if (entry.ownerSessionId === "file-browser") return { error: { message: "请先将文件添加到目标聊天，再从聊天中打开并使用 AI 编辑" } };
        if (typeof input?.captureId !== "string" || input.captureId.length > 256) throw new Error("选区采集身份无效");
        if (entry.captureRequest || entry.pendingSelection) throw new Error("选区正在采集，请先取消后重新选择");
        const window = entry.window;
        const task = { captureId: input.captureId, controller: new AbortController() };
        entry.captureRequest = task;
        const current = () => views.get(documentId) === entry && entry.captureRequest === task &&
          !task.controller.signal.aborted && !event.sender.isDestroyed() && event.senderFrame === event.sender.mainFrame &&
          entry.window === window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() &&
          entry.attached && entry.view.getVisible() && visibleDocuments.get(window.id) === documentId &&
          assignedWindows.get(documentId) === window.id;
        const requireCurrent = () => {
          if (!current() || !window.isFocused()) throw new Error("文件窗口已变化，请重新选择");
        };
        const body = {
          sessionId: entry.ownerSessionId, pageId: entry.pageId, captureId: input.captureId,
          expectedSelection: input.expectedSelection,
        };
        const capture = async () => client.postJson(`${base(entry.workspaceId, documentId)}/selection-references`, body).catch(async (error) => {
          if (!(error instanceof ManagedRuntimeClientError) || error.status !== 409 || error.serverCode !== "office_selection_review_required") throw error;
          requireCurrent();
          // 客户端错误没有 details；从已绑定文档重新读取代次，绝不采用页面提供的 reviewed 字段。
          const { document } = await client.getJson(base(entry.workspaceId, documentId));
          requireCurrent();
          if (document?.documentId !== documentId || document.workspaceId !== entry.workspaceId || document.pageId !== entry.pageId || document.ownerSessionId !== entry.ownerSessionId ||
              document.state !== "ready" || typeof document.engineFileId !== "string" || !document.engineFileId)
            throw new Error("文档模型已变化，请重新选择");
          const expectedGeneration = `${document.pageId}:${document.engineFileId}`;
          const stop = () => { if (entry.captureRequest === task) cancelCapture(entry); };
          const otherWindow = (_event, focused) => { if (focused !== window) stop(); };
          app.on("did-resign-active", stop);
          app.on("browser-window-focus", otherWindow);
          event.sender.send("jugglework:office:selection-review-pending", { captureId: input.captureId, pending: true });
          let choice;
          try {
            choice = await dialog.showMessageBox(window, {
              type: "warning", title: "核对文档修改",
              message: "存在尚未核对的修改，请检查文档；确认保留当前内容后可重新选择继续编辑。",
              buttons: ["取消", "我已核对，保留并继续"], defaultId: 0, cancelId: 0, noLink: true,
              signal: task.controller.signal,
            });
          } finally {
            app.removeListener("did-resign-active", stop);
            app.removeListener("browser-window-focus", otherWindow);
            if (!event.sender.isDestroyed()) event.sender.send("jugglework:office:selection-review-pending", { captureId: input.captureId, pending: false });
          }
          requireCurrent();
          if (choice.response !== 1) throw new Error("已取消核对，请重新选择");
          const { document: latest } = await client.getJson(base(entry.workspaceId, documentId));
          requireCurrent();
          if (latest?.documentId !== documentId || latest.workspaceId !== entry.workspaceId || latest.ownerSessionId !== entry.ownerSessionId ||
              latest.state !== "ready" || `${latest.pageId}:${latest.engineFileId}` !== expectedGeneration)
            throw new Error("核对期间文档模型已变化，请重新选择");
          if (!client.postHostJson) throw new Error("本机核对服务不可用，请重试");
          return client.postHostJson(`${base(entry.workspaceId, documentId)}/selection-references/review-confirmed`, {
            ...body, expectedGeneration,
          }, { signal: task.controller.signal });
        });
        try {
          requireCurrent();
          const owner = await composer.request({ action: "prepare", windowId: window.id, workspaceId: entry.workspaceId, sessionId: entry.ownerSessionId });
          requireCurrent();
          const result = await capture().catch(officeSelectionFailure);
          if (result.error) return result;
          if (!current() || !window.isFocused()) {
            await client.postJson(`/workspace/${encodeURIComponent(entry.workspaceId)}/office/selection-references/release`, { sessionId: entry.ownerSessionId, referenceIds: [result.reference.referenceId] });
            throw new Error("文件窗口已变化，请重新选择");
          }
          entry.pendingSelection = { captureId: input.captureId, reference: result.reference, ownerEpoch: owner.epoch, bridgeGeneration: owner.bridgeGeneration, windowId: window.id, instructionId: `osi_${randomUUID()}` };
          return { reference: result.reference };
        } finally {
          if (entry.captureRequest === task && !entry.pendingSelection) entry.captureRequest = null;
        }
      });
      ipcMain.handle("jugglework:office:selection-submit", async (event, input) => {
        const { entry } = pageSource(event);
        if (entry.completedSelection === input?.captureId) return { ok: true };
        const pending = entry.pendingSelection;
        if (!pending || pending.captureId !== input?.captureId || pending.reference.referenceId !== input.referenceId ||
            typeof input.text !== "string" || input.text.length > 32_768 || !["add", "send"].includes(input.mode)) throw new Error("选区已失效，请重新选择");
        if (entry.submittingSelection) throw new Error("选区正在添加，请稍候");
        entry.submittingSelection = true;
        try {
          await client.postJson(`/workspace/${encodeURIComponent(entry.workspaceId)}/office/selection-references/validate`, {
            sessionId: entry.ownerSessionId, referenceIds: [pending.reference.referenceId],
          });
          if (entry.window.id !== pending.windowId) throw new Error("文件宿主已变化，请重新选择");
          const result = await composer.request({ action: "append", windowId: pending.windowId, workspaceId: entry.workspaceId, sessionId: entry.ownerSessionId,
            reference: pending.reference, instructionId: pending.instructionId, epoch: pending.ownerEpoch, bridgeGeneration: pending.bridgeGeneration, text: input.text, mode: input.mode });
          entry.pendingSelection = null;
          cancelCapture(entry);
          entry.completedSelection = input.captureId;
          return result;
        } finally { entry.submittingSelection = false; }
      });
      ipcMain.handle("jugglework:office:selection-cancel", async (event, input) => {
        const { entry } = pageSource(event);
        if (entry.captureRequest?.captureId === input?.captureId) cancelCapture(entry);
        if (entry.pendingSelection?.captureId === input?.captureId) {
          const pending = entry.pendingSelection; entry.pendingSelection = null;
          await client.postJson(`/workspace/${encodeURIComponent(entry.workspaceId)}/office/selection-references/release`, {
            sessionId: entry.ownerSessionId, referenceIds: [pending.reference.referenceId],
          });
        }
        return { ok: true };
      });
      const owner = (event) => {
        const window =
          resolveWindow?.(event.sender) ??
          (event.sender === getWindow()?.webContents
            ? getWindow()
            : null);
        if (!window || window.isDestroyed() || event.sender.isDestroyed() || event.senderFrame !== event.sender.mainFrame) throw new Error("Office view requires its host window");
        return window;
      };
      ipcMain.handle("jugglework:office:show", async (event, input) => {
        return show(input, owner(event), authorizeTarget?.(event, input) || undefined);
      });
      ipcMain.handle(
        "jugglework:office:resources",
        async (event, input = {}) => {
          owner(event);
          authorizeTarget?.(event, input);
          const service = getResources();
          if (!input.documentId || !views.has(input.documentId)) return null;
          return service.state(input.documentId);
        },
      );
      ipcMain.handle("jugglework:office:font-retry", async (event, id) => {
        owner(event);
        const verify = authorizeTarget?.(event, { documentId: id }) || (() => {});
        const entry = views.get(id);
        await entry?.resourceSession?.retry();
        verify();
      });
      ipcMain.handle("jugglework:office:recover", async (event, input) => {
        const window = owner(event);
        const verify = authorizeTarget?.(event, input) || (() => {});
        const document = (
          await client.getJson(base(input.workspaceId, input.documentId))
        ).document;
        verify();
        if (document.state !== "error") throw new Error("文档无需故障恢复");
        const result = await dialog.showMessageBox(window, {
          type: "warning",
          title: "重新打开已保存版本",
          message: `重新打开“${document.name}”的已保存版本？`,
          detail: "未保存的修改和撤销记录将丢失。取消后保留当前状态。",
          buttons: ["重新打开已保存版本", "取消"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (result.response !== 0) return null;
        verify();
        const recovered = (
          await client.postJson(
            `${base(input.workspaceId, input.documentId)}/recover`,
            {},
          )
        ).document;
        verify();
        destroy(input.documentId);
        assignedWindows.set(input.documentId, window.id);
        publishLocation(input.documentId);
        publishDocument(recovered);
        return recovered;
      });
      ipcMain.handle("jugglework:office:snapshot", async (event, id) => {
        owner(event);
        const verify = authorizeTarget?.(event, { documentId: id }) || (() => {});
        const entry = views.get(id);
        if (!entry || entry.view.webContents.isDestroyed()) return null;
        const image = await entry.view.webContents.capturePage();
        verify();
        return image.toDataURL();
      });
      ipcMain.handle(
        "jugglework:office:hide",
        async (event, id, snapshot = false) => {
          const window = owner(event);
          const verify = authorizeTarget?.(event, { documentId: id }) || (() => {});
          const entry = views.get(id);
          if (
            snapshot &&
            entry?.window.id === window.id &&
            visibleDocuments.get(window.id) === id
          )
            visibleDocuments.delete(window.id);
          const image =
            snapshot &&
            entry?.window.id === window.id &&
            !entry.view.webContents.isDestroyed()
              ? await entry.view.webContents.capturePage().catch(() => null)
              : null;
          verify();
          if (!snapshot || visibleDocuments.get(window.id) !== id) {
            hide(id, window);
            if (snapshot) window.webContents.focus();
          }
          return image?.toDataURL();
        },
      );
      ipcMain.handle("jugglework:office:close", async (event, input) => {
        const window = owner(event);
        const verify = authorizeTarget?.(event, input) || (() => {});
        const host = views.get(input.documentId)?.window;
        if (host && host.id !== window.id) {
          host.show();
          host.focus();
          return false;
        }
        return close(input.workspaceId, input.documentId, verify);
      });
      ipcMain.handle("jugglework:office:destroy", (event, id) => {
        owner(event);
        authorizeTarget?.(event, { documentId: id });
        destroy(id);
      });
    },
    /** 查询所属文档的可见存活页面；不使用全局窗口焦点，也不沿用后台页面选区。 */
    async readSelection({ workspaceId, documentId, pageId }) {
      const entry = views.get(documentId);
      const current = () =>
        entry &&
        views.get(documentId) === entry &&
        entry.workspaceId === workspaceId &&
        entry.pageId === pageId &&
        !entry.view.webContents.isDestroyed() &&
        entry.attached &&
        visibleDocuments.get(entry.window.id) === documentId &&
        entry.view.getVisible();
      if (!current()) return null;
      const selection = await entry.view.webContents.executeJavaScript(
        `(${readOfficePageSelection.toString()})(${JSON.stringify(entry.kind)})`,
      );
      return current() ? selection : null;
    },
    /** 读取同一存活 Word 模型的有界原文；后台页面同样可核对，页面换代即拒绝。 */
    async readText({ workspaceId, documentId, pageId, ranges, version }) {
      const entry = views.get(documentId);
      const current = () => entry && views.get(documentId) === entry && entry.workspaceId === workspaceId &&
        entry.pageId === pageId && entry.kind === "doc" && !entry.view.webContents.isDestroyed();
      if (!current()) return null;
      const texts = await entry.view.webContents.executeJavaScript(
        `(${readOfficePageText.toString()})(${JSON.stringify({ ranges, version })})`,
      );
      return current() ? texts : null;
    },
    /** 保存或关闭前确认当前文档页面的输入已提交。 */
    prepareSave,
    /** 将同一个存活页面重挂到新宿主，不保存关闭、不重新导入模型。 */
    assign,
    /** 等待所属运行、交付与保存结束再交接；取消时保持原页面和模型。 */
    transfer,
    openInWindow,
    /** 由独立窗口管理器关闭已确认属于该窗口的模型。 */
    close,
    /** 系统打开、文件选择器和独立窗口 tab 均先通过所属聊天草稿的切换检查。 */
    confirmFileTarget,
    /** 只关闭指定窗口拥有的文档；任一取消或失败都保持窗口存活。 */
    async closeWindow(window) {
      for (const [id, windowId] of [...assignedWindows]) {
        if (windowId !== window.id) continue;
        const entry = views.get(id);
        if (entry && !(await close(entry.workspaceId, id))) return false;
        if (!entry) assignedWindows.delete(id);
      }
      return true;
    },
    /** 应用退出前处理所有文档，取消或保存失败时保持运行。 */
    async prepareQuit() {
      const { items } = await client
        .getJson("/office/documents")
        .catch((error) => {
          if (views.size) throw error;
          return { items: [] };
        });
      for (const document of items)
        if (!(await close(document.workspaceId, document.documentId)))
          return false;
      return true;
    },
    /** 主窗口实际销毁前需要先处理仍存活的文档。 */
    hasViews() {
      return views.size > 0;
    },
    /** Runtime 已完成关闭后释放所有视图。 */
    destroy() {
      for (const id of [...views.keys()]) destroy(id);
      for (const host of [...hosts.values()]) host.dispose();
    },
  };
}
