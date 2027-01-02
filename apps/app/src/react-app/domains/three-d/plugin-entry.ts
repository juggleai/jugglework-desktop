// Independent renderer entry. No host build imports this module at runtime.
export { default as Studio } from "./studio";
export { ProjectPicker } from "./project-picker";
export const projectActions = ["new", "switch", "rename"] as const;
import { t } from "./messages";
import { projects, snapshot, selectProject, type ProjectCard } from "./project-library";
import { stageChatImage } from "./chat-image";
export { clearChatImages as dispose } from "./chat-image";
import { prepareProject } from "./chat-project";
export { ThreeDPreview as Preview } from "./preview";
export { ThreeDAssets as Assets } from "./assets";
export const extensions = ["glb"];
export const title = () => t("navigation.juggle3d");
export const description = () => t("three_d.project_action");
export { snapshot, subscribe, projects } from "./project-library";

export const chatProject = {
  prepare: prepareProject,
  image(workspace: string, session: string, id: string | undefined, caption: string, image: Blob): ProjectCard {
    const library = projects(snapshot(workspace));
    if (!library || library.sessions[session] !== id) throw Error("stale_project");
    const card = id ? library.projects.find(item => item.id === id)
      : selectProject(workspace, session, { description: caption.trim() || t("three_d.image_project") });
    if (!card) throw Error("stale_project");
    stageChatImage(workspace, session, card.id, image, caption.trim());
    return card;
  },
  instruction: "3D 项目由桌面端在本地创建。请仅根据用户描述回复简洁的建模建议。不要创建目录、调用工具、生成模型或触发收费，也不要声称已创建项目或已生成模型。",
  create(workspace: string, session: string, description: string): ProjectCard {
    return selectProject(workspace, session, { description });
  },
};
