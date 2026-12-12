// Local UI-control HTTP bridge: a loopback server exposing the legacy
// /snapshot, /actions and /execute routes plus the semantic /context, /query
// and /command surface. Dispatched to the renderer's window.__juggleworkControl.
// Extracted from main.mjs; state and lifecycle live in this factory
// (createRuntimeManager pattern).
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { app } from "electron";

/** 创建本机控制服务；保存确认发送到文档所属原生页面，不激活窗口。 */
export function createUiControlServer({ appName, appIdentifier, getWindow, prepareOfficeSave, cloudDocsRequest, nativeActionsRequest, readOfficeSelection, readOfficeText, juggleGameRequest }) {
  let uiControlServer = null;
  let uiControlDiscoveryPath = null;
  const uiControlToken = randomBytes(32).toString("hex");

  function sendJsonResponse(response, statusCode, payload) {
    response.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(payload));
  }

  function readJsonRequestBody(request) {
    return new Promise((resolve, reject) => {
      let raw = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 128_000) {
          reject(new Error("Request body too large"));
          request.destroy();
        }
      });
      request.on("end", () => {
        if (!raw.trim()) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          reject(new Error("Request body must be JSON"));
        }
      });
      request.on("error", reject);
    });
  }

  function authorizedUiControlRequest(request) {
    const auth = request.headers.authorization ?? "";
    return auth === `Bearer ${uiControlToken}`;
  }

  function jsonForJavaScript(value) {
    return JSON.stringify(JSON.stringify(value ?? {}));
  }

  async function evaluateJuggleWorkControl(expression) {
    const win = await getWindow();
    // Commands mutate renderer state directly and do not require the desktop
    // window to become active. Foreground activation must be an explicit
    // affordance, never an implicit side effect of remote control.
    return win.webContents.executeJavaScript(expression, true);
  }

  async function runJuggleWorkControlCommand(command, args = {}) {
    const argsJsonLiteral = jsonForJavaScript(args);
    if (command === "snapshot") {
      return evaluateJuggleWorkControl(`(async () => {
        const control = window.__juggleworkControl;
        if (!control) return { ok: false, error: "JuggleWork control surface is not available yet." };
        control.setEnabled?.(true);
        return { ok: true, ...control.snapshot() };
      })()`);
    }
    if (command === "actions") {
      return evaluateJuggleWorkControl(`(async () => {
        const control = window.__juggleworkControl;
        if (!control) return { ok: false, error: "JuggleWork control surface is not available yet." };
        control.setEnabled?.(true);
        return { ok: true, actions: control.listActions() };
      })()`);
    }
    if (command === "context") {
      return evaluateJuggleWorkControl(`(async () => {
        const control = window.__juggleworkControl;
        if (!control) return { ok: false, error: "JuggleWork control surface is not available yet." };
        return { ok: true, context: control.context() };
      })()`);
    }
    if (command === "query" || command === "command") {
      return evaluateJuggleWorkControl(`(async () => {
        const control = window.__juggleworkControl;
        const input = JSON.parse(${argsJsonLiteral});
        if (!control) return { ok: false, error: "JuggleWork control surface is not available yet." };
        if (!input || typeof input.id !== "string" || !input.id.trim()) {
          return { ok: false, error: "Missing JuggleWork affordance id." };
        }
        return control[${JSON.stringify(command)}](input);
      })()`);
    }
    if (command === "execute") {
      return evaluateJuggleWorkControl(`(async () => {
        const control = window.__juggleworkControl;
        const input = JSON.parse(${argsJsonLiteral});
        if (!control) return { ok: false, error: "JuggleWork control surface is not available yet." };
        if (!input || typeof input.actionId !== "string" || !input.actionId.trim()) {
          return { ok: false, error: "Missing JuggleWork actionId." };
        }
        control.setEnabled?.(true);
        return control.execute(input.actionId, input.args ?? {});
      })()`);
    }
    return { ok: false, error: `Unknown JuggleWork control command: ${command}` };
  }

  async function start() {
    if (uiControlServer) return;
    uiControlServer = createServer(async (request, response) => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        if (request.method === "GET" && url.pathname === "/health") {
          sendJsonResponse(response, 200, { ok: true, app: appName, version: 2 });
          return;
        }
        if (!authorizedUiControlRequest(request)) {
          sendJsonResponse(response, 401, { ok: false, error: "Unauthorized" });
          return;
        }
        if (request.method === "POST" && url.pathname === "/office/prepare-save") {
          if (!prepareOfficeSave) throw new Error("文档保存通道不可用");
          await prepareOfficeSave(await readJsonRequestBody(request));
          sendJsonResponse(response, 200, { ok: true });
          return;
        }
        if (request.method === "POST" && url.pathname === "/cloud-docs/request") {
          if (!cloudDocsRequest) throw new Error("云文档通道不可用");
          const result = await cloudDocsRequest(await readJsonRequestBody(request));
          sendJsonResponse(response, 200, { ok: true, ...result });
          return;
        }
        if (request.method === "POST" && url.pathname === "/native-actions/request") {
          if (!nativeActionsRequest) {
            sendJsonResponse(response, 200, { ok: false, code: "native_actions_unavailable", error: "原生能力通道不可用" });
            return;
          }
          try {
            const result = await nativeActionsRequest(await readJsonRequestBody(request));
            sendJsonResponse(response, 200, { ok: true, result });
          } catch (error) {
            // TIPS: 结构化错误码原样回给 Server，方便区分"无结果"和"无法查询"。
            sendJsonResponse(response, 200, { ok: false, code: typeof error?.code === "string" ? error.code : "native_action_failed", error: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        if (request.method === "POST" && url.pathname === "/jugglegame/request") {
          if (!juggleGameRequest) {
            sendJsonResponse(response, 200, { ok: false, code: "GAME_WORKSPACE_UNAVAILABLE", error: "游戏工坊通道不可用" });
            return;
          }
          try {
            const result = await juggleGameRequest(await readJsonRequestBody(request));
            sendJsonResponse(response, 200, { ok: true, result });
          } catch (error) {
            // The error code is the contract: GAME_* series travels verbatim so a tool can report it.
            sendJsonResponse(response, 200, {
              ok: false,
              code: typeof error?.code === "string" ? error.code : "GAME_FAILED",
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return;
        }
        if (request.method === "POST" && url.pathname === "/office/selection") {
          if (!readOfficeSelection) throw new Error("文档选区通道不可用");
          const selection = await readOfficeSelection(await readJsonRequestBody(request));
          sendJsonResponse(response, 200, { ok: true, selection });
          return;
        }
        if (request.method === "POST" && url.pathname === "/office/text") {
          if (!readOfficeText) throw new Error("文档正文通道不可用");
          const texts = await readOfficeText(await readJsonRequestBody(request));
          sendJsonResponse(response, 200, { ok: true, texts });
          return;
        }
        if (request.method === "GET" && url.pathname === "/snapshot") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("snapshot"));
          return;
        }
        if (request.method === "GET" && url.pathname === "/actions") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("actions"));
          return;
        }
        if (request.method === "GET" && url.pathname === "/context") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("context"));
          return;
        }
        if (request.method === "POST" && url.pathname === "/query") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("query", await readJsonRequestBody(request)));
          return;
        }
        if (request.method === "POST" && url.pathname === "/command") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("command", await readJsonRequestBody(request)));
          return;
        }
        if (request.method === "POST" && url.pathname === "/execute") {
          sendJsonResponse(response, 200, await runJuggleWorkControlCommand("execute", await readJsonRequestBody(request)));
          return;
        }
        sendJsonResponse(response, 404, { ok: false, error: "Not found" });
      } catch (error) {
        sendJsonResponse(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    });
    await new Promise((resolve, reject) => {
      uiControlServer.once("error", reject);
      uiControlServer.listen(0, "127.0.0.1", () => resolve(undefined));
    });
    const address = uiControlServer.address();
    const port = typeof address === "object" && address ? address.port : null;
    if (!port) throw new Error("Could not start JuggleWork UI control bridge.");
    uiControlDiscoveryPath = path.join(app.getPath("userData"), "jugglework-ui-control.json");
    await writeFile(
      uiControlDiscoveryPath,
      `${JSON.stringify({ version: 2, app: appName, identifier: appIdentifier, platform: process.platform, baseUrl: `http://127.0.0.1:${port}`, token: uiControlToken }, null, 2)}\n`,
      "utf8",
    );
    // Make the discovery path available to child processes (server → managed OpenCode → plugin).
    process.env.JUGGLEWORK_UI_CONTROL_DISCOVERY = uiControlDiscoveryPath;
  }

  async function stop() {
    if (uiControlDiscoveryPath) {
      await rm(uiControlDiscoveryPath, { force: true }).catch(() => undefined);
      uiControlDiscoveryPath = null;
    }
    if (!uiControlServer) return;
    await new Promise((resolve) => uiControlServer.close(() => resolve(undefined)));
    uiControlServer = null;
  }

  return { start, stop };
}
