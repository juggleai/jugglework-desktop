import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { replaceComposerCapabilityTokens } from "../src/react-app/domains/session/surface/composer/capability-tags";
import { encodeComposerMentionValue } from "../src/react-app/domains/session/surface/composer/mention-encoding";

const folder = new URL("../src/react-app/domains/session/surface/composer/", import.meta.url);
const source = readFileSync(new URL("composer.tsx", folder), "utf8");

test("图文工作台菜单与标签复用插件图标，无需选择模式", () => {
  expect(source).not.toContain("DesignLauncher");
  const plugins = source.slice(source.indexOf("const plusMenuPluginEntries"), source.indexOf("const plusMenuMcpEntries"));
  expect(plugins).toContain('kind: "design-chat"');
  expect(source).toContain("design.launch()");
  expect(source).not.toContain("design.setMode(");
  expect(source.match(/desktopPluginLogo\('juggledesign'/g)).toHaveLength(2);
  expect(source).toContain('aria-label="退出图文工作台"');
  expect(source).toContain("design.exit()");
});

test("菜单键盘激活与点击共用互斥检查，编辑器快捷键和按钮共用提交入口", () => {
  const editor = readFileSync(new URL("editor.tsx", folder), "utf8");
  expect(editor).toContain("onSubmitRef.current({ queue })");
  expect(source).toContain("onSubmit={handleSubmit}");
  expect(source).toContain("onClick={handleSubmit}");
  expect(source).toContain("if (entry) activatePlusEntry(entry)");
  expect(source).toContain("if (modeBlocked(entry)) return");
  expect(source).toMatch(/const disabled = .*modeBlocked\(entry\)/);
});

// Run the actual submit callback without mounting Lexical or loading the desktop shell.
const body = source.slice(source.indexOf("const canSend ="), source.indexOf("\n  }, [", source.indexOf("const handleSubmit =")));
const submit = new Function("props", "design", "draftRef", "toast", "replaceComposerCapabilityTokens", "encodeComposerMentionValue", `
  const description = props.draft.trim(), designConflict = props.conflict, workshopChat = null;
  const pendingHyperFrames = {}, pendingMotionSelection = {}, pendingOffice = {};
  const tagged=false, hyperFramesSelected=false, activeOffice=null, activeMotionSelection=null, resolveComposerSubmitAction=()=>"send";
  const useCallback = fn => fn;
  ${body}
  });
  return handleSubmit({ queue: true });
`);

async function attempt(options: { draft?: string; latest?: string; accepted?: boolean; pending?: boolean;
  busy?: boolean; conflict?: boolean; attachments?: string[]; follow?:boolean } = {}) {
  const events: string[] = [];
  const props = { draft: "  春日海报  ", attachments: [], mentions: {old:'removed'}, ...options,
    onDraftChange: (value: string) => events.push(`draft:${value}`),
    onQueue: () => events.push("queue"), onSend: () => events.push("chat") };
  const design = { active: !options.follow, hasContext:options.follow, pending: options.pending, send(text: string) {
    events.push(`design:${text}`);
    return options.accepted ?? true;
  } };
  await submit(props, design, { current: options.latest ?? props.draft }, {
    info: () => events.push("info"), warning: () => events.push("warning"),
  }, replaceComposerCapabilityTokens, encodeComposerMentionValue);
  return events;
}

test('上下文与措辞无关，是否调用工具留给模型决定',async()=>{
  for(const draft of ['把灵感和效率改成紫色','就按你说的第二种来','这样会太暗吗？','不要改','今天的天气如何']){
    expect(await attempt({draft,follow:true})).toEqual([`design:${draft}`])
  }
  for(const draft of ['/help','!pwd'])expect(await attempt({draft,follow:true})).toEqual(['chat'])
  expect(await attempt({follow:true,attachments:['photo.png']})).toEqual(['chat'])
  expect(await attempt({follow:true,busy:true})).toEqual(['chat'])
})

test("仅由原生发送流程清理对应草稿，插件不重复清空", async () => {
  expect(await attempt()).toEqual(["design:春日海报"]);
  expect(await attempt({ accepted: false })).toEqual(["design:春日海报"]);
  expect(await attempt({ latest: "下一条" })).toEqual(["design:春日海报"]);
});

test("等待、冲突或忙碌时不转普通发送或排队；附件和引用提示并保留", async () => {
  expect(await attempt({ pending: true })).toEqual([]);
  expect(await attempt({ busy: true })).toEqual(["info"]);
  expect(await attempt({ conflict: true })).toEqual(["info"]);
  expect(await attempt({ attachments: ["photo.png"] })).toEqual(["warning"]);
  for (const draft of ["[attachment a]", "海报[cloud-doc abc]", "[pasted text 10 lines]", "[skill test]"]) {
    expect(await attempt({ draft })).toEqual(["warning"]);
  }
});
