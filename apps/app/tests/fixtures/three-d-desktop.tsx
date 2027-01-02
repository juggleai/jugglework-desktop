import "../../src/app/index.css";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createJuggleWorkServerClient } from "@/app/lib/jugglework-server";
import { SessionDesktopConfigProvider } from "@/react-app/domains/cloud/desktop-config-provider";
import { FilesPanel } from "@/react-app/domains/session/files/files-panel";
import { setLocale } from "@/i18n";
import { useState } from "react";
import { ToolsLauncher } from "@/react-app/domains/session/panel/tools-launcher";
import { SessionWorkshopPanel, WorkshopProjectMenu, useWorkshopPanelHost } from "@/react-app/domains/workshops/launcher";
import { SidePanel } from "@/react-app/domains/session/panel/side-panel";
import { useActivePanelTab } from "@/react-app/domains/session/panel/panel-tab-store";
import { SessionWorkshops, useWorkshopActions, useWorkshopChat, useSessionWorkshops, workshopForTab } from "@/react-app/domains/workshops/session-projects";
import { readDesktopPluginBridge, useDesktopPluginAvailability, useDesktopPluginCatalog } from "@/react-app/shell/desktop-plugin-catalog";

function SampleTools() {
  const [open, setOpen] = useState(false);
  const { items, sample } = useSessionWorkshops("dev", "dev");
  const item = items[0];
  return <div className="flex min-w-0 flex-1 flex-col">
    {open && item ? <SessionWorkshopPanel item={item} sample={sample} client={null} sessionId="dev" workspaceId={null} workspaceRoot="" baseUrl="" token="" />
      : <ToolsLauncher onExtensions={() => {}} workshops={item && sample ? [{ id: item.id, label: item.label, open: () => setOpen(true) }] : []} />}
  </div>;
}

function ProjectTrigger() {
  const actions = useWorkshopActions();
  const chat = useWorkshopChat();
  function simulate(text: string, value: object) {
    const request = chat?.prepare?.(text);
    if (!request) return;
    const { messageID, instruction } = request;
    const sessionID = "test-panel";
    const input = { turn: instruction.split("\n")[1].slice(5), command: JSON.stringify(value) };
    void request.accepted(async () => ({ session: { id: sessionID }, status: { type: "idle" }, messages: [
      { info: { role: "user", sessionID, id: messageID }, parts: [{ type: "text", synthetic: true, sessionID, messageID, text: instruction }] },
      { info: { role: "assistant", sessionID, id: "answer", parentID: messageID, time: { completed: 1 }, finish: "stop" },
        parts: [{ type: "tool", tool: "jugglework_workshop_plan", sessionID, messageID: "answer", id: "part", callID: "call",
          state: { status: "completed", input, output: JSON.stringify(input) } }] },
    ] } as unknown as import("@/app/lib/jugglework-server").JuggleWorkSessionSnapshot));
  }
  return <div className="absolute left-0 top-0 z-10">{actions.map(action => <span key={action.id}>
    <button type="button" data-action={action.id} onClick={action.launch}>{action.project ? "对话新建" : action.label}</button></span>)}
    {!chat?.editing && chat?.pickProject && <button type="button" onClick={chat.pickProject}>打开已有项目</button>}
    {chat?.instruction && !chat.editing && <button type="button" data-chat-ready="" onClick={() => chat.accepted("对话星舟")}>模拟发送成功</button>}
    {chat?.editing && <div data-chat-edit={chat.label}>
      <button onClick={() => simulate("新建对话星舟", { op: "create", description: "对话星舟" })}>另建星舟</button>
      <button onClick={() => simulate("旋转", { op: "edit", ry: 67, part: [{ id: 0, sx: 1.2 }, { id: 1, sx: 1.2 }] })}>模拟旋转</button>
      <button onClick={() => simulate("撤销", { op: "undo" })}>模拟撤销</button>
      <button onClick={() => simulate("重做", { op: "redo" })}>模拟重做</button>
      <span data-feedback="">{chat.feedback}</span>
    </div>}</div>;
}

