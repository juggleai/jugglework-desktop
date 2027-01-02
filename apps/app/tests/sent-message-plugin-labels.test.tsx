/** @jsxImportSource react */
import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import { getLocaleSnapshot, setLocale, t } from "../src/i18n";
import { motionChatInstruction } from "../src/app/lib/motion-chat-plan";
import { officePluginInstruction } from "../src/react-app/domains/session/surface/composer/office-plugin";
import { officePluginDisplayPart } from "../src/react-app/domains/session/sync/office-plugin-display";
import { fallbackCapabilityPrompt, hyperFramesToken } from "../src/react-app/domains/session/surface/composer/capability-tags";
import { draftToParts } from "../src/react-app/domains/session/sync/draft-parts";
import { snapshotToUIMessages } from "../src/react-app/domains/session/sync/usechat-adapter";
import { __applySessionSyncEventForTest, __createWorkspaceSessionSyncForTest, trackWorkspaceSessionSync, transcriptKey } from "../src/react-app/domains/session/sync/session-sync";
import { getReactQueryClient } from "../src/react-app/infra/query-client";

mock.module("../src/react-app/domains/session/surface/history-message-editor", () => ({ HistoryMessageEditor: () => null }));
mock.module("../src/components/chat/user-message-text", () => ({ UserMessageText: ({ text }: { text: string }) => <span>{text}</span> }));
const { MessageList } = await import("../src/components/chat/message-list");

function renderSentMessages(turns?: { type: "text"; text: string }[][]) {
  const noop = () => {};
  return renderToStaticMarkup(
    <MessageListProvider workspaceId="ws" sessionId="ses" showThinking={false} developerMode={false} displaySuggestions={false}
      providerConnectedCount={1} dispatchAction={noop} setPrompt={noop} onRevertToUserMessage={noop} onForkAtMessage={noop}
      onEditUserMessage={noop} onMcpReconnect={async () => "connected" as const} onMcpReopenAuthorization={async () => {}} onMcpRetry={noop}>
      <MessageList status="ready" messages={turns ? turns.map((parts, i) => ({ id: `turn-${i}`, role: "user" as const, parts })) : [
        { id: "first", role: "user", parts: [
          { type: "text", text: "Use this wording. Use [extension JuggleWork Browser] for this request. Load [skill Research] and follow its instructions." },
          { type: "text", text: "[extension JuggleWork Browser]" },
          { type: "text", text: "[skill web-clone]" },
          officePluginDisplayPart({ id: "office", synthetic: true, text: officePluginInstruction("docx") })!,
        ] },
        { id: "second", role: "user", parts: [
          { type: "text", text: "Create this storyboard." },
          officePluginDisplayPart({ id: "motion", synthetic: true, text: motionChatInstruction([]) })!,
        ] },
      ]} />
    </MessageListProvider>,
  );
}

const designText = '[jugglework:design:v1]\n{"id":"private-design-id","revision":0,"index":0,"mode":"create"}\n内部提示词';

function designHistory(role: "user" | "assistant", text: string, synthetic = true) {
  const sessionID = "ses_design", messageID = "msg_design";
  return snapshotToUIMessages({ session: { id: sessionID }, messages: [{
    info: { id: messageID, sessionID, role, time: { created: 1 } },
    parts: [
      { id: "body", sessionID, messageID, type: "text", text: "设计一张海报" },
      { id: "marker", sessionID, messageID, type: "text", text, synthetic },
    ],
  }], status: { type: "idle" }, todos: [] } as never)[0]!.parts;
}

test("design chip precedes the user text once and keeps synthetic content out of history", () => {
  for (const text of [designText, designText.replaceAll("\n", "\r\n")]) {
    const parts = designHistory("user", text);
    expect(parts).toContainEqual(officePluginDisplayPart({ id: "marker", synthetic: true, text })!);
    expect(JSON.stringify(parts)).not.toMatch(/jugglework:design|private-design-id|内部提示词/);
    const html = renderSentMessages(JSON.parse(JSON.stringify([parts])));
    expect(html.match(/data-desktop-plugin-logo="juggledesign"/g)).toHaveLength(1);
    const label = html.indexOf(`>${t("navigation.juggledesign")}</span>`);
    expect(label).toBeGreaterThan(-1);
    expect(label).toBeLessThan(html.indexOf("设计一张海报"));
  }
});

test('改稿只显示用户原文，不展示插件标签和内部参数',()=>{
  const parts=designHistory('user',designText.replace('create','revise').replace('"revision":0','"revision":1'))
  expect(parts).toMatchObject([{text:'设计一张海报'}])
})

