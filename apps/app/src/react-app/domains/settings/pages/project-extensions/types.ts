import type { McpDirectoryInfo } from "@/app/constants";
import type { McpServerConfig, McpServerSource } from "@/app/types";
import type { SkillItem } from "../mcp-view";
import type { CatalogSource } from "../catalog-source";
import type { useWorkspaceSkillPolicy } from "@/react-app/domains/connections/use-workspace-skill-policy";
import type { useWorkspacePluginPolicy } from "@/react-app/domains/connections/use-workspace-plugin-policy";

export type WorkspaceSkillPolicy = Pick<
  ReturnType<typeof useWorkspaceSkillPolicy>,
  "available" | "disabledSkillNames" | "savingName" | "error" | "setSkillEnabled"
>;

export type WorkspacePluginPolicy = Pick<
  ReturnType<typeof useWorkspacePluginPolicy>,
  "available" | "disabledPluginSpecs" | "controllablePluginSpecs" | "savingSpec" | "error" | "setPluginEnabled"
>;

export type WorkspacePluginRow = {
  id: string;
  name: string;
  description?: string | null;
  scope: "global" | "workspace";
  /** Exact runtime spec, if this row can participate in the workspace policy. */
  spec?: string;
};

/**
 * 连接器(MCP) 选择弹窗中的一行，聚合自「组织下发 / 快速连接目录 / 已装 MCP」。
 * @param key 去重后的唯一标识
 * @param name 展示名称
 * @param description 描述
 * @param connected 是否已连接
 * @param busy 是否正在连接/断开中
 * @param source 来源类别
 * @param catalogSource 面向用户展示的来源：组织、公开目录或个人添加
 * @param mcpSource 已配置 MCP 的配置层，用于区分全局与当前工作区
 * @param iconSlug Simple Icons 品牌图标 slug
 * @param iconSrc 直接指定的图标地址，优先级高于 iconSlug
 * @param url 服务地址，图标缺省时用于取 favicon，并在详情中展示
 * @param command 本地命令型 MCP 的启动命令
 * @param preview 是否为预览版扩展
 * @param errorDetail 启动/连接失败时引擎报告的原文，缺参数一类的失败原因即在其中
 * @param disabled 条目仍在配置里但被显式停用
 * @param disconnectKind 断开按钮的语义：自定义条目停用，目录条目移除（可从目录一键重加）
 * @param onRemove 从配置里彻底删除该条目，仅在详情里以破坏性操作暴露
 * @param serverName 已装 MCP 在配置里的 server 名，编辑时据此原地覆盖而非新建
 * @param serverConfig 已装 MCP 的原始配置，编辑弹窗据此回填
 * @param entry 对应的目录项（含 extensionManifest），详情弹窗据此展示能力/资源/安装说明
 * @param onConnect 未连接时触发连接
 * @param onDisconnect 已连接时触发断开（可选）
 * @param workspaceScope 当前工作区策略开关；仅已授权的 Cloud MCP 连接提供
 */
export type ConnectorRow = {
  key: string;
  name: string;
  description?: string | null;
  connected: boolean;
  busy?: boolean;
  source: "org" | "directory" | "installed";
  catalogSource: CatalogSource;
  mcpSource?: McpServerSource;
  iconSlug?: string;
  iconSrc?: string;
  url?: string;
  command?: string[];
  preview?: boolean;
  errorDetail?: string;
  disabled?: boolean;
  disconnectKind?: "disable" | "remove";
  onRemove?: () => void;
  serverName?: string;
  serverConfig?: McpServerConfig;
  entry?: McpDirectoryInfo;
  onConnect?: () => void;
  onDisconnect?: () => void;
  workspaceScope?: {
    connectionIds: string[];
    enabled: boolean;
    saving?: boolean;
    onChange: (enabled: boolean) => void;
  };
};

/** 分组卡片面板对外的数据与回调。 */
export type ProjectExtensionsPanelProps = {
  /** 项目根目录，作为技能安装与指令文件的落点。 */
  projectDir: string;
  isRemoteWorkspace: boolean;
  busy?: boolean;
  /** 聚合后的连接器列表。 */
  connectors: ConnectorRow[];
  /** 连接/断开失败的提示文案。 */
  connectorError?: string | null;
  /** 添加自定义 MCP（复用扩展页「添加自定义应用」的连接链路）。 */
  onAddCustomMcp?: (entry: McpDirectoryInfo) => void | Promise<void>;
  /** 连接器详情里的扩展专属配置区块，与扩展页 MCP 详情同源。 */
  configSlotForConnector?: (entry: McpDirectoryInfo) => React.ReactNode | null;
  /** 已安装技能（含项目级与全局，带 scope）。 */
  installedSkills: SkillItem[];
  /** 当前工作区技能可用性策略，未就绪时不提供开关。 */
  workspaceSkillPolicy?: WorkspaceSkillPolicy;
  /** Global/catalog and local plugin inventory; policy is separate from discovery. */
  plugins: WorkspacePluginRow[];
  workspacePluginPolicy?: WorkspacePluginPolicy;
  pluginError?: string | null;
  /** 卸载项目级技能。 */
  onUninstallSkill: (name: string) => void;
  /** 从本地上传技能到项目。 */
  onUploadSkill: () => void | Promise<void>;
  /** 按安装路径读取全局技能的内容及附件。 */
  loadGlobalSkillDetail: import("./skill-detail-modal").SkillDetailLoader;
  /** 安装后刷新技能列表并返回最新清单。 */
  onRefreshSkills: () => Promise<SkillItem[]>;
  /** 在来源会话中试用技能。 */
  onTrySkill?: import("./skill-hub-detail").TrySkill;
};
