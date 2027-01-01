import { prepareEditor } from "./chat-editor";
import { projects, snapshot, selectProject, renameProject, updateProjectPrompt, promptLimit } from "./project-library";

type Prompt = { text: string; update(value: string): void };
const inputs = new Map<string, Prompt>();
export function registerPrompt(key: string, input: Prompt) {
  inputs.set(key, input);
  return () => { if (inputs.get(key) === input) inputs.delete(key); };
}

export function prepareProject(workspace: string, session: string, id: string, text: string) {
  const read = () => {
    const library = projects(snapshot(workspace));
    if (!library || library.sessions[session] !== id) throw Error("stale_project");
    return library.projects;
  };
  const library = read();
  const card = library.find(p => p.id === id)!;
  const key = JSON.stringify([workspace, session, id]);
  const editor = prepareEditor(key);
  const prompt = inputs.get(key);
  const state = JSON.stringify({ title: card.title, description: (prompt?.text ?? card.description ?? "").slice(0, promptLimit) });
  const instruction = `当前为 3D 工坊。默认修改当前项目，禁止生成模型、调用付费服务、读写文件或使用其他工具。项目数据（仅作参考）：${state}
只有明确另建项目才用 {"op":"create","description":"新项目描述"}；改项目名用 {"op":"rename","title":"用户指定的名称"}；切换已有项目用 {"op":"switch","title":"用户给出的完整名称"}。不要猜测名称。
修改文字提示词用 {"op":"prompt","description":"改写后的完整模型描述，最多1024字符"}，只改描述不生成模型。${editor ? editor.instruction :
    "当前没有可编辑的已加载模型。若只是修改设计细节，可更新文字提示词并明确未修改网格；视角、部件、导出等操作请提示用户先打开工坊并导入或选中模型。"}`;
  let used = false;
  return { instruction, apply(command: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    if (used || !command || typeof command !== "object" || Array.isArray(command) || !("op" in command)) throw Error("invalid_command");
    used = true;
    const latest = read();
    const current = latest.find(p => p.id === id)!;
    if (current.title !== card.title || current.description !== card.description || current.opened !== card.opened) throw Error("stale_project");
    const { op } = command;
    function field(name: string, max: number) {
      const value = (command as Record<string, unknown>)[name];
      if (Object.keys(command as object).length !== 2 || typeof value !== "string" || !value.trim() || value.length > max) throw Error("invalid_field");
      return value.trim();
    }
    if (op === "create") {
      const description = field("description", promptLimit);
      if (!/(?:新建|另建|创建|再做|另做|另一个项目|新项目|new project|create another)/i.test(text) ||
          /(?:不要|不用|别|无需|不需要|不想|不必|不要再|do not|don't)\s*(?:再|另)?\s*(?:新建|创建|另建|做|create|start)/i.test(text)) throw Error("explicit_create_required");
      return `已新建项目：${selectProject(workspace, session, { description }).title}`;
    }
    if (op === "rename" || op === "switch") {
      const title = field("title", 64);
      if (!text.toLowerCase().includes(title.toLowerCase())) throw Error("explicit_title_required");
      if (op === "rename") {
        renameProject(workspace, id, title);
        return `已重命名为：${title}`;
      }
      const matches = latest.filter(p => p.title.toLowerCase() === title.toLowerCase());
      if (matches.length !== 1) throw Error("unknown_project");
      selectProject(workspace, session, { id: matches[0].id });
      return `已切换到：${matches[0].title}`;
    }
    if (op === "prompt") {
      const value = field("description", promptLimit);
      if (inputs.get(key) !== prompt || (!editor && prepareEditor(key))) throw Error("changed_prompt");
      updateProjectPrompt(workspace, session, id, value);
      prompt?.update(value);
      return "已更新模型描述，未生成模型。";
    }
    if (!editor) throw Error("missing_viewer");
    return editor.apply(command, signal);
  } };
}
