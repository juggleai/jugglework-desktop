// 运行真实 Electron 渲染器与本机路由。原生选取框固定返回临时目录，模型使用本地测试回答。
const { spawn } = require("node:child_process");
const { join, resolve } = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { _electron } = require("playwright-core");
const root = resolve(__dirname, "../../..");
const dir = fs.mkdtempSync(join(require("node:os").tmpdir(), "jw-ui-"));
const appRoot = join(root, "apps/app");
const native = join(dir, "native.ts");
async function check() {
  fs.writeFileSync(
    native,
    `
const native=async(action,data={})=>(await fetch("/native",{method:"POST",body:JSON.stringify({...data,action})})).json()
export const pickDirectory=d=>native("dir",d),pickFile=d=>native("file",d),pickWorkflow=()=>native("pick"),saveFileContent=d=>native("share",d),openDesktopPath=async path=>{window.openedWorkflowDirectory=path},openDesktopUrl=()=>{};
export const openWorkflowResult=async result=>{
  const reply=await native("workflowResult",{result});
  if (!reply.path) throw Error(reply.message);
  window.openedWorkflowFile=reply.path;
};
`,
  );
  await require("esbuild").build({
    tsconfig: join(appRoot, "tsconfig.json"),
    plugins: [
      {
        name: "workflow-test-rail",
        setup(build) {
          // 测试容器预留主导航宽度，二级侧栏开关使用真实业务组件。
          build.onResolve({ filter: /^\.\/app-navigation-rail$/ }, () => ({ path: "rail", namespace: "test" }));
          build.onLoad({ filter: /^rail$/, namespace: "test" }, () => ({
            contents: "export const APP_NAVIGATION_RAIL_WIDTH = 48",
          }));
        },
      },
    ],
    stdin: {
      resolveDir: appRoot,
      loader: "tsx",
      contents: `
import {createRoot} from "react-dom/client";
import {setLocale} from "./src/i18n";
setLocale("zh");
import {MemoryRouter} from "react-router-dom";
import {AppInsetSurface} from "./src/react-app/shell/app-inset-surface";
import {SessionWorkflowCard} from "./src/react-app/domains/workflows/session-card";
import {WorkflowPage} from "./src/react-app/domains/workflows/page";
const call=async(path,method="GET",body,signal)=>{
const response=await fetch(path,{method,body:JSON.stringify(body),signal});
const data=await response.json();if(!response.ok)throw Error(data.message);return data};
const proposal=new URLSearchParams(location.search).get("proposal");
createRoot(document.getElementById("root")).render(proposal?<MemoryRouter><section style={{width:"min(660px, 100%)",padding:"24px",margin:"auto"}}><SessionWorkflowCard api={{scope:"test",call}} id={proposal} workspaceId="local" sessionId="session1" newer={false}/></section></MemoryRouter>:<MemoryRouter initialEntries={["/workflows"]}><div className="relative flex h-full bg-dls-sidebar" style={{"--jugglework-left-sidebar-width":"240px"}}><div style={{width:48}}/><AppInsetSurface><WorkflowPage client={{call,scope:"test",file:async(run,key)=>{const res=await fetch("/workflow-runs/"+run+"/files/"+key);if(!res.ok)throw Error((await res.json()).message);return res.arrayBuffer()}}}/></AppInsetSurface></div></MemoryRouter>);
`,
    },
    alias: { "@/app/lib/desktop": native, "@/lib/utils": join(appRoot, "src/lib/utils.ts") },
    bundle: true,
    jsx: "automatic",
    outfile: join(dir, "ui.js"),
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const main = join(dir, "main.cjs");
  fs.writeFileSync(
    main,
    `const {app,BrowserWindow}=require("electron");app.setPath("userData",__dirname+"/profile");app.dock?.hide();app.whenReady().then(()=>{global.win=new BrowserWindow({width:1240,height:840,show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});global.win.loadURL("about:blank")})`,
  );
  const host = spawn("bun", ["apps/server/tests/workflow-host.ts", dir], {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let electron, p;
  try {
    const url = await new Promise((done, fail) => {
      host.once("error", fail);
      host.once("exit", () => fail(Error("本机服务退出")));
      host.stdout.once("data", (chunk) => done(String(chunk).trim()));
    });
    electron = await _electron.launch({ executablePath: require("electron"), args: [main] });
    p = await electron.firstWindow();
    p.setDefaultTimeout(4500);
    p.on("pageerror", (e) => console.error(e.message));
    let externalVideos = 0;
    await p.route("https://video.example.test/**", async (route) => {
      externalVideos++;
      await route.fulfill({ path: join(dir, "回放.webm"), contentType: "video/webm" });
    });
    await p.goto(url);
    fs.writeFileSync(join(dir, "行动 清单.csv"), "负责人,任务\n林舟,提交原型");
    fs.writeFileSync(join(dir, "摘要.md"), "## 周会摘要\n\n本周目标");
    // 用 Chromium 生成可解码的短片，覆盖真实二进制响应、内嵌播放和控件。
    const videoBytes = await p.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(12);
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm" });
      const blob = new Promise((resolve) => (recorder.ondataavailable = (e) => resolve(e.data)));
      recorder.start();
      for (let i = 0; i < 14; i++) {
        ctx.fillStyle = "#183c50";
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = "white";
        ctx.font = "bold 36px sans-serif";
        ctx.fillText("周会回放", 56, 173);
        ctx.fillRect(56, 212, 70 + i * 16, 4);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      recorder.stop();
      stream.getTracks().forEach((t) => t.stop());
      return Array.from(new Uint8Array(await (await blob).arrayBuffer()));
    });
    fs.writeFileSync(join(dir, "回放.webm"), Buffer.from(videoBytes));
    if (process.env.WORKFLOW_SCREENSHOTS)
      fs.writeFileSync(join(process.env.WORKFLOW_SCREENSHOTS, "sample.webm"), Buffer.from(videoBytes));
    // 使用应用构建产物中的主题变量、Tailwind 基础样式和真实页面外框。
    const assets = join(appRoot, "dist/assets");
    const theme = fs
      .readdirSync(assets)
      .find((file) => file.endsWith(".css") && fs.readFileSync(join(assets, file), "utf8").includes("--dls-surface:"));
    assert(theme, "请先构建 apps/app");
    await p.addStyleTag({ path: join(assets, theme) });
    const api = async (path, method = "GET", body) => {
      const r = await p.request.fetch(url + path, { method, data: body });
      assert(r.ok(), await r.text());
      return r.json();
    };
    const checkSessionCard = async () => {
      const endpoint = "workspace/local/sessions/session1/workflow-proposals";
      const { templates, attachments } = await api(endpoint, "POST", { messageId: "reply" });
      assert.equal(templates.length, 6);
      const { proposalId } = await api(endpoint, "POST", {
        messageId: "reply",
        plan: {
          name: "项目工作周报",
          description: "按项目整理进展、风险和下周计划，保存为 Markdown 周报。",
          template: "weekly",
          ask: false,
          materials: [{ step: 1, ref: attachments[0].id }],
          schedule: { kind: "calendar", frequency: "weekly", weekdays: [5], localTime: "18:00" },
        },
      });
      await p.goto(url + "?proposal=" + proposalId);
      await p.addStyleTag({ path: join(assets, theme) });
      const card = p.locator(".sessionFlow");
      await card.getByText("项目工作周报", { exact: true }).waitFor();
      await card.getByText(/每周五 18:00/).waitFor();
      await card.getByText(/1 个材料/).waitFor();
      if (process.env.WORKFLOW_SCREENSHOTS)
        await card.screenshot({ path: join(process.env.WORKFLOW_SCREENSHOTS, "workflow-card.png"), scale: "css" });
      await card.getByText("查看详情").click();
      const panel = p.getByRole("complementary", { name: "工作流详情" });
      await panel.getByText("Alternate Chat").waitFor();
      await panel.getByText(/整理工作记录/).click();
      await panel.getByText("记录.md").first().waitFor();
      await panel.getByLabel("工作流名称").fill("项目进展周报");
      if (process.env.WORKFLOW_SCREENSHOTS)
        await panel.screenshot({ path: join(process.env.WORKFLOW_SCREENSHOTS, "workflow-proposal.png"), scale: "css" });
      await panel.getByRole("button", { name: "保存为工作流" }).click();
      await card.getByText("已保存 · 草稿").waitFor();
      const item = (await api("workflows/session-proposals/" + proposalId + "?project=local&session=session1")).item;
      const flow = await api("workflows/" + item.saved);
      assert.equal(flow.definition.name, "项目进展周报");
      assert.equal(flow.binding.defaultModel.modelID, "alternate");
      assert(!flow.active && !flow.pending && !flow.nextAt);
      await p.reload();
      // 模拟服务重连后项目模型列表暂缺，恢复时不能丢失本次输入或改用其他模型。
      let delayedCatalog = 0;
      await p.route(
        "**/workflows/resources?project=local*",
        async (route) => {
          const response = await route.fetch();
          delayedCatalog++;
          await route.fulfill({ response, json: { ...(await response.json()), models: [] } });
        },
        { times: 2 },
      );
      await card.getByRole("button", { name: "试运行" }).click();
      const trialDialog = p.getByRole("dialog", { name: "试运行" });
      await trialDialog.locator("select").first().selectOption("readOnly");
      await trialDialog.locator("textarea").fill("本周核对 17 笔退款");
      await p.waitForFunction(
        () =>
          performance.getEntriesByType("resource").filter((r) => r.name.includes("/workflows/resources?project=local"))
            .length >= 2,
      );
      assert.equal(delayedCatalog, 2);
      await trialDialog.getByRole("button", { name: "刷新模型" }).click();
      const startTrial = trialDialog.getByRole("button", { name: "开始试运行" });
      await trialDialog.getByRole("button", { name: "刷新模型" }).waitFor({ state: "hidden" });
      assert.equal(await trialDialog.locator("textarea").inputValue(), "本周核对 17 笔退款");
      await startTrial.click();
      await card.getByRole("button", { name: "启用工作流" }).waitFor({ timeout: 8000 });
      await card.getByRole("button", { name: "启用工作流" }).click();
      const enable = p.getByRole("button", { name: "启用并开启自动运行" });
      await enable.waitFor();
      assert(await enable.isDisabled());
      await p.getByRole("checkbox", { name: /我信任此版本/ }).check();
      await enable.click();
      await card.getByRole("button", { name: "立即运行" }).click();
      const runDialog = p.getByRole("dialog", { name: "运行工作流" });
      await runDialog.getByText(/结果将自动保存到本次运行目录/).waitFor();
      assert.equal(await runDialog.getByRole("button", { name: /选择文件夹|更换文件夹/ }).count(), 0);
      assert.equal(await runDialog.getByLabel("文件名", { exact: true }).count(), 0);
      await runDialog.getByRole("button", { name: "开始运行", exact: true }).click();
      await card.getByRole("button", { name: "再次运行" }).waitFor({ timeout: 10000 });
      await card.getByRole("button", { name: "查看结果" }).waitFor();
      const result = await api("workflows/session-proposals/" + proposalId + "?project=local&session=session1");
      const formal = await api("workflow-runs/" + result.latest.id);
      assert.equal(formal.state, "succeeded");
      assert.equal(formal.receipt.target, join(formal.folder, "outputs", flow.binding.filename));
      assert(fs.existsSync(formal.receipt.target));
      // 节点有默认模板附件时，仍需按设置填写这一次的正文。
      const required = await api(endpoint, "POST", {
        messageId: "reply",
        plan: {
          name: "每周输入",
          description: "填写本周记录",
          template: "weekly",
          ask: true,
          disableTools: true,
          materials: [{ step: 2, ref: attachments[0].id }],
        },
      });
      await p.goto(url + "?proposal=" + required.proposalId);
      await p.addStyleTag({ path: join(assets, theme) });
      await card.getByText("查看详情").click();
      const mode = panel.getByLabel("输入方式");
      await mode.selectOption("default");
      const defaultInput = panel.getByLabel("默认输入");
      await defaultInput.fill("本周记录");
      await mode.selectOption("ask");
      await mode.selectOption("default");
      assert.equal(await defaultInput.inputValue(), "本周记录");
      await mode.selectOption("ask");
      await panel.getByRole("button", { name: "保存为工作流" }).click();
      await card.getByText("已保存 · 草稿").waitFor();
      const saved = await api("workflows/session-proposals/" + required.proposalId + "?project=local&session=session1");
      assert.equal(saved.item.binding.text, undefined);
      await api("workflows/" + saved.item.saved + "/activate", "POST", { baseRevision: saved.item.revision });
      await p.goto(url + "?proposal=" + required.proposalId);
      await p.addStyleTag({ path: join(assets, theme) });
      await card.getByRole("button", { name: "立即运行" }).click();
      const input = runDialog.getByRole("textbox", { name: "内容（必填）" });
      const start = runDialog.getByRole("button", { name: "开始运行" });
      await input.waitFor();
      assert(await input.evaluate((el) => el.required && document.activeElement === el));
      assert(await start.isDisabled());
      assert.equal(await runDialog.getByText("请填写本次输入。").count(), 0);
      assert.equal(await runDialog.getByRole("button", { name: "选择文件夹" }).count(), 0);
      await input.fill("   ");
      assert(await start.isDisabled());
      await input.fill("整理了本周的 17 笔退款");
      assert(await start.isEnabled());
      await runDialog.getByRole("button", { name: "取消" }).click();
      await p.goto(url);
      await p.addStyleTag({ path: join(assets, theme) });
      const scheduledRow = p.locator(".list.entry").filter({ hasText: flow.definition.name });
      const requiredRow = p.locator(".list.entry").filter({ hasText: "每周输入" });
      const setPlan = p.getByRole("dialog");
      await requiredRow.locator(".planTime").click();
      await setPlan.getByRole("button", { name: "前往编排" }).waitFor();
      await p.keyboard.press("Escape");
      const action = async (name) => {
        await scheduledRow.getByRole("button", { name: /的更多操作/ }).click();
        await p.getByRole("menuitem", { name, exact: true }).click();
      };
      const remove = async () => {
        await action("移除计划");
        await setPlan.getByRole("button", { name: "移除计划" }).click();
        await scheduledRow.getByText("仅手动运行", { exact: true }).waitFor();
      };
      await action("暂停自动运行");
      await scheduledRow.locator(".planTime").filter({ hasText: "已暂停" }).waitFor();
      await action("编辑工作流");
      await p.getByRole("button", { name: "重新确认并启用" }).waitFor();
      await p.locator("nav").getByText("全部工作流", { exact: true }).click();
      await remove();
      const kept = await api("workflows/" + formal.workflowId);
      assert(!kept.active.binding.schedule && !kept.binding.schedule && !kept.nextAt);
      assert.equal((await api("workflow-runs/" + formal.id)).state, "succeeded");
      await action("设置触发方式");
      const full = setPlan.getByRole("checkbox");
      if (await full.count()) {
        assert(await setPlan.getByRole("button", { name: "开启定时运行" }).isDisabled());
        await full.first().check();
      }
      await setPlan.getByRole("button", { name: "开启定时运行" }).click();
      await scheduledRow
        .locator(".planTime")
        .getByText(/每天 09:00/)
        .waitFor();
      await action("运行记录");
      await p.locator(".histRow").first().waitFor();
      await p.locator("nav").getByText("全部工作流", { exact: true }).click();
      await remove();
      await action("分享工作流");
      await setPlan.getByRole("button", { name: "导出工作流文件" }).waitFor();
      await setPlan.getByRole("button", { name: "取消" }).click();
      await action("复制工作流");
      await p.locator("#taskText").waitFor();
      const copies = (await api("workflows")).items.filter((x) => x.name.startsWith(flow.definition.name + "（副本"));
      assert.equal(copies.length, 1);
      const copy = await api("workflows/" + copies[0].id);
      assert(!copy.active && !copy.pending && !copy.counter);
      assert.deepEqual(copy.binding, {});
      await p.locator("nav").getByText("全部工作流", { exact: true }).click();
      const settings = p.getByRole("button", { name: "工作流更多操作" });
      await settings.click();
      await p.getByRole("menuitem", { name: "打开工作流目录" }).click();
      await p.waitForFunction((path) => window.openedWorkflowDirectory === path, join(dir, "managed"));
      await settings.click();
      await p.getByRole("menuitem", { name: "存储与同步" }).click();
      const storage = p.getByRole("dialog");
      await storage.locator(".usageRows").waitFor();
      await storage.getByRole("button", { name: "立即同步" }).click();
      await storage.getByText("未连接同步服务").waitFor();
      await storage.getByText("暂时无法同步，请检查网络连接。").waitFor();
      if (process.env.WORKFLOW_SCREENSHOTS)
        await p.screenshot({ path: join(process.env.WORKFLOW_SCREENSHOTS, "workflow-storage.png"), scale: "css" });
      const usage = await api("workflows/storage");
      assert(usage.bytes > 0 && usage.count >= 2);
      await storage.getByRole("button", { name: "清理运行记录" }).click();
      await storage.getByRole("button", { name: "预览清理范围" }).click();
      await storage.getByText("此范围没有可清理记录").waitFor();
      await storage.getByLabel("清理范围").selectOption("all");
      assert.equal(await storage.getByRole("button", { name: /确认清理/ }).count(), 0);
      await storage.getByRole("button", { name: "预览清理范围" }).click();
      await storage.getByRole("button", { name: /确认清理 .* 条/ }).waitFor();
      assert.equal((await api("workflows/storage")).count, usage.count);
      const newer = await api("workflows/" + kept.id + "/runs", "POST", {
        requestId: "after-storage-preview",
        mode: "trial",
        inputMode: "sample",
        draftRevision: (await api("workflows/" + kept.id)).revision,
      });
      await p.waitForFunction(
        async (id) => (await (await fetch("/workflow-runs/" + id)).json()).state === "succeeded",
        newer.id,
      );
      await storage.getByRole("button", { name: /确认清理 .* 条/ }).click();
      await storage.getByText(/已清理 .* 条/).waitFor({ timeout: 10000 });
      const after = await api("workflows/storage");
      assert(after.count < usage.count);
      assert.equal(after.attachments, usage.attachments);
      assert.equal((await api("workflow-runs/" + newer.id)).state, "succeeded");
      assert(fs.existsSync(formal.receipt.target));
      assert.equal((await p.request.get(url + "workflow-runs/" + formal.id)).status(), 400);
      console.log("PASS workflow session card, plans and storage");
    };
    if (process.env.WORKFLOW_CARDS_ONLY) {
      await checkSessionCard();
      return;
    }
    const unavailable = await api("workflows/resources?project=removed");
    assert.equal(unavailable.projects[0].id, "local");
    assert.deepEqual(unavailable.models, []);
    const setTheme = async (mode) => {
      await p.evaluate((value) => {
        document.documentElement.dataset.theme = value;
        document.documentElement.style.colorScheme = value;
      }, mode);
      await p.waitForFunction((value) => getComputedStyle(document.documentElement).colorScheme === value, mode);
      await p.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a instanceof CSSTransition)
            .map((a) => a.finished.catch(() => {})),
        ),
      );
    };
    const background = (selector) =>
      p
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).backgroundColor);
    await setTheme("light");
    const light = await background(".wf-root");
    assert.equal(light, await background("[data-app-inset-surface]"));
    const click = (name, area = p) => area.getByText(name, { exact: true }).first().click();
    const dialog = p.locator("dialog[open]"),
      task = p.locator("#taskText");
    const capture = async (name) => {
      if (process.env.WORKFLOW_SCREENSHOTS)
        await p.screenshot({ path: join(process.env.WORKFLOW_SCREENSHOTS, name + ".png"), scale: "css" });
    };
    const runHistory = () => p.locator(".jr-history").click();
    const confirm = (name) => click(name, dialog);
    const gallery = p.getByRole("group", { name: "常用模板" }).first();
    const common = ["生成工作周报", "提取会议待办", "提炼文档摘要", "拆解产品需求", "分析用户反馈", "起草邮件回复"];
    await gallery.waitFor();
    const sidebarToggle = p.locator("[data-app-secondary-sidebar-toggle]");
    const sidebarFrame = p.locator("[data-app-secondary-sidebar-frame]");
    const topButton = await sidebarToggle.boundingBox();
    const frame = await sidebarFrame.boundingBox();
    assert(
      topButton.y + topButton.height <= frame.y && Math.abs(topButton.x + topButton.width - frame.x - frame.width) <= 2,
    );
    await sidebarToggle.click();
    assert(await sidebarFrame.isHidden());
    assert.equal(await sidebarToggle.getAttribute("aria-expanded"), "false");
    await sidebarToggle.click();
    await sidebarFrame.waitFor();
    assert.deepEqual(await gallery.locator("b").allTextContents(), common);
    await gallery.getByRole("button", { name: "使用提取会议待办模板" }).click();
    await task.waitFor();
    assert.deepEqual(
      await task.evaluate((el) => [getComputedStyle(el).height, getComputedStyle(el).padding]),
      ["99px", "0px"],
      "任务要求应保留四行输入空间，避免重复计算材料容器内边距",
    );
    const checkNodePanel = async () => {
      const nodes = p.locator("button.node");
      const selected = await nodes.evaluateAll((items) =>
        items.findIndex((item) => item.classList.contains("selected")),
      );
      const geometry = () =>
        p.evaluate(() => {
          const box = (selector) => document.querySelector(selector).getBoundingClientRect();
          const input = box(".nodeSettings .field input");
          return [box(".canvas").right, box(".nodeSettings").width, input.x, input.y, input.width];
        });
      const reference = await geometry();
      for (const node of await nodes.all()) {
        await node.click();
        assert.equal(await node.getAttribute("aria-pressed"), "true");
        assert.deepEqual(await geometry(), reference, "切换节点应保持画布边界和设置表单位置不变");
      }
      await nodes.nth(selected).click();
    };
    await checkNodePanel();
    assert.equal(await p.locator("details.advanced").getAttribute("open"), null);
    await setTheme("dark");
    const dark = await background(".wf-root");
    assert.notEqual(light, dark);
    assert.equal(dark, await background("[data-app-inset-surface]"));
    assert.equal(dark, await background("#taskText"));
    assert.equal(dark, await background(".node"));
    assert(
      await p.evaluate(() => {
        const dock = document.querySelector(".controls").getBoundingClientRect();
        return Array.from(document.querySelectorAll(".node")).every((node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.left >= dock.right ||
            rect.bottom <= dock.top ||
            dock.top >= document.querySelector(".canvas").getBoundingClientRect().bottom
          );
        });
      }),
      "展开左右侧栏后缩放工具不能覆盖节点",
    );
    await p.getByRole("button", { name: "第 1 处查看传递内容" }).click();
    await p.getByRole("dialog", { name: "查看传递内容" }).waitFor();
    await p.keyboard.press("Escape");
    await click("高级设置");
    await p.locator(".modelBtn").click();
    const picker = dialog.locator(".workflowModel");
    const nodeModel = picker.getByRole("button", { name: "执行模型" });
    await nodeModel.click();
    const menu = picker.locator("[data-slot=popover-content]");
    await menu.getByText("Demo Chat", { exact: true }).waitFor();
    assert.equal(await menu.getByRole("option").count(), 2, "同一模型的推理档位不能重复列为模型");
    assert.doesNotMatch(await menu.innerText(), /mock|仅生成图片/);
    await p.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert(await nodeModel.isVisible(), "收起模型菜单不能关闭节点设置");
    await nodeModel.click();
    await menu.locator("input[placeholder]").fill("Alternate");
    await menu.getByText("Demo Chat", { exact: true }).waitFor({ state: "hidden" });
    await menu.getByText("Alternate Chat", { exact: true }).click();
    const effort = picker.locator('button[role="combobox"]');
    assert(await effort.isHidden(), "没有推理档位时隐藏选择器");
    await nodeModel.click();
    await menu.getByText("Demo Chat", { exact: true }).click();
    await effort.click();
    await picker.getByRole("option", { name: "High" }).click();
    await confirm("保存模型");
    await p.locator(".modelBtn").filter({ hasText: "High" }).waitFor();
    await p.locator(".modelBtn").click();
    await nodeModel.click();
    await menu.getByRole("button", { name: /跟随工作流/ }).click();
    await confirm("保存模型");
    await p.locator(".modelBtn").filter({ hasText: "跟随工作流" }).waitFor();
    const radio = p.locator("input[name=dialogMode]");
    assert.equal(await p.locator("details.advanced").getByText("运行设置").count(), 0);
    await radio.last().click();
    assert(await radio.last().isChecked());
    assert.equal(await radio.last().evaluate((el) => getComputedStyle(el.parentElement).outlineStyle), "none");
    await radio.first().click();
    await radio.first().press("ArrowDown");
    assert(await radio.last().isChecked());
    await radio.last().press("ArrowUp");
    assert(await radio.first().isChecked());
    await task.fill("");
    await click("分享文件");
    await p.getByRole("alert").waitFor();
    assert.equal(await dialog.count(), 0);
    await task.fill("整理本周任务");
    await click("AI 改写");
    await dialog.locator("textarea").first().fill("精简");
    await confirm("预览发送内容");
    await dialog
      .getByText(/整理本周任务/)
      .first()
      .waitFor();
    await confirm("生成改写");
    await dialog.locator("textarea").last().fill("只列出截止时间");
    await confirm("应用改写");
    await p.waitForFunction(() => document.querySelector("#taskText")?.value === "只列出截止时间");
    await click("撤销");
    assert.equal(await task.inputValue(), "整理本周任务");
    await click("AI 改写");
    await dialog.waitFor();
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await p.locator(".rewriteBtn").evaluate((b) => b === document.activeElement));
    const pasteInto = async (area, image = false) =>
      area.evaluate((el, picture) => {
        const data = new DataTransfer();
        const canvas = document.createElement("canvas");
        canvas.width = 80;
        canvas.height = 68;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#e7ecf5";
        ctx.fillRect(0, 0, 80, 68);
        ["#ffc777", "#92c4ff", "#a4dab2"].forEach((color, i) => {
          ctx.fillStyle = color;
          ctx.fillRect(4 + i * 25, 8, 21, 23);
          if (i < 2) ctx.fillRect(4 + i * 25, 36, 21, 23);
        });
        const body = picture
          ? Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), (c) => c.charCodeAt(0))
          : "仅供本次验收";
        data.items.add(
          new File([body], picture ? "白板.png" : "补充记录.md", { type: picture ? "image/png" : "text/markdown" }),
        );
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      }, image);
    await pasteInto(task, true);
    await p.locator(".matOpen img").waitFor();
    await p.getByRole("button", { name: "查看 白板.png" }).click();
    await dialog.locator(".matImage").evaluate((img) => img.decode());
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await pasteInto(task, true);
    await p.getByText("已添加 白板.png", { exact: true }).waitFor();
    assert.equal(await p.locator(".matTag").count(), 1);
    await click("添加材料");
    await click("文件", p.locator(".matMenu"));
    await p.getByRole("button", { name: "查看 分工表.csv" }).waitFor();
    await click("添加材料");
    await click("文件夹", p.locator(".matMenu"));
    await p.getByRole("button", { name: "查看 往期周报" }).click();
    await dialog.getByText("往期周报/上周.md", { exact: false }).waitFor();
    await dialog.getByLabel("材料类型").selectOption("markdown");
    await confirm("应用范围");
    await p.getByText("1 项", { exact: true }).waitFor();
    await click("测试这一步");
    assert.equal(await dialog.locator(".matTag").count(), 0);
    await dialog.getByLabel("同时发送这些步骤的真实默认材料").check();
    await dialog.getByRole("button", { name: "查看 白板.png" }).click();
    await p.keyboard.press("Escape");
    await p.getByRole("dialog", { name: "测试这一步" }).waitFor();
    assert.equal(await dialog.locator(".matTag").count(), 3);
    await dialog.locator(".matBox").evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["临时演示"], "测试材料.txt", { type: "text/plain" }));
      el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
    });
    await dialog.getByRole("button", { name: "查看 测试材料.txt" }).waitFor();
    await confirm("取消");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await p.locator(".nodeSettings .matTag").count(), 3);
    assert.equal(await task.inputValue(), "整理本周任务");
    await click("仅手动");
    await confirm("打开运行设置");
    await confirm("选择文件");
    await confirm("保存草稿并返回触发方式");
    await dialog.getByLabel("触发方式", { exact: true }).selectOption("once");
    const zone = dialog.getByLabel("时区", { exact: true });
    assert(await zone.isHidden());
    await confirm("更改时区");
    const localZone = await p.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(await zone.inputValue(), localZone);
    const otherZone = localZone === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
    await zone.selectOption(otherZone);
    await confirm("收起时区");
    await dialog.getByText("指定时区 · " + otherZone).waitFor();
    await dialog.getByLabel("触发方式", { exact: true }).selectOption("calendar");
    await confirm("更改时区");
    assert.equal(await zone.inputValue(), otherZone);
    await zone.selectOption(localZone);
    await confirm("收起时区");
    await dialog
      .getByText("本机时间 · " + localZone, { exact: true })
      .first()
      .waitFor();
    await confirm("取消");
    await click("启用工作流");
    await dialog.getByText(/本次运行目录 \/ outputs/).waitFor();
    await confirm("更改运行设置");
    await confirm("选择文件夹");
    await dialog.getByRole("button", { name: "更换文件夹", exact: true }).waitFor();
    await dialog.locator("select").first().selectOption("local");
    await dialog.getByText("选择文件", { exact: true }).waitFor();
    await dialog.locator("select").first().selectOption("");
    await dialog.getByText("更换文件", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "更换文件夹", exact: true }).waitFor();
    const fileName = dialog.getByLabel("文件名", { exact: true });
    const original = await fileName.inputValue();
    await fileName.click();
    await fileName.selectText();
    await fileName.pressSequentially("bad.txt");
    assert(await dialog.getByRole("button", { name: "保存草稿并返回确认" }).isDisabled());
    await fileName.fill(original);
    await confirm("保存草稿并返回确认");
    await p.getByRole("dialog", { name: "确认启用" }).waitFor();
    await confirm("取消");
    await click("分享文件");
    await confirm("导出工作流文件");
    await dialog.waitFor({ state: "hidden" });
    const file = fs.readFileSync(join(dir, "shared.workflow.json"), "utf8");
    assert.doesNotMatch(
      file,
      /mock|project|modelID|input.md|白板|分工表|往期周报|materials|session|isolated|diagnostic|binding|proposal/,
    );
    assert.match(file, /整理本周任务/);
    await click("仅手动");
    await dialog.locator("select").first().selectOption("interval");
    await confirm("保存到草稿");
    await click("启用工作流");
    await confirm("启用并开启自动运行");
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await api("workflows")).items[0].trigger, "interval");
    await click("编排");
    await p.locator(".activeVersion").filter({ hasText: "已启用 v1" }).waitFor();
    await task.waitFor();
    const previousPrompt = await task.inputValue();
    await task.fill(previousPrompt + "保留原文。");
    await click("撤销");
    await p.getByRole("button", { name: "运行", exact: true }).waitFor();
    assert.equal(await task.inputValue(), previousPrompt);
    await click("固定间隔");
    await dialog.locator("select").first().selectOption("manual");
    await confirm("保存到草稿");
    await click("全部工作流", sidebarFrame);
    await p.locator(".entry .left").getByText("有未启用的修改", { exact: true }).waitFor();
    await capture("workflow-modified");
    assert.equal(await sidebarFrame.getByText("本机", { exact: true }).count(), 0);
    assert.equal(await sidebarFrame.getByText("定时任务", { exact: true }).count(), 0);
    await p.locator(".planTime").click();
    await confirm("取消");
    const planRow = p.locator(".list.entry").filter({ hasText: "提取会议待办" });
    const triggerFilter = p.getByRole("button", { name: "筛选触发方式" });
    const chooseTrigger = async (name) => {
      await triggerFilter.click();
      await p.getByRole("menuitemradio", { name, exact: true }).click();
      await p.getByRole("menu", { name: "筛选触发方式" }).waitFor({ state: "hidden" });
    };
    await chooseTrigger("定时运行");
    await planRow.waitFor();
    await capture("workflow-trigger-list");
    await triggerFilter.click();
    await p.getByRole("menuitemradio", { name: "已暂停", exact: true }).waitFor();
    await p.locator('[role="menu"][data-open]:not([data-starting-style])').waitFor();
    await capture("workflow-trigger-filter");
    await p.keyboard.press("Escape");
    const action = async (name) => {
      await planRow.getByRole("button", { name: /的更多操作/ }).click();
      await p.getByRole("menuitem", { name, exact: true }).click();
    };
    await action("移除计划");
    await confirm("取消");
    await p.waitForFunction(() => document.activeElement?.id.startsWith("workflow-more-"));
    await action("暂停自动运行");
    await p.getByText("没有匹配的工作流", { exact: true }).waitFor();
    await chooseTrigger("已暂停");
    await planRow.locator(".planTime").click();
    await dialog.getByLabel("间隔", { exact: true }).fill("6");
    await confirm("保存计划");
    await planRow.getByText(/每 6 小时/).waitFor();
    await action("恢复自动运行");
    await p.getByText("没有匹配的工作流", { exact: true }).waitFor();
    await chooseTrigger("全部工作流");
    await planRow.getByText(/下次 /).waitFor();
    const modifiedPlan = (await api("workflows")).items[0];
    assert(modifiedPlan.nextAt && modifiedPlan.hasDraftChanges);
    assert.equal(modifiedPlan.version, 1);
    await action("立即运行");
    await confirm("取消");
    await click("编排");
    await click("启用新版");
    await confirm("启用并关闭自动运行");
    await click("运行工作流");
    await dialog.getByText(/结果将保存到/).waitFor();
    await dialog.locator(".runOptions > summary").filter({ hasText: "步骤材料" }).click();
    await dialog.getByRole("button", { name: "本次不用 分工表.csv" }).click();
    await confirm("恢复默认材料");
    await dialog.getByRole("button", { name: "本次不用 分工表.csv" }).click();
    await pasteInto(dialog.locator(".matBox"));
    await dialog.getByRole("button", { name: "查看 补充记录.md" }).waitFor();
    const gate = join(dir, "hold-model");
    fs.writeFileSync(gate, "");
    await confirm("开始运行");
    const timeline = p.locator(".jr-steps"),
      mainPanel = p.locator(".jr-main");
    const liveStep = timeline.locator('[data-status="running"]');
    await liveStep.waitFor();
    assert.match(await p.locator(".jr-history").innerText(), /· v2$/);
    await mainPanel.getByRole("heading", { name: /正在/ }).waitFor();
    assert(await timeline.locator('[data-status="finished"]').count());
    assert(await timeline.locator('[data-status="later"]').count());
    await capture("run-progress-dark");
    await setTheme("light");
    await capture("run-progress");
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(690, 760));
    await p.waitForFunction(() => innerWidth <= 690);
    await capture("run-narrow");
    assert(await p.locator(".jr-shell").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 840));
    await p.waitForFunction(() => innerWidth >= 1200);
    const elapsed = await liveStep.innerText();
    await click("任务要求", mainPanel);
    await mainPanel.getByText("整理本周任务", { exact: true }).waitFor();
    await p.waitForFunction(
      (before) => document.querySelector('.jr-node[data-status="running"]').innerText !== before,
      elapsed,
    );
    await click("停止运行");
    await click("继续运行");
    await mainPanel.getByText("补充记录.md", { exact: true }).click();
    await mainPanel.getByText(/仅供本次验收/).waitFor();
    await mainPanel.locator(".jr-back").click();
    await timeline.locator(".jr-node").first().click();
    const inspected = await mainPanel.locator("h1").innerText();
    fs.unlinkSync(gate);
    await p.locator('.jr-shell[data-state="succeeded"]').waitFor();
    assert.equal(await mainPanel.locator("h1").innerText(), inspected);
    await click("返回运行结果");
    await p.getByText("验收结果", { exact: true }).last().waitFor();
    await p.locator(".jr-main video[controls]").waitFor();
    await capture("run-finished");
    assert.equal(
      await timeline.locator('[data-status="finished"]').count(),
      await timeline.locator(".jr-node").count(),
    );
    await click("再次运行");
    await confirm("取消");
    const openResult = async (button, suffix) => {
      await p.evaluate(() => {
        window.openedWorkflowFile = null;
      });
      await button.click();
      await p.waitForFunction((name) => window.openedWorkflowFile?.endsWith(name), suffix);
      assert.equal(await dialog.count(), 0, "成果文件不应打开工作流弹窗");
      const target = await p.evaluate(() => window.openedWorkflowFile);
      assert(fs.existsSync(target));
      return target;
    };
    await openResult(mainPanel.getByRole("button", { name: "打开文件" }), ".md");
    await openResult(mainPanel.getByRole("button", { name: "打开 摘要.md" }), "摘要.md");
    const parts = JSON.parse(fs.readFileSync(join(dir, "last-parts.json"), "utf8"));
    assert.equal(parts[1].type, "file");
    assert.equal(parts[1].filename, "白板.png");
    assert.match(parts[1].url, /^data:image\/png;base64,/);
    assert.match(parts[0].text, /上周跟进/);
    assert.match(parts[0].text, /仅供本次验收/);
    assert.doesNotMatch(parts[0].text, /分工表|额外记录|base64|jw-ui-/);
    await runHistory();
    await click("编排");
    await p.getByRole("button", { name: "查看 分工表.csv" }).waitFor();
    const copies = join(dir, "managed", ".materials");
    assert.equal(fs.readdirSync(join(copies, fs.readdirSync(copies)[0])).length, 1);
    assert.equal(await p.locator(".matTag").count(), 3);
    assert.equal(await p.getByRole("button", { name: "查看 分工表.csv" }).count(), 1);
    assert.equal(await p.getByRole("button", { name: "查看 补充记录.md" }).count(), 0);
    await click("全部工作流");
    const search = p.getByRole("searchbox", { name: "搜索工作流" });
    await click("收起模板");
    assert.equal(await gallery.count(), 0);
    await click("展开模板");
    await search.fill("不存在的名字");
    assert.equal(await gallery.count(), 0);
    await click("清除搜索");
    assert.equal(await search.inputValue(), "");
    await chooseTrigger("仅手动运行");
    await planRow.waitFor();
    await search.fill("不存在的名字");
    await p.getByText("没有匹配的工作流", { exact: true }).waitFor();
    assert.equal(await gallery.count(), 0);
    await click("清除筛选");
    assert.equal(await search.inputValue(), "");
    await chooseTrigger("草稿");
    await p.getByText("没有匹配的工作流", { exact: true }).waitFor();
    await click("清除筛选");
    const more = p
      .locator(".entry")
      .filter({ hasText: "已完成" })
      .getByRole("button", { name: /的更多操作/ });
    const rowMenu = p.getByRole("menu", { name: /的更多操作/ });
    await more.waitFor();
    assert.equal(await p.locator(".entry .left small").count(), 0, "已启用且无修改时标题下不应显示版本或待同步提示");
    await more.click();
    await rowMenu.getByRole("menuitem", { name: "编辑工作流" }).waitFor();
    assert.equal(await dialog.count(), 0);
    const anchor = await more.boundingBox();
    const menuBounds = await rowMenu.boundingBox();
    assert(Math.abs(anchor.x + anchor.width - menuBounds.x - menuBounds.width) < 8, "操作菜单应与当前行按钮右对齐");
    await capture("workflow-more");
    await p.keyboard.press("Escape");
    await rowMenu.waitFor({ state: "hidden" });
    await p.waitForFunction(() => document.activeElement?.matches(".entry .icon"));
    await p.keyboard.press("Enter");
    await rowMenu.getByRole("menuitem", { name: "删除工作流" }).click();
    await confirm("取消");
    await p.waitForFunction(() => document.activeElement?.matches(".entry .icon"));
    await more.click();
    await search.click();
    await rowMenu.waitFor({ state: "hidden" });
    await p.locator(".entry").getByText("已完成", { exact: true }).click();
    await p.locator(".jr-heading").click();
    await p.locator(".readColumn .report").getByText("验收结果").waitFor();
    assert.equal(await p.locator(".readColumn").count(), 1);
    const read = p.locator(".readColumn");
    const primary = await openResult(read.locator(".openResult"), ".md");
    assert.notEqual(primary, join(dir, "摘要.md"));
    const player = read.locator("video[controls]");
    await player.waitFor();
    await p.waitForFunction(() => document.querySelector(".readColumn video")?.videoWidth === 640);
    await player.evaluate(async (el) => {
      await el.play();
      el.pause();
    });
    await p.mouse.move(10, 10);
    if (process.env.WORKFLOW_SCREENSHOTS) {
      await p.waitForTimeout(500);
      await p.screenshot({ path: join(process.env.WORKFLOW_SCREENSHOTS, "result-files.png"), scale: "css" });
    }
    assert.equal(externalVideos, 0, "不能预加载外部链接");
    await read.getByRole("button", { name: /播放外部视频/ }).click();
    await p.waitForFunction(() => document.querySelector("#video-0 video")?.videoWidth === 640);
    assert(externalVideos > 0);
    await openResult(read.getByRole("link", { name: "行动清单" }), "行动 清单.csv");
    await openResult(read.getByRole("button", { name: "打开 回放.webm" }), "回放.webm");
    await openResult(read.getByRole("button", { name: "打开 摘要.md" }), "摘要.md");
    await p.evaluate(() => {
      window.openedWorkflowFile = null;
    });
    fs.writeFileSync(join(dir, "摘要.md"), "不同内容");
    await read.getByRole("link", { name: "查看摘要" }).click();
    await p
      .getByRole("alert")
      .filter({ hasText: /文件已变更、移动或删除/ })
      .waitFor();
    fs.appendFileSync(primary, "已修改");
    await read.locator(".openResult").click();
    await p
      .getByRole("alert")
      .filter({ hasText: /成果文件已变更/ })
      .waitFor();
    assert.equal(await p.evaluate(() => window.openedWorkflowFile), null);
    await click("运行记录");
    await click("清理历史记录");
    await confirm("预览清理范围");
    await confirm("确认清理 1 条");
    await p.getByText(/已清理 1 条/).waitFor();
    assert(fs.existsSync(join(dir, "input.md")));
    assert(fs.existsSync(join(dir, "回放.webm")));
    assert(fs.existsSync(join(dir, "行动 清单.csv")));
    await click("编排");
    await click("试运行");
    const fail = join(dir, "fail-model");
    fs.writeFileSync(fail, "");
    await confirm("开始试运行");
    await p.locator('.jr-shell[data-state="needs_retry"]').waitFor();
    await capture("run-failure");
    fs.unlinkSync(fail);
    await click("从这一步重试");
    await dialog.getByRole("button", { name: "确认重试" }).click();
    await p.getByText("验收结果", { exact: true }).last().waitFor();
    await click("运行信息");
    await mainPanel
      .getByText(/第 2 次/)
      .first()
      .waitFor();
    await runHistory();
    await click("编排");
    const flow = (await api("workflows")).items[0];
    assert.equal(flow.version, 2);
    const path = "workflows/" + flow.id;
    for (let i = 0; i < 20; i++) {
      const run = await api(path + "/runs", "POST", {
        requestId: "trial-" + i,
        mode: "trial",
        inputMode: "sample",
        draftRevision: flow.revision,
      });
      await p.waitForFunction(
        async (id) => (await (await fetch("/workflow-runs/" + id)).json()).state === "succeeded",
        run.id,
      );
    }
    await click("运行记录");
    await p.getByLabel("运行类型").selectOption("trial");
    await p.getByLabel("选择 #22", { exact: true }).check();
    await click("下一页");
    await p.getByText("清理筛选结果", { exact: true }).waitFor();
    await p.getByLabel("选择 #2", { exact: true }).check();
    await p.getByLabel("运行类型").selectOption("formal");
    await p.getByText("清理筛选结果", { exact: true }).waitFor();
    await p.getByLabel("运行类型").selectOption("trial");
    await click("清理筛选结果");
    await confirm("预览清理范围");
    await dialog.getByText(/#22、.*#2$/).waitFor();
    await confirm("确认清理 21 条");
    await p.getByText(/已清理 21 条/).waitFor();
    await click("清除筛选");
    await setTheme("dark");
    await click("全部工作流");
    await click("导入工作流");
    await confirm("创建草稿副本");
    await task.waitFor();
    assert.equal(await task.inputValue(), "整理本周任务");
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 640));
    await p.waitForFunction(() => innerWidth <= 760);
    await checkNodePanel();
    assert(
      await p.evaluate(() => {
        const pos = (key) => document.querySelector(key).getBoundingClientRect();
        return (
          pos(".canvas").right <= pos(".nodeSettings").left + 1 &&
          pos(".controls").top >= pos(".canvas").bottom &&
          pos(".node").right <= pos(".canvas").right &&
          pos(".nodeSettings footer").bottom <= innerHeight
        );
      }),
      "节点、缩放和设置操作不应互相遮挡",
    );
    await click("运行设置");
    await dialog.getByText("选择文件夹", { exact: true }).waitFor();
    assert.notEqual(light, await background("dialog"));
    await setTheme("light");
    assert.equal(light, await background("#taskText"));
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await confirm("取消");
    assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1240, 840));
    await p.waitForFunction(() => innerWidth > 1160);
    await click("全部工作流");
    await p.getByRole("button", { name: "新建工作流" }).first().click();
    await dialog.locator("textarea").fill("帮我列出待办");
    await confirm("AI 生成草稿");
    await confirm("创建草稿");
    await p.waitForFunction(() => document.querySelector("#taskText")?.value === "列出待办");
    // 模拟同一个已启用工作流同步失败，恢复后不再显示提示。
    const failSync = async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.items.find((item) => item.version).syncError = "请检查连接";
      await route.fulfill({ response, json });
    };
    await p.route("**/workflows?limit=100", failSync);
    await click("全部工作流");
    const failure = p.locator(".entry").getByRole("button", { name: "同步失败", exact: true });
    await failure.click();
    await dialog.getByText("请检查连接", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "立即同步" }).waitFor();
    await dialog.getByRole("button", { name: "关闭" }).click();
    await p.unroute("**/workflows?limit=100", failSync);
    // 发布简报保留为导入契约样例，不占首页入口。
    const release = fs.readFileSync(
      join(root, "openspec/changes/add-desktop-workflows/contracts/release.workflow.json"),
    );
    const example = await api("workflows/import-preview", "POST", { data: release.toString("base64") });
    const importedFlow = await api("workflows/import", "POST", { previewId: example.previewId, name: example.name });
    await click("全部工作流");
    await p.locator(".entry .left").getByText("草稿", { exact: true }).first().waitFor();
    await click("收起模板");
    await failure.waitFor({ state: "hidden", timeout: 10000 });
    await capture("workflow-status");
    await chooseTrigger("草稿");
    await p.locator(".entry .planTime").first().click();
    await dialog.getByLabel("触发方式", { exact: true }).waitFor();
    await confirm("取消");
    await click("全部工作流", sidebarFrame);
    await chooseTrigger("全部工作流");
    await click("展开模板");
    await p
      .locator(".entry")
      .getByText(importedFlow.definition.name, { exact: true })
      .first()
      .click({ timeout: 10000 });
    await click("运行设置");
    const android = dialog.getByLabel("Android 仓库");
    await android.fill("https://github.com/example/android/");
    assert.equal(await android.inputValue(), "example/android");
    await dialog.getByLabel("iOS 仓库").fill("Example/Android");
    assert(await dialog.getByRole("button", { name: "保存到草稿" }).isDisabled());
    await dialog.getByLabel("iOS 仓库").fill("example/ios");
    assert(await dialog.getByRole("button", { name: "保存到草稿" }).isEnabled());
    await confirm("取消");
    await click("AI 调整");
    await confirm("重新编排部分步骤");
    await p.locator("aside input[type=checkbox]").first().press("Space");
    await p.getByRole("button", { name: /补选/ }).click();
    await click("AI 重新编排所选步骤");
    await dialog.locator("textarea").fill("精简输出");
    await confirm("预览发送内容");
    await confirm("生成建议");
    await confirm("应用到草稿");
    await p.waitForFunction(() => document.querySelector("#taskText")?.value === "汇总两端的更新");
    await click("撤销");
    assert.match(await task.inputValue(), /按用户/);
    await click("全部工作流");
    await p.getByRole("button", { name: "新建工作流" }).first().click();
    await dialog.getByRole("button", { name: /从空白开始/ }).click();
    await p.getByRole("button", { name: /添加 AI 处理步骤/ }).click();
    await dialog.getByRole("button", { name: /AI 处理/ }).click();
    await p.getByRole("button", { name: "第 2 处插入步骤" }).click();
    await dialog.getByRole("button", { name: /人工确认/ }).click();
    await click("启用工作流");
    await dialog.getByText(/本次运行目录 \/ outputs/).waitFor();
    await confirm("更改运行设置");
    const projectSelect = dialog.locator("select").first();
    const submitSettings = dialog.getByRole("button", { name: "保存草稿并返回确认" });
    const projectBounds = await projectSelect.boundingBox();
    const footerBounds = await submitSettings.boundingBox();
    let releaseResources;
    const pendingResources = new Promise((resolve) => {
      releaseResources = resolve;
    });
    await p.route(
      "**/workflows/resources?project=local",
      async (route) => {
        await pendingResources;
        await route.continue();
      },
      { times: 1 },
    );
    try {
      await projectSelect.selectOption("local");
      const spinner = dialog.getByRole("status", { name: "正在加载项目资源" });
      await spinner.waitFor();
      await spinner.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
      assert.equal(await spinner.evaluate((el) => getComputedStyle(el).opacity), "1");
      const bounds = await spinner.boundingBox();
      assert(
        bounds.x > projectBounds.x + projectBounds.width / 2 &&
          bounds.x + bounds.width <= projectBounds.x + projectBounds.width,
      );
      assert(bounds.y >= projectBounds.y && bounds.y + bounds.height <= projectBounds.y + projectBounds.height);
      assert.deepEqual(await submitSettings.boundingBox(), footerBounds, "加载项目不能推移底部按钮");
      assert(await submitSettings.isDisabled());
    } finally {
      releaseResources();
    }
    await dialog.getByRole("status", { name: "正在加载项目资源" }).waitFor({ state: "hidden" });
    assert(await submitSettings.isEnabled());
    await confirm("选择文件夹");
    assert(await dialog.getByLabel("AI 工具权限").isHidden());
    await dialog.locator("summary").filter({ hasText: "模型与权限" }).click();
    const flowModel = picker.getByRole("button", { name: "工作流模型" });
    await flowModel.click();
    await menu.getByText("Alternate Chat", { exact: true }).click();
    assert.match(await picker.innerText(), /固定使用/);
    await flowModel.click();
    await menu.getByRole("button", { name: /跟随默认/ }).click();
    assert.match(await picker.innerText(), /跟随默认/);
    assert.equal(await dialog.getByLabel("AI 工具权限").inputValue(), "full");
    await dialog.getByLabel("AI 工具权限").selectOption("ask");
    assert(await dialog.getByLabel("定时授权").isHidden());
    await confirm("保存草稿并返回确认");
    await confirm("启用工作流");
    await click("运行工作流");
    await confirm("开始运行");
    const approval = p.getByRole("region", { name: "工具授权" });
    await approval.waitFor();
    await capture("permission");
    assert.match(await approval.innerText(), /input.md/);
    await click("始终允许此工作流", approval);
    await p.getByRole("button", { name: "确认并保存" }).waitFor();
    await capture("run-review");
    await click("全部工作流", sidebarFrame);
    await chooseTrigger("草稿");
    await search.fill("不存在的提醒测试");
    await p.getByRole("button", { name: "查看待确认内容", exact: true }).waitFor();
    await click("清除筛选");
    await p.getByRole("button", { name: "查看待确认内容", exact: true }).click();
    await p.getByRole("button", { name: "确认并保存" }).waitFor();
    await runHistory();
    await p.locator(".histRow").getByText("等待确认", { exact: true }).waitFor();
    const waiting = (await api("workflows")).items
      .flatMap((item) => item.alerts)
      .find((run) => run.state === "waiting_review");
    assert(waiting);
    await p.locator(".histRow").filter({ hasText: "等待确认" }).getByText("查看详情").click();
    await click("停止运行");
    await click("停止运行", mainPanel);
    await mainPanel.getByRole("heading", { name: "运行已停止" }).waitFor();
    await runHistory();
    await p.locator(".histRow").getByText("已停止", { exact: true }).waitFor({ timeout: 10000 });
    await click("编排");
    await click("运行设置");
    await dialog.locator("summary").filter({ hasText: "管理本机授权" }).click();
    await capture("grants");
    await confirm("撤销授权");
    await dialog.getByText("撤销授权", { exact: true }).waitFor({ state: "hidden" });
    await dialog.getByLabel("AI 工具权限").selectOption("full");
    await confirm("保存到草稿");
    await click("启用新版");
    assert(await dialog.getByRole("button", { name: "启用新版" }).isDisabled());
    await capture("full");
    await dialog.getByRole("checkbox", { name: /我信任此版本/ }).check();
    await confirm("启用新版");
    await p
      .getByRole("button", { name: /^(运行|运行 v2)$/ })
      .first()
      .click();
    await confirm("开始运行");
    await p.getByRole("button", { name: "确认并保存" }).waitFor();
    const granted = (await api("workflows")).items.flatMap((x) => x.alerts).find((x) => x.state === "waiting_review");
    const run = await api("workflow-runs/" + granted.id);
    assert.equal(run.attempts.find((a) => a.decisions?.length).decisions[0].decision, "full");
    await click("编辑正文");
    await mainPanel.getByLabel("确认正文").fill("已确认的正文");
    await p.route("**/workflow-runs/" + granted.id, (route) => route.abort(), { times: 1 });
    const recovering = p.getByText(/运行详情暂时无法刷新/);
    await recovering.waitFor();
    await recovering.waitFor({ state: "hidden" });
    await timeline.locator(".jr-node").first().click();
    await click("返回待处理步骤");
    assert.equal(await mainPanel.getByLabel("确认正文").inputValue(), "已确认的正文");
    fs.mkdirSync(join(run.target, ".."), { recursive: true });
    fs.writeFileSync(run.target, "保留原件", { flag: "wx" });
    await click("确认并保存");
    await mainPanel.getByText(/原文件名已被占用/).waitFor();
    const renamed = await api("workflow-runs/" + granted.id);
    assert.notEqual(renamed.target, run.target);
    await mainPanel.getByTitle(renamed.target).waitFor();
    await mainPanel.locator(".report").getByText("已确认的正文").waitFor();
    await capture("conflict");
    await click("确认并保存");
    await p.locator('.jr-shell[data-state="succeeded"]').waitFor();
    await mainPanel.locator(".report").getByText("已确认的正文").waitFor();
    assert.equal(fs.readFileSync(run.target, "utf8"), "保留原件");
    assert.equal(fs.readFileSync(renamed.target, "utf8"), "已确认的正文");
    await runHistory();
    // 启用 v2 后回看旧记录，确认运行详情仍展示当时的快照。
    await p.locator(".histRow").filter({ hasText: "已停止" }).getByText("查看详情").click();
    await p.locator(".jr-history").filter({ hasText: /· v1$/ }).waitFor();
    await runHistory();
    await click("编排");
    await p.locator(".activeVersion").filter({ hasText: "已启用 v2" }).waitFor();
    await click("运行设置");
    await dialog.locator("summary").filter({ hasText: "管理本机授权" }).click();
    await confirm("撤销完全访问");
    await dialog.getByText("撤销完全访问", { exact: true }).waitFor({ state: "hidden" });
    assert.equal(await dialog.getByLabel("AI 工具权限").inputValue(), "ask");
    await confirm("取消");
    // 隔离库注入已错过的预约，由本机调度器登记跳过。
    const db = new (require("node:sqlite").DatabaseSync)(join(dir, "runtime.sqlite"));
    try {
      // 调度器也会短暂写入这份测试库，等待它提交后再注入测试数据。
      db.exec("PRAGMA busy_timeout = 3000");
      const once = { kind: "once", version: 1, timezone: "UTC", localDate: "2024-05-01", localTime: "23:30" };
      db.prepare(
        "UPDATE workflow SET data=json_set(data,'$.active.binding.schedule',json(?),'$.nextAt',?) WHERE id=?",
      ).run(JSON.stringify(once), Date.parse("2024-05-01T23:30:00Z"), granted.workflowId);
      await click("全部工作流");
      await p.locator(".entry").getByText("已跳过", { exact: true }).first().click({ timeout: 25000 });
      await p.getByText("本次未开始，没有执行目录。").waitFor();
      assert.equal(await p.getByText("打开执行目录", { exact: true }).count(), 0);
      await click("补跑这一次");
      await dialog.getByText(/原计划.*UTC/).waitFor();
      assert.match(await dialog.innerText(), /2024-05-01/);
      assert(await dialog.getByRole("button", { name: "开始补跑" }).isEnabled());
      await confirm("取消");
      await click("全部工作流", sidebarFrame);
      await chooseTrigger("已结束");
      const ended = p.locator(".entry").filter({ hasText: "已结束" });
      await ended
        .first()
        .getByRole("button", { name: /的更多操作/ })
        .click();
      assert.equal(await p.getByRole("menuitem", { name: /恢复自动运行|暂停自动运行/ }).count(), 0);
      await p.keyboard.press("Escape");
      await chooseTrigger("全部工作流");
      // 模拟另一台设备已删除定义后的本机状态，使用真实页面移除副本和清理最后一条历史。
      const mark = db.prepare(
        "UPDATE workflow SET data=json_set(json_remove(data,'$.pending'),'$.remoteDeleted',json('true'),'$.paused',json('true')) WHERE id=?",
      );
      assert.equal(mark.run(granted.workflowId).changes, 1);
    } finally {
      db.close();
    }
    await click("全部工作流", sidebarFrame);
    const removed = p.locator(".entry").filter({ hasText: "云端已删除" });
    await removed.getByRole("button", { name: /的更多操作/ }).click();
    await rowMenu.getByRole("menuitem", { name: "移除本机副本" }).waitFor();
    assert.equal(await rowMenu.getByRole("menuitem", { name: "编辑工作流" }).count(), 0);
    await rowMenu.getByRole("menuitem", { name: "移除本机副本" }).click();
    await confirm("移除本机副本");
    await click("已删除工作流的记录");
    const historyButton = p.locator("details").filter({ hasText: "已删除工作流的记录" }).getByRole("button").first();
    await historyButton.click();
    await click("清理历史记录");
    await confirm("预览清理范围");
    await dialog.getByRole("button", { name: /确认清理.*条/ }).click();
    await p.getByRole("heading", { name: "全部工作流" }).waitFor();
    assert.equal(
      (await api("workflows")).items.some((x) => x.id === granted.workflowId),
      false,
    );
    assert.equal((await p.request.get(url + "workflows/" + granted.workflowId)).status(), 400);
    for (const name of common.concat("起草邮件回复")) {
      const before = await api("workflows?limit=100");
      const again = before.items.some((x) => x.name === name);
      if (again) {
        await p.getByRole("button", { name: "新建工作流" }).first().click();
        assert.deepEqual(await dialog.locator(".templateCard b").allTextContents(), common);
      }
      await (again ? dialog : gallery).getByRole("button", { name: "使用" + name + "模板" }).click();
      await task.waitFor();
      const after = await api("workflows?limit=100");
      assert.equal(after.total, before.total + 1);
      const added = after.items.find((x) => !before.items.some((a) => a.id === x.id));
      const draft = await api("workflows/" + added.id);
      assert.ok(!before.items.some((x) => x.name === draft.definition.name));
      if (again) assert.ok(draft.definition.name.startsWith(name + "（副本"));
      else assert.equal(draft.definition.name, name);
      assert.equal(draft.active, undefined);
      assert.equal(draft.pending, undefined);
      assert.equal(added.count, 0);
      assert.deepEqual(draft.binding, {});
      assert.ok(draft.definition.nodes.filter((n) => n.kind === "agent").every((n) => n.prompt.trim().length));
      if (name === "生成工作周报") {
        await click("运行设置");
        const inputMode = dialog.getByLabel("输入方式", { exact: true });
        assert.equal(await inputMode.inputValue(), "fixed");
        await dialog.locator("textarea").first().waitFor();
        await dialog.getByText("默认内容", { exact: true }).waitFor();
        await capture("workflow-default-input");
        await inputMode.selectOption("ask");
        await confirm("保存到草稿");
        await click("仅手动");
        assert(await dialog.locator('option[value="calendar"]').isDisabled());
        await confirm("打开运行设置");
        assert.equal(await inputMode.inputValue(), "ask");
        const settingsBounds = await dialog.boundingBox();
        await dialog.locator("select").first().selectOption("local");
        await dialog.getByRole("button", { name: "保存草稿并返回触发方式", disabled: false }).waitFor();
        assert.equal(await inputMode.inputValue(), "ask");
        assert.deepEqual(await dialog.boundingBox(), settingsBounds, "首次选择项目不应展开默认输入框");
        await inputMode.selectOption("fixed");
        await dialog.locator("textarea").first().fill("本周工作记录");
        await inputMode.selectOption("ask");
        await inputMode.selectOption("fixed");
        assert.equal(await dialog.locator("textarea").first().inputValue(), "本周工作记录");
        await dialog.locator(".runOptions > summary").filter({ hasText: "模型与权限" }).click();
        await dialog.getByLabel("AI 工具权限").selectOption("off");
        await confirm("保存草稿并返回触发方式");
        await dialog.getByLabel("触发方式", { exact: true }).selectOption("calendar");
        await confirm("取消");
        await click("启用工作流");
        await confirm("启用工作流");
        await click("运行工作流");
        const notes = "本周核对 17 笔退款，完成 6 个导出测试。还有 3 笔退款待银行确认，下周三安排回归。";
        await dialog.locator("textarea").first().fill(notes);
        const weekly = join(dir, "weekly");
        fs.writeFileSync(weekly, "");
        await confirm("开始运行");
        await mainPanel.getByRole("heading", { name: "正在撰写工作周报" }).waitFor();
        await mainPanel.getByText("上一步结果", { exact: true }).waitFor();
        await liveStep.getByText("撰写工作周报", { exact: true }).waitFor();
        await p.locator(".jr-side-head").getByText("2 / 4 已完成").waitFor();
        await p.waitForFunction(
          () => !document.querySelector('.jr-node[data-status="running"] .jr-count').textContent.includes("00:00"),
        );
        await capture("weekly-running");
        await click("本次输入", mainPanel);
        await mainPanel.getByText(notes, { exact: true }).waitFor();
        fs.unlinkSync(weekly);
        await mainPanel.getByRole("heading", { name: "下周计划" }).waitFor();
        await capture("weekly-complete");
        await click("再次运行");
        assert.equal(await dialog.locator("textarea").first().inputValue(), notes);
        await confirm("取消");
      }
      await click("全部工作流");
    }
    const raw = Buffer.from(file).toString("base64");
    const preview = await api("workflows/import-preview", "POST", { data: raw });
    const identity = { userId: "alice", organizationId: "test", baseUrl: "", token: "" };
    await api("workflows/scope", "PUT", { ...identity, userId: "bob" });
    assert.equal((await p.request.get(url + "workflows")).status(), 400);
    await api("workflows/scope", "PUT", identity);
    const stale = await p.request.post(url + "workflows/import", {
      data: { previewId: preview.previewId, name: "过期" },
    });
    assert.equal(stale.status(), 400);
    const { readWorkflowFile, writeAtomicFile } = await import("../electron/workflow-files.mjs");
    const oversized = join(dir, "oversized.json");
    fs.writeFileSync(oversized, Buffer.alloc(1048577));
    await assert.rejects(readWorkflowFile(oversized), /1 MiB/);
    const invalidTarget = join(dir, "existing-dir");
    fs.mkdirSync(invalidTarget);
    await assert.rejects(writeAtomicFile(invalidTarget, Buffer.from("invalid")));
    assert(!fs.readdirSync(dir).some((x) => x.startsWith(".jw-") && x.endsWith(".tmp")));
    await checkSessionCard();
    console.log("PASS Electron");
  } catch (e) {
    if (p) console.error((await p.locator("body").innerText()).slice(-560));
    throw e;
  } finally {
    if (electron) await electron.close();
    host.kill();
  }
}
check()
  .finally(() => fs.rmSync(dir, { recursive: true, force: true }))
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  });