test("assistant, ignored, malformed and manually typed design markers never activate the chip", () => {
  expect(designHistory("assistant", designText)).toMatchObject([{ text: "设计一张海报" }]);
  expect(officePluginDisplayPart({ id: "marker", synthetic: true, ignored: true, text: designText })).toBeNull();
  for (const text of ["prefix\n" + designText, "[jugglework:design:v1]\n{", designText.replace('"index":0,', '')]) {
    expect(designHistory("user", text)).toMatchObject([{ text: "设计一张海报" }]);
  }
  expect(designHistory("user", designText, false)).toMatchObject([{ text: "设计一张海报" }, { text: designText }]);
});

const musicTurn = "770db5c0-f5bf-4e19-b112-4db7101933cd";
const musicCreate = "[jugglework:workshop:create:v1]\nplugin=workshop-music\n内部提示词";
const musicEdit = `[jugglework:workshop:v1]\nturn=${musicTurn}\nplugin=workshop-music\n内部提示词`;

function musicMessage(text: string, synthetic = true, ignored = false, role: "user" | "assistant" = "user") {
  const sessionID = "ses_music", messageID = "msg_music";
  const part = { sessionID, messageID, type: "text" as const };
  return {
    info: { id: messageID, sessionID, role, time: { created: 1 } },
    parts: [{ ...part, id: "body", text: "给副歌加鼓点" }, { ...part, id: "marker", text, synthetic, ignored }],
  };
}

function musicHistory(message: ReturnType<typeof musicMessage>) {
  return snapshotToUIMessages({ session: { id: message.info.sessionID }, messages: [message],
    status: { type: "idle" }, todos: [] } as never)[0]!.parts;
}

test("music creation and edits reload with one localized chip before the body and no private instruction", () => {
  const original = getLocaleSnapshot();
  try {
    for (const text of [musicCreate, musicEdit]) {
      const parts = musicHistory(musicMessage(text));
      expect(JSON.stringify(parts)).not.toMatch(/jugglework:workshop|workshop-music|turn=|内部提示词/);
      for (const locale of ["zh", "en"] as const) {
        setLocale(locale);
        const html = renderSentMessages(JSON.parse(JSON.stringify([[...parts, parts[1]]])));
        const label = `>${t("navigation.jugglemusic")}</span>`;
        expect(html.split(label)).toHaveLength(2);
        expect(html.indexOf(label)).toBeGreaterThan(html.indexOf('data-testid="sent-message-plugin-labels"'));
        expect(html.indexOf(label)).toBeLessThan(html.indexOf("给副歌加鼓点"));
      }
    }
  } finally { setLocale(original); }
});

test("music requires the exact trusted user prefix; pasted markers remain literal", () => {
  for (const text of [musicCreate, musicEdit]) {
    expect(musicHistory(musicMessage(text, true, true))).toHaveLength(1);
    expect(musicHistory(musicMessage(text, true, false, "assistant"))).toHaveLength(1);
    for (const invalid of ["\n" + text, text.replaceAll("\n", "\r\n"), text.replace("plugin=", "extra\nplugin="),
      text.replace("workshop-music", "workshop-sound"), text.replace("music\n", "music-extra\n"), text.split("\n内部")[0]!]) {
      expect(musicHistory(musicMessage(invalid))).toHaveLength(1);
    }
  }
  expect(musicHistory(musicMessage(musicEdit.replace(musicTurn, "not-a-uuid")))).toHaveLength(1);
  for (const text of [musicCreate, musicEdit, "[extension JuggleMusic]", "Use [extension workshop-music] for this request.", "[extension 音乐工坊]"]) {
    const html = renderSentMessages(JSON.parse(JSON.stringify([musicHistory(musicMessage(text, false))])));
    expect(html).not.toContain('data-testid="sent-message-plugin-labels"');
    expect(html).toContain(text);
  }
});

test("live music marker updates match the reloaded user parts without a snapshot refresh", () => {
  const input = { workspaceId: "ws_music", baseUrl: "http://127.0.0.1:1234", juggleworkToken: "test" };
  const { info } = musicMessage(musicCreate);
  const cleanup = __createWorkspaceSessionSyncForTest(input);
  const release = trackWorkspaceSessionSync(input, info.sessionID);
  const key = transcriptKey(input.workspaceId, info.sessionID);
  const client = getReactQueryClient();
  try {
    for (const text of [musicCreate, musicEdit]) {
      client.removeQueries({ queryKey: key });
      __applySessionSyncEventForTest(input, { type: "message.updated", properties: { info } });
      const message = musicMessage(text);
      for (const part of message.parts) {
        __applySessionSyncEventForTest(input, { type: "message.part.updated", properties: { part } });
      }
      expect(client.getQueryData(key)).toMatchObject([{ role: "user", parts: musicHistory(message) }]);
    }
  } finally {
    release();
    cleanup();
    client.removeQueries({ queryKey: key });
  }
});

