import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import TestRenderer, { act } from "react-test-renderer";
import { t } from "../src/i18n";
import type { SkillHubSkill } from "../src/app/lib/desktop-types";

const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
mock.module("../src/components/ui/dialog", () => ({
  Dialog: box, DialogContent: box, DialogHeader: box, DialogTitle: box,
}));
const word: SkillHubSkill = {
  id: 152, namespace: "global", slug: "minimax-docx", displayName: "Word 文档生成",
  summary: "Word 文档生成与编辑", headlineVersion: { version: "1.0.0" },
  catalog: { examples: ["生成项目方案", "整理会议纪要"], icon: "https://example.com/word.svg" },
};
const search = mock(async () => ({ items: [word], total: 1 }));
const installedPath = "/project/.opencode/skills/minimax-docx";
const installedPackage = { ok: true, installedPath, stderr: "" };
const install = mock(async () => installedPackage);
mock.module("../src/app/lib/desktop", () => ({ desktopBridge: { skillhubSearch: search, skillhubInstall: install } }));
const { SkillHubModal } = await import("../src/react-app/domains/settings/pages/project-extensions/skill-hub-modal");
const { SkillHubDetail } = await import("../src/react-app/domains/settings/pages/project-extensions/skill-hub-detail");
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const local = { name: word.slug, path: "/project/.opencode/skills/minimax-docx/SKILL.md", scope: "project" as const };
const onTry = mock(() => {});
const refresh = mock(async () => [local]);
const noop = () => {};
let renderer: TestRenderer.ReactTestRenderer;

function view(installed = false, disabled = false) {
  return <SkillHubModal open projectDir="/project" skills={installed ? [local] : []}
    catalog={installed ? new Map([[local.path, word]]) : new Map()} disabledNames={disabled ? [word.slug] : []}
    onTry={onTry} onLocal={noop} onInstalled={refresh} onClose={noop} />;
}
const buttons = () => renderer.root.findAllByType("button");
const find = (label: string) => buttons().find((button) => button.children.includes(label))!;
async function open(installed = false, disabled = false) {
  await act(async () => { renderer = TestRenderer.create(view(installed, disabled)); });
  await act(async () => { await Bun.sleep(5); });
  const card = buttons().find((btn) => btn.findAllByType("span").some((span) => span.children.includes(word.displayName)))!;
  await act(async () => card.props.onClick());
  expect(install).not.toHaveBeenCalled();
}
beforeEach(() => { install.mockClear(); search.mockClear(); onTry.mockClear(); refresh.mockClear(); });
afterEach(async () => { if (renderer) await act(async () => renderer.unmount()); });

test("试用未安装示例先安装到来源工作区，刷新成功后才带入选中的原文", async () => {
  await open();
  const order: string[] = [];
  refresh.mockImplementationOnce(async () => { order.push("ready"); return [local]; });
  onTry.mockImplementationOnce(() => { order.push("draft"); });
  await act(async () => find("整理会议纪要").props.onClick());
  expect(install).toHaveBeenCalledWith(expect.objectContaining({ projectDir: "/project", slug: word.slug, scope: "project" }));
  expect(order).toEqual(["ready", "draft"]);
  expect(onTry).toHaveBeenCalledWith(word, "整理会议纪要");
});

test("仅安装停留在详情，随后试用默认示例且不重复安装", async () => {
  await open();
  await act(async () => find(t("skills.install")).props.onClick());
  expect(onTry).not.toHaveBeenCalled();
  await act(async () => renderer.update(view(true)));
  await act(async () => find(t("project_extensions.try_skill")).props.onClick());
  expect(onTry).toHaveBeenCalledWith(word, "生成项目方案");
  expect(install).toHaveBeenCalledTimes(1);
});

test("安装失败及工作区刷新失败都保留弹窗并阻止试用", async () => {
  await open();
  install.mockResolvedValueOnce({ installedPath: "", ok: false, stderr: "download failed" });
  await act(async () => find("生成项目方案").props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain("download failed");
  refresh.mockRejectedValueOnce(new Error("not ready"));
  await act(async () => find("生成项目方案").props.onClick());
  expect(JSON.stringify(renderer.toJSON())).toContain("not ready");
  expect(onTry).not.toHaveBeenCalled();
});

test("同名技能无法冒充安装结果，清单重试成功后回填且不会重复下载安装", async () => {
  await open();
  refresh.mockResolvedValueOnce([{ ...local, path: "/other/minimax-docx/SKILL.md" }]);
  await act(async () => find("整理会议纪要").props.onClick());
  expect(onTry).not.toHaveBeenCalled();
  expect(JSON.stringify(renderer.toJSON())).toContain(t("project_extensions.not_ready"));
  refresh.mockResolvedValueOnce([{ ...local, path: installedPath }]);
  await act(async () => find("整理会议纪要").props.onClick());
  expect(onTry).toHaveBeenCalledWith(word, "整理会议纪要");
  expect(install).toHaveBeenCalledTimes(1);
});

test("切换会话卸载旧面板后，延迟安装不能回填草稿", async () => {
  await open();
  const task = Promise.withResolvers<typeof installedPackage>();
  install.mockImplementationOnce(() => task.promise);
  await act(async () => find("生成项目方案").props.onClick());
  await act(async () => renderer.unmount());
  await act(async () => task.resolve(installedPackage));
  expect(onTry).not.toHaveBeenCalled();
});

test("离线仍列出已安装技能，清空搜索可恢复，禁用时不能试用", async () => {
  search.mockRejectedValueOnce(new Error("offline"));
  await act(async () => { renderer = TestRenderer.create(view(true, true)); });
  await act(async () => { await Bun.sleep(5); });
  await act(async () => find(t("project_extensions.tab_installed")).props.onClick());
  const filter = async (value: string) => act(async () => renderer.root.findByType("input").props.onChange({ currentTarget: { value } }));
  await filter("missing");
  expect(JSON.stringify(renderer.toJSON())).not.toContain(word.displayName);
  await filter("");
  expect(search).toHaveBeenCalledTimes(1);
  await act(async () => buttons().find((btn) => btn.findAllByType("img").length)!.props.onClick());
  expect(renderer.root.findByType(SkillHubDetail).props.installed).toBe(true);
  expect(find("生成项目方案").props.disabled).toBe(true);
});
