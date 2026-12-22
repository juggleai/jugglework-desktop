import {
  resolveWorkspaceListSelectedId,
  workspaceCreate,
  type WorkspaceInfo,
  type WorkspaceList,
} from "./desktop";
import type { JuggleWorkServerClient } from "./jugglework-server";
import type { MotionReferenceSelection } from "@jugglework/types/motion-reference";
import { isDesktopRuntime } from "../utils";
import type { MotionChatRequest } from "./motion-chat-plan";

export type { MotionReferenceSelection } from "@jugglework/types/motion-reference";

export type LocalWorkspaceCreateInput = {
  folderPath: string;
  name: string;
  preset: string;
  motionTemplate?: string;
  motionImport?: { authorized: true; workspaceId: string; sessionId: string; jobId: string; name: string; bytes: number };
  motionProjectId?: string;
  motionReference?: MotionReferenceSelection;
};

export type LocalWorkspaceCreateResult = {
  workspaceId: string;
  workspace: WorkspaceInfo;
  list: WorkspaceList;
};

type LocalWorkspaceCreateDependencies = {
  isDesktopRuntime: () => boolean;
  workspaceCreate: typeof workspaceCreate;
};

const defaultDependencies: LocalWorkspaceCreateDependencies = {
  isDesktopRuntime,
  workspaceCreate,
};

/**
 * 创建本地工作区，并在桌面运行时同步 Electron 工作区注册表。
 * @param client JuggleWork Server 客户端，负责创建权威工作区记录
 * @param input 本地工作区路径、名称和预设
 * @param dependencies 可替换的桌面依赖，仅用于隔离测试
 * @returns 服务端返回的权威工作区、工作区 ID 和列表
 */
export async function createLocalWorkspaceForRuntime(
  client: Pick<JuggleWorkServerClient, "createLocalWorkspace">,
  input: LocalWorkspaceCreateInput,
  dependencies: LocalWorkspaceCreateDependencies = defaultDependencies,
): Promise<LocalWorkspaceCreateResult> {
  if (input.motionReference && (input.motionTemplate !== undefined || input.motionImport !== undefined ||
      input.motionProjectId !== undefined)) {
    throw new Error("参考视频不能与分镜模板、视频交接或已有工程同时使用。");
  }
  const list = await client.createLocalWorkspace(input);
  const workspaceId =
    resolveWorkspaceListSelectedId(list) ||
    list.workspaces[list.workspaces.length - 1]?.id ||
    "";
  const workspace = list.workspaces.find((candidate) => candidate.id === workspaceId) ?? null;

  if (!workspaceId || !workspace) {
    throw new Error("JuggleWork server did not return the created workspace.");
  }

  if ((input.motionTemplate !== undefined || input.motionProjectId !== undefined || input.motionReference !== undefined) &&
      (workspace.projectType !== "motion" || !workspace.motionProjectId ||
        (input.motionProjectId && input.motionProjectId !== workspace.motionProjectId))) {
    throw new Error("视频工程登记不匹配，请检查工程目录。");
  }
  if (dependencies.isDesktopRuntime()) {
    // TIPS: Server-first 可确保 Electron 使用完全相同的 ID；桌面同步失败时
    // 不发布选择状态，重试会通过两侧现有的 path/ID upsert 安全收敛。
    const desktopList = await dependencies.workspaceCreate({
      folderPath: input.folderPath,
      name: input.name,
      preset: input.preset,
      workspaceId,
      ...(workspace.projectType === 'motion' ? { projectType: workspace.projectType, motionProjectId: workspace.motionProjectId } : {}),
    });
    if (!desktopList.workspaces.some((candidate) => candidate.id === workspaceId)) {
      throw new Error("Desktop workspace registration did not preserve the server workspace ID.");
    }
  }

  return { workspaceId, workspace, list };
}

export async function registerMotionChatWorkspace(
  client: Pick<JuggleWorkServerClient, "createMotionChatWorkspace">,
  parentId: string,
  request: MotionChatRequest,
  register: typeof workspaceCreate = workspaceCreate,
) {
  const { activeId, workspaces, persisted } = await client.createMotionChatWorkspace(parentId, request);
  const workspace = workspaces.find((item) => item.id === activeId);
  if (!workspace || !activeId || activeId === parentId || workspace.workspaceType !== "local" || workspace.hidden ||
      workspace.fileAssistantManaged || workspace.projectType !== "motion" || !workspace.motionProjectId?.trim() || !workspace.path?.trim()) {
    throw new Error("宿主未返回有效的新 JuggleMotion 工程。");
  }
  const desktopList = await register({
    folderPath: workspace.path, name: workspace.name, preset: workspace.preset,
    workspaceId: activeId, projectType: "motion", motionProjectId: workspace.motionProjectId, registerOnly: true,
  });
  if (!desktopList.workspaces.some((item) => item.id === activeId && item.workspaceType === "local" &&
      item.projectType === "motion" && item.motionProjectId === workspace.motionProjectId)) {
    throw new Error("JuggleMotion 工程已创建，但 Electron 登记未确认。");
  }
  return { workspace, persisted };
}