test("only the initial HyperFrames message keeps its shared label after serialization", async () => {
  const prompt = fallbackCapabilityPrompt("extension", "HyperFrames");
  const first = await draftToParts({ mode: "prompt", attachments: [], text: `Sunrise ${hyperFramesToken}`, parts: [
    { type: "text", text: "Sunrise " }, { type: "capability", kind: "extension", name: "HyperFrames", prompt },
  ] }, "/project", "ses", null);
  const next = await draftToParts({ mode: "prompt", attachments: [], text: "Slow down", parts: [
    { type: "text", text: "Slow down" },
  ] }, "/project", "ses", null);
  expect(first[1]).toMatchObject({ type: "text", text: prompt, metadata: { composerTextSource: "capability" } });
  const original = getLocaleSnapshot();
  try {
    for (const [locale, name] of [["zh", "视频动效工坊"], ["en", "Video Motion Workshop"]] as const) {
      setLocale(locale);
      const html = renderSentMessages(JSON.parse(JSON.stringify([first, next])));
      expect(html.match(/data-testid="sent-message-plugin-labels"/g)).toHaveLength(1);
      expect(html.match(/<img[^>]*hyperframes\.png/g)).toHaveLength(1);
      expect(html.split(`>${name}</span>`)).toHaveLength(2);
      expect(html.indexOf(`>${name}</span>`)).toBeLessThan(html.indexOf("Sunrise"));
      expect(html).toContain("Slow down");
      expect(html).not.toContain(hyperFramesToken);
    }
  } finally { setLocale(original); }
});

test("Office and workshop tags keep their icons and localized labels in message history", () => {
  const original = getLocaleSnapshot();
  try {
    setLocale("zh");
    for (const [kind, color] of [["docx", "blue"], ["xlsx", "green"], ["pptx", "amber"]] as const) {
      const html = renderSentMessages([[{ type: "text", text: "制作报告" },
        officePluginDisplayPart({ id: kind, synthetic: true, text: officePluginInstruction(kind) })!]]);
      expect(html).toContain(`text-${color}-600`);
      expect(html).toContain(`>${t(`composer.office_${kind}`)}</span>`);
      expect(html).not.toContain("jw-office:");
    }
    const game = renderSentMessages([[{ type: "text", text: "[extension JuggleGame] 做个小游戏" }]]);
    expect(game).toContain('data-desktop-plugin-logo="jugglegame"');
    expect(game).toContain(">游戏工坊</span>");
    const html = renderSentMessages();
    for (const id of ["jugglemotion", "web-clone", "jugglework-browser"]) {
      expect(html.split(`data-desktop-plugin-logo="${id}"`)).toHaveLength(2);
    }
  } finally { setLocale(original); }
});

test("sent plugin labels share one bubble and precede its body", () => {
  const html = renderSentMessages();
  expect(html.match(/data-message-role="user"/g)).toHaveLength(2);
  expect(html.match(/data-testid="sent-message-plugin-labels"/g)).toHaveLength(2);
  expect(html.match(/<span class="inline" data-testid="sent-message-plugin-labels"/g)).toHaveLength(2);
  // The label row must be a child of the gray bubble, not a sibling above it.
  expect(html.match(/<div\b[^>]*data-testid="sent-message-bubble"[^>]*><span\b[^>]*data-testid="sent-message-plugin-labels"/g)).toHaveLength(2);
  const first = html.slice(html.indexOf('data-message-id="first"'), html.indexOf('data-message-id="second"'));
  expect(first.match(/>JuggleWork Browser<\/span>/g)).toHaveLength(1);
  for (const label of ["JuggleWork Browser", "Research", t("composer.office_docx")]) {
    expect(first.indexOf(`>${label}</span>`)).toBeGreaterThan(first.indexOf('data-testid="sent-message-plugin-labels"'));
    expect(first.indexOf(`>${label}</span>`)).toBeLessThan(first.indexOf("Use this wording."));
  }
  const second = html.slice(html.indexOf('data-message-id="second"'));
  expect(second.indexOf(`>${t("navigation.jugglemotion")}</span>`)).toBeGreaterThan(-1);
  expect(second.indexOf(`>${t("navigation.jugglemotion")}</span>`)).toBeLessThan(second.indexOf("Create this storyboard."));
  expect(html).not.toContain("for this request");
  expect(html).not.toContain("This user selected JuggleMotion");
});

test("website clone displays the localized label from the same stored skill token", () => {
  const original = getLocaleSnapshot();
  try {
    for (const [locale, label] of [["zh", "网站复刻"], ["en", "Website Clone"]] as const) {
      setLocale(locale);
      const html = renderSentMessages();
      expect(html).toContain(`>${label}</span>`);
      expect(html).not.toContain(">web-clone</span>");
    }
  } finally { setLocale(original); }
});