function SessionPanelTest() {
  const plugins = useDesktopPluginAvailability();
  const { refresh } = useDesktopPluginCatalog(readDesktopPluginBridge());
  const { host, mount } = useWorkshopPanelHost();
  const [expanded, expand] = useState(false);
  const session = "test-panel", workspace = "test-workspace";
  const workshops = useSessionWorkshops(workspace, session);
  const active = useActivePanelTab(session, workspace);
  const open = workshopForTab(workshops.panels, active);
  const panel = <SidePanel sessionId={session} workspaceId={workspace} workspaceRoot="" client={null}
    workshopMenu={open && <WorkshopProjectMenu item={open} workspace={workspace} session={session} />}
    fullscreen={expanded} onToggleFullscreen={() => expand(!expanded)} onClose={() => {}} onNewTab={() => {}}
    renderLauncher={id => <ToolsLauncher onExtensions={() => {}} workshops={workshops.tools(id)} />}
    renderTool={() => <div ref={mount} className="min-h-0 flex-1 overflow-hidden" />} />;
  return <>
    {!plugins.pending && !workshops.loading && <span hidden data-catalog-ready="" />}
    <button hidden data-refresh-catalog="" onClick={() => void refresh!()} />
    <SessionWorkshops workspace={workspace} session={session} enabled><ProjectTrigger /></SessionWorkshops>
    {expanded ? <section className="w-full">{panel}</section> : <aside className="ms-auto w-1/2">{panel}</aside>}
    {open && host && createPortal(<SessionWorkshopPanel key={open.id} item={open} sample={workshops.sample} client={null} sessionId={session} workspaceId={workspace} workspaceRoot="" baseUrl="" token="" />, host)}
  </>;
}

import { workshopImageTurn } from "../../src/react-app/domains/workshops/image-turn";

function ImageMessage() {
  const action = useWorkshopActions().find(item => item.id === "juggle3d");
  const chat = useWorkshopChat();
  const [pending, setPending] = useState<{ accepted(): boolean }>();
  const [delivered, setDelivered] = useState<boolean>();
  function prepare() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#176ac6";
    context.fillRect(0, 0, 160, 160);
    canvas.toBlob(async image => {
      if (!image) return;
      const file = new File([image], "capture.png", { type: image.type });
      const turn = await workshopImageTurn({ mode: "prompt", text: "蓝色星舟[attachment capture]",
        parts: [{ type: "text", text: "蓝色星舟" }], attachments: [{ id: "capture", name: file.name, kind: "image", mimeType: file.type, file, size: file.size }] }, "蓝色星舟");
      if (!turn.message.attachments.length) setPending(chat?.prepareImage?.("蓝色星舟", turn.image));
    }, "image/png");
  }
  return <div className="flex flex-col">
    {action && <button onClick={action.launch}>选择对话工坊</button>}
    {chat?.prepareImage && <button onClick={prepare}>准备会话参考图</button>}
    {pending && <button data-image-pending="" onClick={() => {
      // Stand in only for the text transport's acknowledgement, not the plugin handoff.
      setDelivered(pending.accepted());
      setPending(undefined);
    }}>模拟文字消息已接收</button>}
    <output data-image-delivered={delivered} />
  </div>;
}

function ChatImageTest() {
  const workspace = "ws", session = "demo";
  const workshops = useSessionWorkshops(workspace, session);
  const open = workshopForTab(workshops.panels, useActivePanelTab(session, workspace));
  return <SessionWorkshops workspace={workspace} session={session} enabled>
    {!workshops.loading && <span hidden data-catalog-ready="" />}
    <ImageMessage />
    {open && <SessionWorkshopPanel item={open} sample={workshops.sample} client={client} sessionId={session}
      workspaceId={workspace} workspaceRoot="Local Studio" baseUrl="" token="" />}
  </SessionWorkshops>;
}

setLocale("zh");
const client = import.meta.env.DEV ? null : createJuggleWorkServerClient({ baseUrl: (window as Window & { fixtureUrl?: string }).fixtureUrl! });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <SessionDesktopConfigProvider config={{}}>
      {import.meta.env.DEV ? (location.search === "?panel" ? <SessionPanelTest /> : <SampleTools />)
        : location.search === "?chat-image" ? <ChatImageTest /> : <ProjectReady />}
    </SessionDesktopConfigProvider>
  </QueryClientProvider>,
);

function ProjectReady() {
  const workshops = useSessionWorkshops("ws", "demo");
  // The legacy files dialog follows session history on restart, without a bound chat project.
  const panels = workshops.items;
  return <>{!workshops.loading && <span hidden data-catalog-ready="" />}<FilesPanel workspaceId="ws" workspaceRoot="Local Studio" sessionId="demo" client={client}
    workshops={{ ...workshops, panels }} busy={false} opencodeBaseUrl="" opencodeToken="" /></>;
}
