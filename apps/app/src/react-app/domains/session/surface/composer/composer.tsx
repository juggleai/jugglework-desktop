/** @jsxImportSource react */
import { workshopMode } from "@/app/lib/workshop-mode";
import { WorkflowRailIcon } from "@/react-app/design-system/navigation-rail-icons";
import { readDenSettings, createDenClient } from "@/app/lib/den";
import { cloudDocsTenantId, useCloudDocsTenantId } from "@/app/lib/cloud-doc-turn";
import { type CloudDocReference } from "@/app/lib/cloud-doc-reference";
import { withProductView, configuredCloudDocsOrigin } from "../../../cloud-docs/product-view";
import { useVoiceService } from "./use-voice-service";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Agent } from "@opencode-ai/sdk/v2/client";
import type { UIMessage } from "ai";
import { AppWindowMac, ArrowUp, Check, FileCog, FileText, ImagePlus, Lightbulb, LoaderCircle, MessageCirclePlus, Mic, Minimize2, Paperclip, PenLine, Plus, Plug, ScanSearch, Square, SquarePlay, Terminal, TriangleAlert, X, Zap } from "lucide-react";
import { HyperFramesIcon } from "@/components/icons/hyperframes-icon";
import { JuggleMotionRailIcon } from "@/react-app/design-system/navigation-rail-icons";

import fuzzysort from "fuzzysort";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { JUGGLEWORK_EXTENSION_CATALOG, type McpDirectoryInfo } from "@/app/constants";
import type { CloudImportedPlugin, CloudImportedPluginFile } from "@/app/cloud/import-state";
import type { JuggleWorkServerClient, JuggleWorkSessionMessage } from "@/app/lib/jugglework-server";
import type { ComposerAttachment, ComposerImageGenerationOptions, ComposerVideoGenerationOptions, McpServerEntry, McpStatusMap, ModelRef, SkillCard, SlashCommandOption } from "@/app/types";
import { composerMcpStatus } from "@/react-app/domains/connections/workspace-mcp-inventory";
import { connectorReadiness } from "@/react-app/domains/connections/connector-readiness";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { isJuggleWorkExtensionEnabled, isJuggleWorkExtensionHidden, JUGGLEWORK_EXTENSION_STATE_CHANGED } from "@/react-app/domains/settings/extension-state";
import { useDesktopPluginAvailability } from "@/react-app/shell/desktop-plugin-catalog";
import { useDesktopRestriction } from "@/react-app/domains/cloud/desktop-config-provider";
import { resolveExtensionIconUrl } from "@/react-app/design-system/extension-icon-src";
import { desktopPluginLogo } from "@/react-app/design-system/desktop-plugin-logo";
import { ModelSelect } from "@/components/model-select";
import { ImageAttachmentBadge } from "@/components/chat/image-attachment-badge";
import type { ComposerPastePart } from "../composer-state-store";
import { LexicalPromptEditor, type LexicalPromptEditorHandle } from "./editor";
import type { OfficeComposerGroup } from "./office-selection-draft";
import { listRunningAppsForMention } from "./app-mentions";
import { encodeComposerMentionValue, type ComposerMentionKind } from "./mention-encoding";
import {
  buildCapabilityInstruction,
  composerCapabilityToken,
  composerCapabilityTagClassName,
  hyperFramesToken,
  localizedCapabilityLabel,
  replaceComposerCapabilityTokens,
  resolveMcpCapabilitySelection,
  type ComposerCapabilityKind,
} from "./capability-tags";
import {
  connectSkillSlashCommandOptions,
  getSlashCommandQuery,
  persistentCommand,
  skillMenuSlashCommandName,
  skillSlashCommandName,
  type ComposerSlashCommandOption,
} from "./slash-command";
import { resolveComposerSubmitAction } from "../queued-draft-policy";
import { officePluginInDraft, officePluginKinds, officePluginTokenName, stripOfficePluginTokens, type OfficePluginKind } from "./office-plugin";

import { OfficePluginIcon } from "./plugin-tag-icon";
import { ContextUsage } from "./context-usage";
import { ImageGenerationControls } from "./image-generation-controls";
import type { ComposerImageModelOption } from "./image-generation";
import { VideoGenerationControls } from "./video-generation-controls";
import type { ComposerVideoModelOption } from "./video-generation";
import {
  COMPOSER_FOCUS_REQUEST_EVENT,
  completeComposerFocusRequest,
  getPendingComposerFocusRequest,
} from "./focus-request";
import {
  VoiceDictationController,
  type VoiceDictationErrorCode,
  type VoiceDictationSnapshot,
} from "./voice-dictation";

import { useDesignChat } from '../../../design/session-design';
import { useWorkshopActions, useWorkshopChat } from '../../../workshops/session-projects';
import { rememberWorkshopOriginal, snapshotWorkshopImage } from '../../../workshops/reference-image';
import { Blocks, FolderOpen as ProjectFolder } from 'lucide-react';
const SketchDialog = lazy(() =>
  import("./sketch/sketch-dialog").then((module) => ({ default: module.SketchDialog })),
);

type MentionItem = {
  id: string;
  kind: ComposerMentionKind | "cloud-doc";
  value: string;
  label: string;
  reference?: CloudDocReference;
  scope?: string;
};

/**
 * 统一加号菜单的条目。
 * 所有能力均在同一层展示；插件和 MCP 不再打开右侧二级面板。
 */
type PlusMenuEntry =
  | { kind: "file"; id: "file"; label: string; description: string }
  | { kind: "office-plugin"; id: OfficePluginKind; label: string; description: string }
  | { kind: "sketch"; id: "sketch"; label: string; description: string }
  | { kind: "image-generation"; id: "image-generation"; label: string; description: string }
  | { kind: "video-generation"; id: "video-generation"; label: string; description: string }
  | { kind: "agent"; id: string; label: string; description: string; name: string | null }

  | { kind: "extension"; id: string; label: string; description: string; extension: McpDirectoryInfo }
  | { kind: "workshop"; id: "workshop"; label: string; description: string }
  | { kind: "design-chat"; id: "design-chat"; label: string; description: string }
  | { kind: "workshop-action"; id: string; label: string; description: string; pluginId: string; project?: boolean; launch(): void }
  | { kind: "motion-chat"; id: "motion-chat"; label: string; description: string }
  | { kind: "hyperframes"; id: "hyperframes"; label: string; description: string }
  | { kind: "plugin-file"; id: string; label: string; description: string; file: CloudImportedPluginFile }
  | { kind: "mcp-management"; id: "mcp-management"; label: string; description: string }
  | { kind: "mcp"; id: string; label: string; description: string; entry: McpServerEntry; status: McpServerStatus };

function plusMenuAgentIcon(name: string | null) {
  const normalizedName = name?.trim().toLowerCase();
  if (normalizedName === "plan") {
    return <Lightbulb size={18} strokeWidth={1.8} className="shrink-0 text-gray-10" />;
  }
  return <Zap size={18} strokeWidth={1.8} className="shrink-0 text-gray-10" />;
}

type BuiltinSlashCommandName = "new" | "compact" | "init" | "review";

function builtinSlashCommandName(name: string): BuiltinSlashCommandName | null {
  const normalizedName = name.trim().toLowerCase();
  if (normalizedName === "new" || normalizedName === "compact" || normalizedName === "init" || normalizedName === "review") {
    return normalizedName;
  }
  return null;
}

function slashCommandLabel(command: ComposerSlashCommandOption, isSkill: boolean) {
  if (isSkill) return command.name === "workflow-creator" ? "生成工作流" : command.name;
  const builtin = builtinSlashCommandName(command.name);
  if (builtin) return t(`composer.command_${builtin}_label`);
  return `/${command.name}`;
}

function slashCommandDescription(command: ComposerSlashCommandOption, isSkill: boolean) {
  if (isSkill) return command.description || t("composer.skill_description_fallback");
  const builtin = builtinSlashCommandName(command.name);
  if (builtin) return t(`composer.command_${builtin}_description`);
  return command.description || t("composer.command_description_fallback");
}

function slashCommandIcon(command: ComposerSlashCommandOption, isSkill: boolean) {
  if (isSkill && command.name === "workflow-creator") return <WorkflowRailIcon active={false} size={18} />;
  if (isSkill) return <Zap size={18} strokeWidth={1.8} />;
  switch (builtinSlashCommandName(command.name)) {
    case "new":
      return <MessageCirclePlus size={18} strokeWidth={1.8} />;
    case "compact":
      return <Minimize2 size={18} strokeWidth={1.8} />;
    case "init":
      return <FileCog size={18} strokeWidth={1.8} />;
    case "review":
      return <ScanSearch size={18} strokeWidth={1.8} />;
    default:
      return <Terminal size={18} strokeWidth={1.8} />;
  }
}

function isComposerExtensionAvailable(entry: McpDirectoryInfo) {
  const hasSessionSurface = entry.extensionManifest?.contributions?.some((contribution) =>
    contribution.type === "session-side-panel" || contribution.type === "session-rail-item"
  ) === true;
  if (hasSessionSurface) return isJuggleWorkExtensionEnabled(entry);
  return !entry.defaultEnabled || isJuggleWorkExtensionEnabled(entry);
}

export type ComposerProps = {
  restrictedHost?: boolean;
  sessionId: string;
  officeGroups?: OfficeComposerGroup[];
  createVoiceRealtimeSession: JuggleWorkServerClient["createVoiceRealtimeSession"] | null;
  getVoiceRealtimeStatus: JuggleWorkServerClient["getVoiceRealtimeStatus"] | null;
  onOpenVoiceSettings?: () => void;
  onOpenSettings?: () => void;
  onSendOffice?: (kind: OfficePluginKind) => Promise<void>;
  onEditCriteria?: () => void;
  persistent?: { minutes: number; tokenLimit?: number };
  onPersistentChange?: (value?: { minutes: number; tokenLimit?: number }) => void;
  /** The session already has an unfinished goal. */
  goalActive?: boolean;
  focusEligible: boolean;
  draft: string;
  /** 持久建议由调用方管理；仅在草稿完全空时作为占位展示。 */
  promptSuggestion?: string | null;
  promptSuggestionPending?: boolean;
  /** Lexical 接受建议、同步草稿前的生命周期通知；不要再次写入 draft。 */
  onAcceptPromptSuggestion?: (text: string) => void;
  onDismissPromptSuggestion?: () => void;
  mentions: Record<string, ComposerMentionKind>;
  onDraftChange: (value: string) => void;
  /** 真实编辑（包括 undo/redo），不含外部草稿同步和 Tab 接受。 */
  onUserEdit?: () => void;
  onSend: () => void | Promise<void>;
  /** Submit the current draft through Motion. Return/resolve only once accepted; reject to keep the selection. The host owns draft clearing and error reporting. */
  onSendMotionChat?: ComposerProps["onSend"];
  hyperFramesModeAvailable?: boolean;
  hyperFramesEditRequest?: number;
  hyperFramesWorkspace?: string;
  onSendHyperFrames?: ComposerProps["onSend"];
  onSteer: () => void | Promise<void>;
  onQueue: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
  /** A Stop request is in flight; the button shows progress and ignores clicks. */
  stopPending?: boolean;
  busy: boolean;
  steering: boolean;
  submissionPreparing: boolean;
  submissionPreparingLabel: string | null;
  submissionDisabled: boolean;
  queuedCount: number;
  disabled: boolean;
  modelUnavailable?: boolean;
  statusLabel: string;
  modelPickerOpen: boolean;
  modelPickerDisabledProviders?: readonly string[];
  modelPickerSyncState?: import("../../modals/model-picker-status").PickerLoadState;
  selectedModel: ModelRef;
  /** 当前会话的原始消息，用于读取引擎返回的真实 token 计量。 */
  contextUsageMessages: JuggleWorkSessionMessage[];
  /** 当前会话合并实时事件后的 Transcript，用于会话打开和流式阶段的上下文估算。 */
  contextUsageTranscript: UIMessage[];
  /** 当前模型声明的上下文窗口上限；0 表示模型目录未提供。 */
  contextWindowTokens: number;
  onModelPickerOpenChange: (open: boolean) => void;
  onModelChange: (model: ModelRef) => void;
  attachments: ComposerAttachment[];
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onMoveReference?: (index: number, offset: number) => void;
  imageIssue?: string | null;
  /** 在所属会话右侧打开文件附件，不触发发送。 */
  onOpenAttachment?: (attachment: ComposerAttachment) => void | Promise<void>;
  attachmentsEnabled: boolean;
  attachmentsDisabledReason: string | null;
  imageGenerationModels: ComposerImageModelOption[];
  imageGenerationLoading: boolean;
  imageGeneration: ComposerImageGenerationOptions | null;
  onEnableImageGeneration: () => void;
  onImageGenerationChange: (value: ComposerImageGenerationOptions) => void;
  onDisableImageGeneration: () => void;
  onRefreshImageGenerationModels: () => void | Promise<unknown>;
  videoGenerationModels: ComposerVideoModelOption[];
  videoGenerationLoading: boolean;
  videoGeneration: ComposerVideoGenerationOptions | null;
  onEnableVideoGeneration: () => void;
  onVideoGenerationChange: (value: ComposerVideoGenerationOptions) => void;
  onDisableVideoGeneration: () => void;
  onRefreshVideoGenerationModels: () => void | Promise<unknown>;
  modelVariantLabel: string;
  modelVariant: string | null;
  modelBehaviorOptions?: { value: string | null; label: string }[];
  onModelVariantChange: (value: string | null) => void;
  /**
   * 会话权限模式选择器（请求审批 / 完全访问）。
   * 由 SessionSurface 渲染后作为插槽传入，保持 composer 与权限状态解耦。
   */
  permissionModeSelector?: ReactNode;
  agentLabel: string;
  selectedAgent: string | null;
  listAgents: () => Promise<Agent[]>;
  onSelectAgent: (agent: string | null) => void;
  listCommands: () => Promise<SlashCommandOption[]>;
  listSkills?: () => Promise<SkillCard[]>;
  skills?: SkillCard[];
  listMcp?: () => Promise<{ servers: McpServerEntry[]; statuses: McpStatusMap; status: string | null }>;
  mcpServers?: McpServerEntry[];
  mcpStatus?: string | null;
  mcpStatuses?: McpStatusMap;
  listImportedPlugins?: () => Promise<CloudImportedPlugin[]>;
  importedPlugins?: CloudImportedPlugin[];
  recentFiles: string[];
  searchFiles: (query: string) => Promise<string[]>;
  onInsertMention: (kind: ComposerMentionKind, value: string) => void;
  /**
   * 登记一枚能力标签送给模型时要展开成的完整文案。
   * TIPS: 草稿里只存紧凑 token，真正的指令在 buildDraft 里按登记内容还原。
   */
  onRegisterCapability?: (capability: { kind: ComposerCapabilityKind; name: string; prompt: string }) => void;
  /** Sent-prompt history (oldest first) recalled with ArrowUp/ArrowDown (#2012). */
  inputHistory?: string[];
  createPastePart?: (text: string) => ComposerPastePart;
  pastedText: ComposerPastePart[];
  onPastePartsChange?: (parts: ComposerPastePart[]) => void;
  isRemoteWorkspace: boolean;
  isSandboxWorkspace: boolean;
  onUploadInboxFiles?: ((files: File[]) => void | Promise<unknown>) | null;
  draftScopeKey?: string;
  topAccessory?: ReactNode;
  /** Compact single-row presentation used by embedded quick-conversation surfaces. */
  compact?: boolean;
  /** Join the compact composer to a control bar rendered immediately above it. */
  compactJoined?: boolean;
  onFocusCapture?: () => void;
  compactPlaceholder?: string;
};

const FLUSH_PROMPT_EVENT = "jugglework:flushPromptDraft";
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const IMAGE_COMPRESS_MAX_PX = 2048;
const IMAGE_COMPRESS_QUALITY = 0.82;
const IMAGE_COMPRESS_TARGET_BYTES = 1_500_000;
const DEFAULT_AGENT_NAME = "jugglework";

function isNonDefaultAgent(agent: Agent) {
  return agent.name !== DEFAULT_AGENT_NAME;
}

function isImageAttachment(attachment: ComposerAttachment) {
  return attachment.kind === "image" || attachment.mimeType.startsWith("image/");
}

/** 从文件名推导类型标签（如 "1785895200000.log" -> "LOG"）。 */
function attachmentTypeLabel(name: string) {
  const match = /\.([^.\\/]+)$/.exec(name.trim());
  return match ? match[1].toUpperCase() : "FILE";
}

// 附件 token（[attachment <id>]）内嵌在草稿字符串里，是附件生命周期的真源；
// 但它不再在编辑器内联渲染——附件改由编辑器上方独立的横向行展示，
// 编辑器只保留纯文本，保证光标与 placeholder 正常。
const ATTACHMENT_TOKEN_RE = /\[attachment [^\]]+\]/g;

async function compressImageFile(file: File): Promise<File> {
  if (file.type === "image/gif" || file.size <= IMAGE_COMPRESS_TARGET_BYTES) {
    return file;
  }

  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  const maxDim = Math.max(width, height);
  const scale = maxDim > IMAGE_COMPRESS_MAX_PX ? IMAGE_COMPRESS_MAX_PX / maxDim : 1;
  const targetW = Math.round(width * scale);
  const targetH = Math.round(height * scale);

  let blob: Blob | null = null;

  if (typeof OffscreenCanvas !== "undefined") {
    const offscreen = new OffscreenCanvas(targetW, targetH);
    const ctx = offscreen.getContext("2d");
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      blob = await offscreen.convertToBlob({
        type: "image/jpeg",
        quality: IMAGE_COMPRESS_QUALITY,
      });
    }
  }

  if (!blob) {
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, targetW, targetH);
      blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", IMAGE_COMPRESS_QUALITY),
      );
    }
  }

  bitmap.close();

  if (!blob || blob.size >= file.size) {
    return file;
  }

  const stem = file.name.replace(/\.[^.]+$/, "") || "image";
  return new File([blob], `${stem}.jpg`, { type: "image/jpeg" });
}

function formatMcpStatusLabel(status: McpServerStatus | undefined) {
  switch (status) {
    case "connected":
      return t("mcp.friendly_status_ready");
    case "needs_auth":
    case "needs_client_registration":
      return t("mcp.friendly_status_needs_signin");
    case "disabled":
      return t("mcp.friendly_status_paused");
    case "not_installed":
      return t("mcp.friendly_status_not_installed");
    case "not_configured":
      return t("mcp.friendly_status_not_configured");
    case "pending":
      return t("mcp.friendly_status_pending");
    case "failed":
    default:
      return t("mcp.friendly_status_issue");
  }
}

type McpServerStatus = ReturnType<typeof composerMcpStatus>;

function mcpStatusBadgeClass(status: McpServerStatus) {
  switch (status) {
    case "connected":
      return "bg-green-3 text-green-11";
    case "needs_auth":
    case "needs_client_registration":
      return "bg-amber-3 text-amber-11";
    case "not_installed":
    case "not_configured":
      return "bg-amber-3 text-amber-11";
    case "disabled":
    case "pending":
      return "bg-gray-3 text-gray-11";
    default:
      return "bg-red-3 text-red-11";
  }
}

function extensionIcon(entry: McpDirectoryInfo) {
  const id = entry.id ?? entry.serverName ?? "";
  if (id === "ollama") {
    return <span aria-hidden="true" className="size-[18px] shrink-0 bg-current"
      style={{ mask: "url(/ext-ollama.svg) center / contain no-repeat" }} />;
  }
  const logo = desktopPluginLogo(id, "size-[18px]");
  if (logo) return logo;
  const size = 18;
  const serviceUrl = typeof entry.url === "string" ? entry.url : undefined;
  const iconUrl = resolveExtensionIconUrl({ iconSrc: entry.iconSrc, iconSlug: entry.iconSlug, serviceUrl });
  if (iconUrl) {
    return <img src={iconUrl} alt="" width={size} height={size} loading="lazy" style={{ display: "block" }} />;
  }
  return <Plug size={size} className="text-gray-9" />;
}

function formatPluginObjectType(type: string) {
  const normalized = type.trim().toLowerCase();
  if (!normalized) return "File";
  if (normalized === "mcp") return "MCP";
  return `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`;
}

function pluginSlashCommandName(file: CloudImportedPluginFile) {
  const path = file.path.trim();
  if (file.objectType === "command") {
    const command = path.match(/^\.opencode\/(?:command|commands)\/(.+)\.md$/i)?.[1];
    return command?.trim() || null;
  }
  if (file.objectType === "skill") {
    const skill = path.match(/^\.opencode\/(?:skill|skills)\/(?:[^/]+\/)?([^/]+)\/SKILL\.md$/i)?.[1];
    return skill?.trim() || null;
  }
  return null;
}

export function ReactSessionComposer(props: ComposerProps) {
  useLocale();
  const builtInExtensionsDisabled = useDesktopRestriction("allowBuiltInExtensions");
  const desktopPlugins = useDesktopPluginAvailability();
  const hyperFramesInstalled = desktopPlugins.allows("hyperframes");
  let fileInput: HTMLInputElement | undefined;
  const [agents, setAgents] = useState<Agent[]>([]);
  const [commands, setCommands] = useState<SlashCommandOption[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skills, setSkills] = useState<SkillCard[]>(props.skills ?? []);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpServers, setMcpServers] = useState<McpServerEntry[]>(props.mcpServers ?? []);
  const [mcpStatuses, setMcpStatuses] = useState<McpStatusMap>(props.mcpStatuses ?? {});
  const [importedPlugins, setImportedPlugins] = useState<CloudImportedPlugin[]>(props.importedPlugins ?? []);
  const [slashOpen, setSlashOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [plusMenuIndex, setPlusMenuIndex] = useState(0);
  const [motionSelection, setMotionSelection] = useState<{ sessionId: string; auto?: boolean } | null>(null);
  const editKey = props.hyperFramesWorkspace && props.sessionId && !props.restrictedHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace
    ? `hf:editing:${JSON.stringify([props.hyperFramesWorkspace,props.sessionId])}` : null;
  const tagged = props.draft.includes(hyperFramesToken);
  const [hyperFramesSelection, changeSelection] = useState<{ sessionId: string; key: string | null; opened: boolean } | null>(null);
  const pendingHyperFrames = useRef<typeof hyperFramesSelection>(null);
  function setHyperFramesSelection(next: { sessionId: string } | null, opened = false) {
    // A late admission must not reactivate a mode the user has since left.
    pendingHyperFrames.current = null;
    if (editKey) {
      try {
        if (next) window.sessionStorage.setItem(editKey, opened ? '1' : 'draft');
        else window.sessionStorage.removeItem(editKey);
      } catch { /* Selection still works without browser storage. */ }
    }
    changeSelection(next && { ...next, key: editKey, opened });
  }
  const runtimeReady = useRef<Promise<boolean> | null>(null);
  const [runtimeState, setRuntimeState] = useState<"checking" | "failed" | null>(null);
  const hyperFramesStatus = runtimeState === "checking" ? t("composer.hyperframes_installing")
    : runtimeState === "failed" ? t("composer.hyperframes_install_failed")
    : !props.onSendHyperFrames ? t("composer.hyperframes_generation_unavailable") : null;
  useEffect(() => {
    runtimeReady.current = null;
    setRuntimeState(null);
    // Opening an existing project runs the signed preview probe itself. A second
    // probe here would race the single-use renderer and block the next edit.
    if (!hyperFramesInstalled || !hyperFramesSelection || hyperFramesSelection.opened || hyperFramesSelection.key !== editKey || hyperFramesSelection.sessionId !== props.sessionId || props.restrictedHost) return;
    const host = window.__JUGGLEWORK_ELECTRON__ as { ensureHyperframesRuntime?: () => Promise<boolean> } | undefined;
    if (!host?.ensureHyperframesRuntime) return;
    setRuntimeState("checking");
    const check = host.ensureHyperframesRuntime().catch(() => false);
    runtimeReady.current = check;
    void check.then(ok => { if (runtimeReady.current === check) setRuntimeState(ok ? null : "failed"); });
    return () => { runtimeReady.current = null; };
  }, [hyperFramesInstalled, hyperFramesSelection, props.sessionId, props.restrictedHost, editKey]);
  const hyperFramesSelected = !props.restrictedHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace &&
    hyperFramesSelection?.key === editKey && hyperFramesSelection.sessionId === props.sessionId &&
    (tagged || hyperFramesSelection.opened === true);
  function exitHyperFrames() {
    if (hyperFramesSelected) setHyperFramesSelection(null);
    if (tagged) props.onDraftChange(props.draft.replaceAll(hyperFramesToken, ""));
  }
  useLayoutEffect(() => {
    // Restore a menu selection only alongside its unsent tag, never from pasted text alone.
    let saved: string | null = null;
    try { saved = editKey && window.sessionStorage.getItem(editKey); } catch { /* optional */ }
    changeSelection(saved === '1' || (saved === 'draft' && tagged)
      ? { sessionId: props.sessionId, key: editKey, opened: saved === '1' } : null);
    return () => { pendingHyperFrames.current = null; };
  }, [props.sessionId, editKey]);
  const pendingMotionSelection = useRef<typeof motionSelection>(null);
  const motionAvailable = Boolean(props.onSendMotionChat);
  const showHyperFrames = hyperFramesInstalled && !props.restrictedHost && !props.isRemoteWorkspace && !props.isSandboxWorkspace;
  useLayoutEffect(() => {
    if (!desktopPlugins.pending && !hyperFramesInstalled && hyperFramesSelection) setHyperFramesSelection(null);
  }, [desktopPlugins.pending, hyperFramesInstalled, hyperFramesSelection, editKey]);
  const motionModeConflict = Boolean(props.persistent || props.imageGeneration || props.videoGeneration);
  const activeMotionSelection = motionAvailable && !motionModeConflict && motionSelection?.sessionId === props.sessionId
    ? motionSelection
    : null;
  const [sketchOpen, setSketchOpen] = useState(false);
  const pendingOffice = useRef<{ sessionId: string } | null>(null);
  const officeConflict = motionModeConflict || props.restrictedHost || props.selectedAgent?.trim().toLowerCase() === "plan";
  const draftOffice = officePluginInDraft(props.draft);
  const activeOffice = props.onSendOffice && !officeConflict ? draftOffice : undefined;
  const design = useDesignChat();
  const workshopActions = useWorkshopActions();
  const workshopChat = useWorkshopChat();
  const workshopImage = Boolean(workshopChat?.prepareImage);
  const attaching = useRef(false);
  const [checkingReference, setCheckingReference] = useState(false);
  const attachmentContext = useRef(props);
  attachmentContext.current = props;
  const attachmentScope = useRef(0);
  useLayoutEffect(() => () => { attachmentScope.current++; }, [props.sessionId, workshopChat?.id, workshopImage]);
  const designConflict = Boolean(officeConflict || draftOffice || activeMotionSelection || hyperFramesSelected || tagged);
  const designLocked = Boolean(design?.active || design?.pending || workshopChat);
  const lastEditRequest = useRef(props.hyperFramesEditRequest ?? 0);
  useLayoutEffect(() => {
    const request = props.hyperFramesEditRequest;
    if (!request || request <= lastEditRequest.current) return;
    lastEditRequest.current = request;
    if (!editKey || motionModeConflict || activeOffice || designLocked) {
      toast.info(t("composer.hyperframes_text_only"));
      return;
    }
    if (activeMotionSelection) setMotionSelection(null);
    setHyperFramesSelection({ sessionId: props.sessionId }, true);
  }, [props.hyperFramesEditRequest, editKey, props.sessionId, motionModeConflict, activeOffice, activeMotionSelection, designLocked]);
  const [openingAttachment, setOpeningAttachment] = useState(false);
  const plusItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [cloudDocItems, setCloudDocItems] = useState<MentionItem[]>([]);
  const [cloudDocSearchState, setCloudDocSearchState] = useState<"loading" | "empty" | "error" | null>(null);
  const [mentionItems, setMentionItems] = useState<MentionItem[]>([]);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [menuIndex, setMenuIndex] = useState(0);
  const menuItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const commandsCacheRef = useRef<SlashCommandOption[] | null>(null);
  const commandsRequestRef = useRef<Promise<SlashCommandOption[]> | null>(null);
  const skillsRequestRef = useRef<Promise<SkillCard[]> | null>(null);
  const commandsLoadVersionRef = useRef(0);
  const listCommandsRef = useRef(props.listCommands);
  const listSkillsRef = useRef(props.listSkills);
  const listMcpRef = useRef(props.listMcp);
  const listImportedPluginsRef = useRef(props.listImportedPlugins);
  const [commandsLoaded, setCommandsLoaded] = useState(false);
  const [, setExtensionStateVersion] = useState(0);
  const [dropzoneActive, setDropzoneActive] = useState(false);
  const plusMenuRef = useRef<HTMLDivElement | null>(null);
  const plusMenuPopupRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<LexicalPromptEditorHandle | null>(null);
  const draftScopeRef = useRef(props.sessionId);
  draftScopeRef.current = props.sessionId;
  const voiceDictationRef = useRef<VoiceDictationController | null>(null);
  const onOpenVoiceSettingsRef = useRef(props.onOpenVoiceSettings);
  const [voiceDictation, setVoiceDictation] = useState<VoiceDictationSnapshot>({ phase: "idle" });
  const voiceServiceAvailability = useVoiceService(props.getVoiceRealtimeStatus, Boolean(props.createVoiceRealtimeSession));
  // IME composition guard: while an IME composition is active, we must not
  // treat Enter as a submit. Three signals keep this reliable across WebKit,
  // Chrome, and Safari: event.isComposing, event.keyCode === 229, and the
  // compositionstart/compositionend events below.
  const imeComposingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const draftRef = useRef(props.draft);
  useEffect(() => {
    draftRef.current = props.draft;
  }, [props.draft]);
  useEffect(() => {
    onOpenVoiceSettingsRef.current = props.onOpenVoiceSettings;
  }, [props.onOpenVoiceSettings]);


  useEffect(() => {
    const createVoiceRealtimeSession = props.createVoiceRealtimeSession;
    if (!createVoiceRealtimeSession) {
      voiceDictationRef.current?.dispose();
      voiceDictationRef.current = null;
      setVoiceDictation({ phase: "idle" });
      return;
    }

    const errorMessage = (code: VoiceDictationErrorCode) => {
      switch (code) {
        case "microphone_busy": return t("composer.voice_busy");
        case "permission_denied": return t("composer.voice_permission_denied");
        case "service_unavailable": return t("composer.voice_unavailable");
        case "transcription_timeout": return t("composer.voice_timeout");
        default: return t("composer.voice_failed");
      }
    };
    const controller = new VoiceDictationController({
      sessionId: props.sessionId,
      createSession: () => createVoiceRealtimeSession({ purpose: "dictation" }),
      onSnapshot: (snapshot) => {
        setVoiceDictation(snapshot);
        if (snapshot.phase === "error" && snapshot.errorCode) {
          toast.error(errorMessage(snapshot.errorCode), snapshot.errorCode === "service_unavailable" && onOpenVoiceSettingsRef.current
            ? {
              action: {
                label: t("composer.voice_open_settings"),
                onClick: () => onOpenVoiceSettingsRef.current?.(),
              },
            }
            : undefined);
        }
      },
      onTranscript: (text) => {
        if (editorRef.current) {
          editorRef.current.insertTextAtSelection(text);
          return;
        }
        props.onDraftChange(`${draftRef.current}${text}`);
      },
      onEmpty: () => toast.info(t("composer.voice_empty")),
    });
    voiceDictationRef.current = controller;

    const cancel = () => controller.cancel();
    window.addEventListener("pagehide", cancel);
    window.addEventListener("beforeunload", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("beforeunload", cancel);
      controller.dispose();
      if (voiceDictationRef.current === controller) voiceDictationRef.current = null;
    };
  }, [props.createVoiceRealtimeSession, props.onDraftChange, props.sessionId]);

  const toggleVoiceDictation = useCallback(() => {
    const controller = voiceDictationRef.current;
    if (!controller) {
      toast.error(t("composer.voice_unavailable"), onOpenVoiceSettingsRef.current
        ? {
          action: {
            label: t("composer.voice_open_settings"),
            onClick: () => onOpenVoiceSettingsRef.current?.(),
          },
        }
        : undefined);
      return;
    }
    const phase = controller.getSnapshot().phase;
    if (phase === "recording") {
      void controller.stop();
      return;
    }
    if (phase === "requesting-permission" || phase === "connecting") {
      controller.cancel();
      return;
    }
    if (phase === "idle" || phase === "error") void controller.start();
  }, []);
  const voiceDictationLabel = voiceDictation.phase === "recording"
    ? t("composer.voice_stop")
    : voiceDictation.phase === "requesting-permission" || voiceDictation.phase === "connecting"
      ? t("composer.voice_connecting")
      : voiceDictation.phase === "transcribing"
        ? t("composer.voice_transcribing")
        : t("composer.voice_start");
  const voiceServiceUnavailable = voiceServiceAvailability === "unavailable";
  const voiceServiceChecking = voiceServiceAvailability === "checking";
  const voiceServiceDisabled = voiceServiceAvailability !== "available";
  const voiceButtonLabel = voiceServiceUnavailable
    ? t("composer.voice_configure_hint")
    : voiceServiceChecking
      ? t("composer.voice_checking")
      : voiceDictationLabel;

  // Follow-up message UX (only relevant while the agent is busy):
  // - Every submit queues the message to run after the current task.
  // - Escape arms a "Hit Escape again to stop the agent" prompt for 3s;
  //   a second Escape within that window stops the agent.
  const [escapeArmed, setEscapeArmed] = useState(false);
  const escapeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const disarmEscape = useCallback(() => {
    if (escapeTimerRef.current) {
      clearTimeout(escapeTimerRef.current);
      escapeTimerRef.current = null;
    }
    setEscapeArmed(false);
  }, []);

  // Reset the escape-to-stop prompt whenever the agent stops being busy.
  useEffect(() => {
    if (!props.busy) disarmEscape();
  }, [props.busy, disarmEscape]);

  useEffect(() => {
    if (props.steering && props.modelPickerOpen) {
      props.onModelPickerOpenChange(false);
    }
  }, [props.modelPickerOpen, props.onModelPickerOpenChange, props.steering]);

  // Input history recall (#2012): ArrowUp on an empty composer recalls the
  // previous sent prompt; repeated ArrowUp/ArrowDown walk the history.
  // Editing the recalled text exits recall mode, and ArrowDown past the
  // newest entry restores whatever was typed before recall started.
  const historyPosRef = useRef<number | null>(null);
  const historyExpectedRef = useRef<string | null>(null);
  const historyStashRef = useRef("");

  useEffect(() => {
    if (historyPosRef.current === null) return;
    if (props.draft !== historyExpectedRef.current) {
      historyPosRef.current = null;
      historyExpectedRef.current = null;
    }
  }, [props.draft]);

  useEffect(() => () => {
    if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
  }, []);

  useEffect(() => {
    if (!motionAvailable || motionModeConflict) {
      setMotionSelection(null);
    } else {
      setMotionSelection((current) => current?.sessionId === props.sessionId ? current : null);
    }
  }, [motionAvailable, motionModeConflict, props.sessionId]);

  useEffect(() => {
    if (draftOffice && !activeOffice) props.onDraftChange(stripOfficePluginTokens(props.draft));
  }, [activeOffice, draftOffice, props.draft, props.onDraftChange]);

  const description = stripOfficePluginTokens(props.draft).replaceAll(hyperFramesToken, "").trim();
  const canSend = !design?.pending && (workshopChat ? Boolean(workshopChat.instruction && !checkingReference &&
    (description || (workshopImage && props.attachments.length)) && !props.busy && !workshopChat.pending)
    : description.length > 0 || props.attachments.length > 0);
  const persistentAvailable = Boolean(props.onPersistentChange && !props.restrictedHost && !props.steering &&
    !designLocked && !activeOffice && !activeMotionSelection && !hyperFramesSelected);
  const handleSubmit = useCallback(async () => {
    if (!canSend || props.disabled || props.submissionPreparing || props.submissionDisabled || pendingHyperFrames.current) return;
    if (workshopChat) {
      if (attaching.current) return;
      if (designConflict || design?.active || (props.attachments.length && !workshopChat.prepareImage) || props.officeGroups?.length) {
        toast.warning(t(workshopChat.prepareImage ? "composer.workshop_conflict" : "composer.workshop_text_only"));
        return;
      }
      await props.onSend();
      return;
    }
    // A persistent request must never fall through to the ordinary busy queue or a design follow-up.
    if (props.persistent || (persistentAvailable && persistentCommand(props.draft) !== null)) {
      void props.onSend();
      return;
    }
    // Click, Enter and Ctrl/Cmd+Enter must never fall through to chat or its queue.
    const followUp = design?.hasContext && !design.active && !designConflict && !props.busy && !description.startsWith('/') && !description.startsWith('!') && !props.attachments.length && !props.officeGroups?.length &&
      !Object.keys(props.mentions).some(value => props.draft.includes(`@${encodeComposerMentionValue(value)}`)) && !/\[(?:attachment|cloud-doc|pasted text) [^\]]+\]/.test(props.draft) &&
      replaceComposerCapabilityTokens(props.draft, () => '') === props.draft;
    if (design && (design.active || followUp)) {
      if (designConflict || props.busy || pendingMotionSelection.current || pendingOffice.current) {
        toast.info("请先结束当前任务或退出其他模式，再向图文工作台发送需求。");
        return;
      }
      if (props.attachments.length || props.officeGroups?.length ||
          Object.keys(props.mentions).some(value => props.draft.includes(`@${encodeComposerMentionValue(value)}`)) ||
          /\[(?:attachment|cloud-doc|pasted text) [^\]]+\]/.test(props.draft) ||
          replaceComposerCapabilityTokens(props.draft, () => "") !== props.draft) {
        toast.warning("图文工作台仅支持纯文本，请移除附件、引用或插件标签，或退出图文工作台。");
        return;
      }
      if (description) await design.send(description);
      return;
    }
    if (tagged && !hyperFramesSelected) { toast.error(t("composer.hyperframes_reselect")); return; }
    if (hyperFramesSelected) {
      if (!hyperFramesInstalled || !props.onSendHyperFrames) { toast.error(t("composer.hyperframes_generation_unavailable")); return; }
      if (runtimeState !== null) { toast.info(t(runtimeState === "checking" ? "composer.hyperframes_installing" : "composer.hyperframes_install_failed")); return; }
      if (!description || props.attachments.length || props.busy || draftOffice || motionModeConflict || activeMotionSelection) {
        toast.info(t("composer.hyperframes_text_only")); return;
      }
      if (!hyperFramesSelection) return;
      // Only guard admission. The session owns generation and its progress.
      pendingHyperFrames.current = hyperFramesSelection;
      try {
        await props.onSendHyperFrames();
        if (pendingHyperFrames.current === hyperFramesSelection && !hyperFramesSelection.opened) {
          setHyperFramesSelection({ sessionId: props.sessionId }, true);
        }
      } catch {
        // Keep the draft and selection for retry if admission fails.
      } finally {
        if (pendingHyperFrames.current === hyperFramesSelection) pendingHyperFrames.current = null;
      }
      return;
    }
    if (activeOffice && props.onSendOffice) {
      if (props.busy) { toast.info(t("composer.office_plugin_busy")); return; }
      if (pendingOffice.current?.sessionId === props.sessionId) return;
      const pending = { sessionId: props.sessionId };
      pendingOffice.current = pending;
      try {
        await props.onSendOffice(activeOffice);
      } catch { /* Keep the choice for retry; the session reports failures. */ }
      finally { if (pendingOffice.current === pending) pendingOffice.current = null; }
      return;
    }
    if (activeMotionSelection && props.onSendMotionChat) {
      // The normal FIFO queue cannot preserve the Motion selection.
      if (props.busy) {
        toast.info(t("composer.motion_chat_busy"));
        return;
      }
      if (pendingMotionSelection.current === activeMotionSelection) return;
      pendingMotionSelection.current = activeMotionSelection;
      try {
        if (activeMotionSelection.auto && workshopMode(description) === "animation") {
          if (!hyperFramesInstalled || !props.onSendHyperFrames) {
            toast.error(t("composer.hyperframes_generation_unavailable"));
            return;
          }
          await props.onSendHyperFrames();
        } else {
          await props.onSendMotionChat();
        }
        setMotionSelection((current) => current === activeMotionSelection ? null : current);
      } catch {
        // The host reports the error; keep the selection for retry.
      } finally {
        if (pendingMotionSelection.current === activeMotionSelection) pendingMotionSelection.current = null;
      }
      return;
    }
    if (!props.restrictedHost && resolveComposerSubmitAction(props.busy) === "queue") {
      void props.onQueue();
      return;
    }
    void props.onSend();
  }, [workshopChat, persistentAvailable, props.persistent, design, designConflict, props.draft, props.onDraftChange, props.mentions, props.officeGroups, runtimeState, hyperFramesInstalled, hyperFramesSelected, hyperFramesSelection, tagged, description, draftOffice, motionModeConflict, props.onSendHyperFrames, props.attachments.length, activeOffice, activeMotionSelection, canSend, props.disabled, props.restrictedHost, props.busy, props.onSend, props.onSendOffice, props.onSendMotionChat, props.onQueue, props.sessionId, props.submissionDisabled, props.submissionPreparing]);

  // 编辑器只显示草稿的文本部分（剥离附件 token），每次变更再把当前附件 token
  // 追加回去，保证草稿这一附件生命周期真源不被破坏。
  const draftWithoutAttachments = props.draft.replace(ATTACHMENT_TOKEN_RE, "");
  const handleEditorDraftChange = useCallback((text: string) => {
    if (tagged && !text.includes(hyperFramesToken) && !hyperFramesSelection?.opened && !pendingHyperFrames.current) setHyperFramesSelection(null);
    const stripped = text.replace(ATTACHMENT_TOKEN_RE, "");
    const tokens = props.attachments.map((attachment) => `[attachment ${attachment.id}]`).join("");
    props.onDraftChange(`${stripped}${tokens}`);
  }, [props.onDraftChange, props.attachments, tagged, hyperFramesSelection, editKey]);

  const slashCommandQuery = getSlashCommandQuery(props.draft);
  const slashOpenNext = !designLocked && slashCommandQuery !== null;
  const slashQuery = slashCommandQuery ?? "";
  const mentionMatch = props.restrictedHost ? null : props.draft.match(/@([^\s@]*)$/);
  const mentionOpenNext = !designLocked && Boolean(mentionMatch);
  const mentionQuery = mentionMatch?.[1] ?? "";
  const plusMenuAgents = useMemo(
    () => agents.filter((agent) => isNonDefaultAgent(agent) && agent.name.trim().toLowerCase() !== "build"),
    [agents],
  );

  // 统一加号菜单：「添加 / 插件 / MCP」三组都在同一层展示。
  // 默认智能体和 OpenCode 内置 Build 不作为显式选项展示。
  const plusMenuAgentEntries = useMemo(() =>
    plusMenuAgents.map((agent) => {
      const normalizedName = agent.name.trim().toLowerCase();
      return {
        name: agent.name as string | null,
        label: normalizedName === "plan"
          ? t("composer.agent_plan_mode")
          : agent.name.charAt(0).toUpperCase() + agent.name.slice(1),
        description: normalizedName === "plan"
          ? t("composer.plus_menu_plan_description")
          : agent.description?.trim() || t("composer.plus_menu_agent_description"),
      };
    }), [plusMenuAgents]);

  const composerExtensions = JUGGLEWORK_EXTENSION_CATALOG.filter((entry) => {
    if (props.restrictedHost || builtInExtensionsDisabled) return false;
    if (entry.id === "web-clone") return !props.isRemoteWorkspace && !props.isSandboxWorkspace && desktopPlugins.allows("web-clone");
    if (desktopPlugins.development && entry.id === "jugglegame") {
      return !props.isRemoteWorkspace && !props.isSandboxWorkspace && desktopPlugins.allows("jugglegame");
    }
    return !isJuggleWorkExtensionHidden(entry) && isComposerExtensionAvailable(entry);
  });
  const activeMcpItems = mcpServers.map((entry) => ({
    entry,
    status: composerMcpStatus(entry, mcpStatuses),
  }));

  const plusMenuAddEntries = useMemo<PlusMenuEntry[]>(() => [
    ...(!props.restrictedHost ? [{ kind: "file" as const, id: "file" as const, label: t(props.imageGeneration?.sessionImageJobs ? "image.add" : "composer.plus_menu_file"), description: t("composer.plus_menu_file_description") }] : []),
    ...(!props.restrictedHost ? [{ kind: "sketch" as const, id: "sketch" as const, label: t("composer.plus_menu_draw"), description: t("composer.plus_menu_draw_description") }] : []),
    ...(props.imageGenerationModels.length > 0
      ? [{ kind: "image-generation" as const, id: "image-generation" as const, label: t("composer.image_generation"), description: t("composer.plus_menu_image_description") }]
      : []),
    ...(props.videoGenerationModels.length > 0
      ? [{ kind: "video-generation" as const, id: "video-generation" as const, label: t("composer.video_generation"), description: t("composer.plus_menu_video_description") }]
      : []),
    ...plusMenuAgentEntries.map((entry) => ({
      kind: "agent" as const,
      id: entry.name ? `agent:${entry.name}` : "agent:",
      label: entry.label,
      description: entry.description,
      name: entry.name,
    })),
  ], [plusMenuAgentEntries, props.restrictedHost, props.imageGeneration?.sessionImageJobs, props.imageGenerationModels.length, props.videoGenerationModels.length]);
  const [workshopExpanded, setWorkshopExpanded] = useState(false);
  useEffect(() => {
    if (!plusMenuOpen) setWorkshopExpanded(false);
  }, [plusMenuOpen]);
  const combinedWorkshop = showHyperFrames && motionAvailable;
  const plusMenuPluginEntries: PlusMenuEntry[] = [
    ...(combinedWorkshop ? [{ kind: "workshop" as const, id: "workshop" as const,
      label: t("navigation.jugglemotion"), description: t("jugglemotion.auto") + (workshopExpanded ? " ▾" : " ▸") }] : []),
    ...(showHyperFrames && (!combinedWorkshop || workshopExpanded) ? [{ kind: "hyperframes" as const, id: "hyperframes" as const,
      label: t(combinedWorkshop ? "jugglemotion.animation" : "hyperframes.title"), description: t(hyperFramesSelected ? "composer.hyperframes_clear" : props.onSendHyperFrames ? "composer.hyperframes_generate" : "composer.hyperframes_generation_unavailable") }] : []),
    ...(motionAvailable && (!combinedWorkshop || workshopExpanded) ? [{
      kind: "motion-chat" as const,
      id: "motion-chat" as const,
      label: t(combinedWorkshop ? "jugglemotion.storyboard" : "navigation.jugglemotion"),
      description: t(motionModeConflict ? "composer.motion_chat_mode_conflict" : "composer.motion_chat_description"),
    }] : []),
    ...(design && !props.compact && !props.restrictedHost ? [{
      kind: "design-chat" as const, id: "design-chat" as const, label: "图文工作台",
      description: design.active ? "退出图文工作台" : designConflict ? "请先退出其他模式" : "用文字新建或修改设计",
    }] : []),
    ...(!props.compact && !props.restrictedHost ? workshopActions.map(action => ({
      ...action, kind: "workshop-action" as const, id: `workshop:${action.id}`, pluginId: action.id,
    })) : []),
    ...(props.onSendOffice && !props.restrictedHost ? officePluginKinds.map(id => ({ kind: "office-plugin" as const, id, label: t(`composer.office_${id}`), description: t(`composer.office_${id}_description`) })) : []),
    ...composerExtensions.map((extension) => ({
      kind: "extension" as const,
      id: `extension:${extension.id ?? extension.serverName ?? extension.name}`,
      label: desktopPlugins.development && extension.id === "jugglegame" ? t("navigation.jugglegame") : extension.name,
      description: extension.description,
      extension,
    })),
    ...importedPlugins.flatMap((plugin) => plugin.files.map((file) => ({
      kind: "plugin-file" as const,
      id: `plugin-file:${plugin.pluginId}:${file.configObjectId}:${file.path}`,
      label: file.title,
      description: [plugin.name, formatPluginObjectType(file.objectType)].filter(Boolean).join(" · "),
      file,
    }))),
  ];
  const plusMenuMcpEntries: PlusMenuEntry[] = activeMcpItems.map(({ entry, status }) => ({
    kind: "mcp" as const,
    id: `mcp:${entry.id ?? entry.name}`,
    label: entry.name,
    description: entry.workspaceEnabled === false
      ? t("connect.workspace_disabled_here")
      : connectorReadiness(entry.config, mcpStatuses[entry.id ?? entry.name]).hint ?? connectorReadiness(entry.config, mcpStatuses[entry.id ?? entry.name]).label,
    entry,
    status,
  }));
  if (props.onOpenSettings) {
    plusMenuMcpEntries.push({
      kind: "mcp-management",
      id: "mcp-management",
      label: t("composer.plus_menu_manage_connectors"),
      description: "",
    });
  }
  const plusMenuEntries = [...plusMenuAddEntries, ...plusMenuPluginEntries, ...plusMenuMcpEntries];

  useEffect(() => {
    setSlashOpen(slashOpenNext);
    if (slashOpenNext) {
      setPlusMenuOpen(false);
    }
    setMenuIndex(0);
  }, [slashOpenNext, slashQuery]);

  useEffect(() => {
    setMentionOpen(mentionOpenNext);
    setMenuIndex(0);
  }, [mentionOpenNext, mentionQuery]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    if (props.restrictedHost) return;
    void props.onRefreshImageGenerationModels();
    void props.onRefreshVideoGenerationModels();
    void props.listAgents().then(setAgents).catch(() => setAgents([]));
  }, [plusMenuOpen, props.restrictedHost, props.listAgents, props.onRefreshImageGenerationModels, props.onRefreshVideoGenerationModels]);

  useEffect(() => {
    let cancelled = false;
    void props.listAgents().then((next) => {
      if (!cancelled) setAgents(next);
    }).catch(() => {
      if (!cancelled) setAgents([]);
    });
    return () => {
      cancelled = true;
    };
  }, [props.listAgents]);

  useEffect(() => {
    setSkills(props.skills ?? []);
  }, [props.skills]);

  useEffect(() => {
    setMcpServers(props.mcpServers ?? []);
    setMcpStatuses(props.mcpStatuses ?? {});
  }, [props.mcpServers, props.mcpStatuses]);

  useEffect(() => {
    setImportedPlugins(props.importedPlugins ?? []);
  }, [props.importedPlugins]);

  useEffect(() => {
    listCommandsRef.current = props.listCommands;
  }, [props.listCommands]);

  useEffect(() => {
    listSkillsRef.current = props.listSkills;
  }, [props.listSkills]);

  useEffect(() => {
    listMcpRef.current = props.listMcp;
  }, [props.listMcp]);

  useEffect(() => {
    listImportedPluginsRef.current = props.listImportedPlugins;
  }, [props.listImportedPlugins]);

  useEffect(() => {
    setPlusMenuIndex(0);
  }, [plusMenuOpen]);

  useEffect(() => {
    plusItemRefs.current.length = plusMenuEntries.length;
    const target = plusItemRefs.current[plusMenuIndex];
    target?.scrollIntoView({ block: "nearest" });
  }, [plusMenuIndex, plusMenuEntries.length]);

  useEffect(() => {
    commandsLoadVersionRef.current += 1;
    commandsCacheRef.current = null;
    commandsRequestRef.current = null;
  }, [props.listCommands]);

  const loadCommands = useCallback(() => {
    if (commandsCacheRef.current !== null) {
      return Promise.resolve(commandsCacheRef.current);
    }
    if (commandsRequestRef.current) {
      return commandsRequestRef.current;
    }
    const version = commandsLoadVersionRef.current;
    const request = listCommandsRef.current().then((next) => {
      if (commandsLoadVersionRef.current === version) {
        commandsCacheRef.current = next;
      }
      return next;
    }).finally(() => {
      if (commandsLoadVersionRef.current === version) {
        commandsRequestRef.current = null;
      }
    });
    commandsRequestRef.current = request;
    return request;
  }, []);

  const loadSkills = useCallback(() => {
    if (skillsRequestRef.current) return skillsRequestRef.current;
    const listSkills = listSkillsRef.current;
    if (!listSkills) return Promise.resolve([]);
    const request = listSkills().finally(() => {
      if (skillsRequestRef.current === request) skillsRequestRef.current = null;
    });
    skillsRequestRef.current = request;
    return request;
  }, []);

  useEffect(() => {
    const refresh = () => setExtensionStateVersion((value) => value + 1);
    window.addEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener(JUGGLEWORK_EXTENSION_STATE_CHANGED, refresh);
      window.removeEventListener("storage", refresh);
    };
  }, []);

  useEffect(() => {
    if (!slashOpen) return;
    let cancelled = false;
    const cached = commandsCacheRef.current;
    if (cached !== null) {
      setCommands(cached);
      setCommandsLoading(false);
      setCommandsLoaded(true);
      return () => {
        cancelled = true;
      };
    }
    setCommandsLoading(true);
    void loadCommands()
      .then((next) => {
        if (!cancelled) {
          setCommands(next);
          setCommandsLoaded(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCommands([]);
          setCommandsLoaded(true);
        }
      })
      .finally(() => {
        if (!cancelled) setCommandsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slashOpen, loadCommands]);

  const docsTenantId = useCloudDocsTenantId(!props.isRemoteWorkspace && !props.isSandboxWorkspace);
  /** 复用就绪页面或后台产品页，失败只影响云文档分组。 */
  const requestDocs = async (op: "search" | "read", params: Record<string, unknown>) => {
    const bridge = window.__JUGGLEWORK_ELECTRON__?.cloudDocs;
    if (!bridge || !docsTenantId) throw new Error("cloud_docs.no_access");
    const result = await withProductView(bridge, docsTenantId, instanceId => bridge.api({ instanceId, requestId: crypto.randomUUID(), op, params }));
    if (result.status !== 200) throw new Error(result.status === 403 || result.status === 404 ? "cloud_docs.no_access" : "cloud_docs.search_error");
    return result.body as { title?: string; items?: Array<{ workspaceId: string; docId: string; title: string; scope?: string }> };
  };
  useEffect(() => {
    if (!docsTenantId) return;
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId: string; reference: CloudDocReference }>).detail;
      if (detail.sessionId !== props.sessionId || detail.reference.tenantId !== docsTenantId) return;
      editorRef.current?.insertCloudDocReference(detail.reference);
    };
    window.addEventListener("jugglework:cloud-doc-reference", receive);
    return () => window.removeEventListener("jugglework:cloud-doc-reference", receive);
  }, [docsTenantId, props.sessionId]);
  useEffect(() => {
    setCloudDocItems([]);
    setCloudDocSearchState(null);
    if (!mentionOpen || !mentionQuery.trim() || !docsTenantId) return;
    let cancelled = false;
    setCloudDocSearchState("loading");
    const timer = setTimeout(() => {
      void requestDocs("search", { q: mentionQuery.trim(), limit: 8 }).then(body => {
        if (cancelled) return;
        const items = (body.items ?? []).slice(0, 8).map(item => ({ id: `cloud-doc:${item.workspaceId}/${item.docId}`, kind: "cloud-doc" as const, value: item.docId, label: item.title,
          scope: item.scope, reference: { tenantId: docsTenantId, workspaceId: item.workspaceId, docId: item.docId, title: item.title } }));
        setCloudDocItems(items);
        setCloudDocSearchState(items.length ? null : "empty");
      }).catch(() => { if (!cancelled) setCloudDocSearchState("error"); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mentionOpen, mentionQuery, docsTenantId]);
  /** 选中的云文档走原子节点；其他提及沿用原有行为。 */
  const selectMention = (item: MentionItem) => {
    if (item.kind === "cloud-doc") {
      if (item.reference) editorRef.current?.insertCloudDocReference(item.reference, { mention: true });
    } else props.onInsertMention(item.kind, item.value);
    setMentionOpen(false);
  };

  useEffect(() => {
    if (props.restrictedHost || !mentionOpen) return;
    let cancelled = false;
    void Promise.all([props.listAgents(), props.searchFiles(mentionQuery), listRunningAppsForMention()]).then(([agentList, files, apps]) => {
      if (cancelled) return;
      const recent = props.recentFiles.slice(0, 8);
      const next: MentionItem[] = [
        ...agentList.map((agent) => ({ id: `agent:${agent.name}`, kind: "agent" as const, value: agent.name, label: agent.name })),
        ...recent.map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
        // Running macOS apps (Computer Use targets). Listed after recent files
        // so an empty "@" stays file-first; fuzzy search surfaces them as the
        // user types (e.g. "@mus" → Music).
        ...apps.map((appName) => ({ id: `app:${appName}`, kind: "app" as const, value: appName, label: appName })),
        ...files.filter((file) => !recent.includes(file)).map((file) => ({ id: `file:${file}`, kind: "file" as const, value: file, label: file })),
      ];
      setMentionItems(next);
    }).catch(() => {
      if (!cancelled) setMentionItems([]);
    });
    return () => {
      cancelled = true;
    };
  }, [mentionOpen, mentionQuery, props.restrictedHost, props.listAgents, props.recentFiles, props.searchFiles]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (plusMenuRef.current?.contains(target)) return;
      if (plusMenuPopupRef.current?.contains(target)) return;
      setPlusMenuOpen(false);
    };
    window.addEventListener("mousedown", handlePointerDown);
    return () => {
      window.removeEventListener("mousedown", handlePointerDown);
    };
  }, [plusMenuOpen]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const listImportedPlugins = listImportedPluginsRef.current;
    if (listImportedPlugins) {
      let cancelled = false;
      void listImportedPlugins()
        .then((next) => {
          if (!cancelled) setImportedPlugins(next);
        })
        .catch(() => {
          if (!cancelled) setImportedPlugins([]);
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [plusMenuOpen]);

  useEffect(() => {
    if (slashOpen) {
      let cancelled = false;
      setSkillsLoading(true);
      void loadSkills()
        .then((next) => {
          if (!cancelled) setSkills(next);
        })
        .catch(() => {
          if (!cancelled) setSkills([]);
        })
        .finally(() => {
          if (!cancelled) setSkillsLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [loadSkills, slashOpen]);

  useEffect(() => {
    if (!plusMenuOpen) return;
    const listMcp = listMcpRef.current;
    if (listMcp) {
      let cancelled = false;
      setMcpLoading(true);
      void listMcp()
        .then((next) => {
          if (cancelled) return;
          setMcpServers(next.servers);
          setMcpStatuses(next.statuses);
        })
        .catch(() => {
          if (cancelled) return;
          // Keep known installed rows visible, but never reuse stale readiness.
          setMcpStatuses({});
        })
        .finally(() => {
          if (!cancelled) setMcpLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }
    return undefined;
  }, [plusMenuOpen]);

  const toolCommandItems = commands.filter((command) => (!command.source || command.source === "command") &&
    (!persistentAvailable || persistentCommand("/" + command.name) === null));
  if (persistentAvailable) {
    // One visible command, with /goal as a searchable compatibility alias.
    const name = slashQuery && "goal".startsWith(slashQuery.toLowerCase()) ? "goal" : "persistent";
    toolCommandItems.push({ id: "builtin:persistent", name, description: t("goal.persistent") });
  }
  const toolSkillItems = commands.filter((command) => command.source === "skill");
  const localCommandSkillNames = new Set(toolSkillItems.map((command) => command.name));
  const skillMenuItems: SkillCard[] = [
    ...toolSkillItems.map((command) => ({
      name: command.name,
      path: `command://${command.id}`,
      description: command.description,
      origin: "local" as const,
    })),
    ...skills.filter((skill) =>
      skill.origin === "jugglework-connect" || !localCommandSkillNames.has(skill.name)
    ),
  ];
  const slashSkillItems = useMemo<ComposerSlashCommandOption[]>(() => [
    ...skillMenuItems.map((skill) => ({
      id: `skill:${skill.origin ?? "local"}:${skill.path || skill.name}`,
      name: skillMenuSlashCommandName(skill),
      description: skill.description,
      source: "skill" as const,
      origin: skill.origin,
      marketplaceName: skill.marketplaceName,
      pluginName: skill.pluginName,
      connectCapabilityName: skill.connectCapabilityName,
      skill,
    })),
    ...connectSkillSlashCommandOptions(skills).filter((candidate) =>
      !skillMenuItems.some((skill) => skill.name === candidate.skill?.name && skill.origin === candidate.skill?.origin)
    ),
  ], [skillMenuItems, skills]);
  const filterSlashItems = useCallback((items: ComposerSlashCommandOption[]) => {
    if (!slashQuery) return items;
    return fuzzysort.go(slashQuery, items, { keys: ["name", "description"], limit: 40 }).map((entry) => entry.obj);
  }, [slashQuery]);
  const slashCommandFiltered = useMemo(
    () => slashOpen ? filterSlashItems(toolCommandItems) : [],
    [filterSlashItems, slashOpen, toolCommandItems],
  );
  const slashSkillFiltered = useMemo(
    () => slashOpen ? filterSlashItems(slashSkillItems) : [],
    [filterSlashItems, slashOpen, slashSkillItems],
  );
  const slashFiltered = useMemo(
    () => [...slashCommandFiltered, ...slashSkillFiltered],
    [slashCommandFiltered, slashSkillFiltered],
  );
  const regularMentions = useMemo(() => {
    if (props.restrictedHost || !mentionOpen) return [];
    if (!mentionQuery) return mentionItems.slice(0, 8);
    return fuzzysort.go(mentionQuery, mentionItems, { keys: ["label"], limit: 8 }).map((entry) => entry.obj);
  }, [props.restrictedHost, mentionItems, mentionOpen, mentionQuery]);
  const mentionFiltered = [...regularMentions, ...cloudDocItems];
  const activeMenu = slashOpen ? "slash" : mentionOpen ? "mention" : null;
  const activeItems = activeMenu === "slash" ? slashFiltered : activeMenu === "mention" ? mentionFiltered : [];
  const promptSuggestion = !designLocked && !props.disabled && props.draft.length === 0 && !props.attachments.length &&
    !Object.keys(props.mentions).length && !props.pastedText.length && !props.officeGroups?.length && !props.queuedCount
    ? props.promptSuggestion || null : null;

  useEffect(() => {
    if (!activeItems.length) {
      setMenuIndex(0);
      return;
    }
    setMenuIndex((current) => Math.max(0, Math.min(current, activeItems.length - 1)));
  }, [activeItems.length]);

  useEffect(() => {
    menuItemRefs.current.length = activeItems.length;
    const target = menuItemRefs.current[menuIndex];
    target?.scrollIntoView({ block: "nearest" });
  }, [menuIndex, activeItems.length]);

  const applyCommandSelection = (command: ComposerSlashCommandOption, options?: { replaceSkillDraft?: boolean }) => {
    if (command.id === "builtin:persistent" && persistentAvailable) {
      props.onDraftChange("");
      props.onPersistentChange?.(props.persistent ?? { minutes: 60 });
      setSlashOpen(false);
      return;
    }
    if (command.origin === "jugglework-connect" && command.connectCapabilityName) {
      const prompt = t("composer.connect_command_prompt", {
        name: command.name,
        marketplace: command.marketplaceName ?? "assigned",
        capability: command.connectCapabilityName,
      });
      const separator = props.draft.length > 0 && !/\s$/.test(props.draft) ? " " : "";
      props.onDraftChange(options?.replaceSkillDraft ? prompt : `${props.draft}${separator}${prompt}`);
      setSlashOpen(false);
      setPlusMenuOpen(false);
      return;
    }
    if (command.skill) {
      applySkillSelection(command.skill, options);
      return;
    }
    if (command.source === "skill") {
      applySkillSelection(command.name, options);
      return;
    }
    props.onDraftChange(`/${command.name} `);
    setSlashOpen(false);
    setPlusMenuOpen(false);
  };

  /**
   * 把一项能力作为 tag 插入草稿，并登记它送给模型时要展开成什么
   *
   * TIPS: 草稿里只留紧凑 token，展开文案交给 session-surface 的 buildDraft。
   * 过去云端能力是直接把整段指令散文写进输入框，用户看到的是一堆半截文本。
   * @param kind 能力种类
   * @param name 能力名称，即 tag 内显示的文本
   * @param prompt 送给模型的完整表述
   * @param options replaceSkillDraft 表示替换整段草稿（斜杠命令补全路径）
   */
  const insertCapabilityTag = (
    kind: ComposerCapabilityKind,
    name: string,
    prompt: string | null,
    options?: { replaceSkillDraft?: boolean },
  ) => {
    if (prompt !== null) {
      const displayName = localizedCapabilityLabel(kind, name)
        ?? (kind === "skill" && name === "workflow-creator" ? "生成工作流" : undefined);
      props.onRegisterCapability?.({ kind, name, prompt, ...(displayName ? { displayName } : {}) });
    }
    const token = composerCapabilityToken(kind, name);
    const switching = token !== hyperFramesToken && (hyperFramesSelected || tagged);
    if (switching) setHyperFramesSelection(null);
    if (options?.replaceSkillDraft) {
      props.onDraftChange(`${token} `);
    } else if (switching && tagged) {
      props.onDraftChange(props.draft.replace(hyperFramesToken, () => token).replaceAll(hyperFramesToken, ""));
    } else {
      const editor = editorRef.current;
      if (editor) {
        editor.insertSkillAtSelection(name, kind);
      } else {
        const separator = props.draft.length > 0 && !/\s$/.test(props.draft) ? " " : "";
        props.onDraftChange(`${props.draft}${separator}${token} `);
      }
    }
    setSlashOpen(false);
    setPlusMenuOpen(false);
  };

  const applySkillSelection = (input: string | SkillCard, options?: { replaceSkillDraft?: boolean }) => {
    const skill = typeof input === "string"
      ? { name: input, path: "", origin: "local" as const }
      : input;
    if (skill.origin === "jugglework-connect") {
      // 未安装的技能要先经 Cloud MCP 取回内容，细节放进括号，整句仍可折叠成 tag。
      insertCapabilityTag(
        "cloud-skill",
        skill.name,
        buildCapabilityInstruction(
          "cloud-skill",
          skill.name,
          `find it with jugglework-cloud_search_capabilities in the ${skill.marketplaceName ?? "assigned"} marketplace, `
          + `then call jugglework-cloud_execute_capability with the exact capability name ${skill.connectCapabilityName ?? skill.name}`,
        ),
        options,
      );
      return;
    }
    insertCapabilityTag("skill", skill.name, buildCapabilityInstruction("skill", skill.name), options);
  };

  const applyPluginFileSelection = (file: CloudImportedPluginFile) => {
    const commandName = pluginSlashCommandName(file);
    if (commandName) {
      if (file.objectType === "skill") applySkillSelection(commandName);
      else applyCommandSelection({
        id: `plugin:${file.configObjectId}`,
        name: commandName,
        source: "command",
      });
      return;
    }
    props.onInsertMention("file", file.path);
    setPlusMenuOpen(false);
  };

  const applyExtensionSelection = (entry: McpDirectoryInfo) => {
    if (entry.id === "web-clone") {
      // The visible plugin hands off to a local skill, never Cloud MCP.
      applySkillSelection("web-clone");
      return;
    }
    // TIPS: 目录里的 composerPrompt（如 "Use Computer Use to "）是给草稿起手用的半截文案，
    // 不能直接当指令发送，这里统一改用能力指令模板。
    insertCapabilityTag("extension", entry.name, buildCapabilityInstruction("extension", entry.name));
  };

  /**
   * 选择一个 MCP 服务
   * @param entry MCP 服务条目
   * @param status 归一化后的连接状态，仅 connected 可选
   */
  const applyMcpSelection = (entry: McpServerEntry, status: McpServerStatus) => {
    if (status !== "connected" || entry.workspaceEnabled === false || entry.config.enabled === false) return;
    const selection = resolveMcpCapabilitySelection(entry);
    insertCapabilityTag(selection.kind, entry.name, selection.prompt);
  };

  // Enter/Tab selects directly without going through the disabled menu button.
  const modeBlocked = (entry: PlusMenuEntry) => {
    if (workshopImage && entry.kind === "file") return !!props.attachments.length || props.submissionPreparing || !!workshopChat?.pending;
    if (workshopChat) return entry.kind !== "mcp-management" && !(entry.kind === "workshop-action" && entry.pluginId === workshopChat.id && !props.submissionPreparing);
    if (entry.kind === "design-chat") return !design || design.pending || (!design.active && designConflict);
    if (entry.kind === "workshop-action" && entry.project && (designConflict || props.submissionPreparing)) return true;
    return designLocked && entry.kind !== "mcp-management";
  };

  // 普通函数（非 useCallback）：需要始终读取当前渲染的 fileInput 绑定。
  const activatePlusEntry = (entry: PlusMenuEntry) => {
    if (modeBlocked(entry)) return;
    if (entry.kind === "design-chat") {
      if (!design) return;
      setPlusMenuOpen(false);
      if (design.active) design.exit();
      else design.launch();
      return;
    }
    if (entry.kind === "workshop-action") {
      setPlusMenuOpen(false);
      entry.launch();
      if (entry.project) rootRef.current?.querySelector<HTMLElement>("[contenteditable='true']")?.focus({ preventScroll: true });
      return;
    }
    if (entry.kind === "workshop") {
      if (motionModeConflict) return;
      if (draftOffice || tagged) props.onDraftChange(stripOfficePluginTokens(props.draft).replaceAll(hyperFramesToken, ""));
      setHyperFramesSelection(null);
      setMotionSelection({ sessionId: props.sessionId, auto: true });
      setWorkshopExpanded(current => !current);
      setPlusMenuIndex(plusMenuAddEntries.length);
      return;
    }
    if (entry.kind === "mcp-management") {
      setPlusMenuOpen(false);
      props.onOpenSettings?.();
      return;
    }
    if (entry.kind === "file") {
      if (!props.attachmentsEnabled) {
        toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
        return;
      }
      setPlusMenuOpen(false);
      fileInput?.click();
      return;
    }
    if (entry.kind === "office-plugin") {
      if (officeConflict || !props.onSendOffice) return;
      setPlusMenuOpen(false);
      setMotionSelection(null);
      const name = officePluginTokenName(entry.id);
      if (!activeOffice) insertCapabilityTag("extension", name, null);
      else if (activeOffice === entry.id) props.onDraftChange(stripOfficePluginTokens(props.draft));
      else props.onDraftChange(props.draft.replace(composerCapabilityToken("extension", officePluginTokenName(activeOffice)), composerCapabilityToken("extension", name)));
      return;
    }
    if (entry.kind === "sketch") {
      if (!props.attachmentsEnabled) {
        toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
        return;
      }
      setPlusMenuOpen(false);
      setSketchOpen(true);
      return;
    }
    if (entry.kind === "image-generation") {
      if (props.imageGenerationLoading || props.imageGenerationModels.length === 0) return;
      setPlusMenuOpen(false);
      exitHyperFrames();
      props.onEnableImageGeneration();
      return;
    }
    if (entry.kind === "video-generation") {
      if (props.videoGenerationLoading || props.videoGenerationModels.length === 0) return;
      setPlusMenuOpen(false);
      exitHyperFrames();
      props.onEnableVideoGeneration();
      return;
    }
    if (entry.kind === "agent") {
      if (props.busy) return;
      props.onSelectAgent(entry.name);
      setPlusMenuOpen(false);
      return;
    }
    if (entry.kind === "motion-chat") {
      if (!motionAvailable || motionModeConflict) return;
      setPlusMenuOpen(false);
      if (draftOffice || tagged) props.onDraftChange(stripOfficePluginTokens(props.draft).replaceAll(hyperFramesToken, ""));
      setHyperFramesSelection(null);
      setMotionSelection((current) => current?.sessionId === props.sessionId && !current.auto ? null : { sessionId: props.sessionId });
      return;
    }
    if (entry.kind === "extension") {
      applyExtensionSelection(entry.extension);
      return;
    }
    if (entry.kind === "hyperframes") {
      if (!showHyperFrames) return;
      setPlusMenuOpen(false);
      setMotionSelection(null);
      if (hyperFramesSelected) {
        exitHyperFrames();
        return;
      }
      if (motionModeConflict) { toast.info(t("composer.hyperframes_text_only")); return; }
      setHyperFramesSelection({ sessionId: props.sessionId });
      if (draftOffice) props.onDraftChange(props.draft.replace(composerCapabilityToken("extension", officePluginTokenName(draftOffice)), hyperFramesToken));
      else if (!tagged) insertCapabilityTag("extension", "HyperFrames", null);
      return;
    }
    if (entry.kind === "plugin-file") {
      applyPluginFileSelection(entry.file);
      return;
    }
    applyMcpSelection(entry.entry, entry.status);
  };

  const acceptActiveItem = () => {
    if (!activeItems.length) return false;
    if (activeMenu === "slash") {
      const command = slashFiltered[menuIndex];
      if (!command) return false;
      applyCommandSelection(command, { replaceSkillDraft: true });
      return true;
    }
    if (activeMenu === "mention") {
      const item = mentionFiltered[menuIndex];
      if (!item) return false;
      selectMention(item);
      return true;
    }
    return false;
  };

  // Focus requests are scoped to one session and remain pending until that
  // composer's editor is mounted and editable. This avoids the old global
  // broadcast behavior where every mounted split/retained composer focused
  // itself and fixed-delay retries could steal focus from newer user input.
  useEffect(() => {
    const handleFocus = () => {
      const request = getPendingComposerFocusRequest();
      if (!request || request.sessionId !== props.sessionId) return;
      if (!props.focusEligible || props.disabled) return;
      const root = rootRef.current;
      if (!root) return;
      const editable = root.querySelector<HTMLElement>("[contenteditable='true']");
      if (!editable || !editable.isConnected || editable.getClientRects().length === 0) return;
      editable.focus({ preventScroll: true });
      if (document.activeElement === editable) {
        completeComposerFocusRequest(request.id, props.sessionId);
      }
    };
    window.addEventListener(COMPOSER_FOCUS_REQUEST_EVENT, handleFocus);
    handleFocus();
    return () => window.removeEventListener(COMPOSER_FOCUS_REQUEST_EVENT, handleFocus);
  }, [props.disabled, props.focusEligible, props.sessionId]);

  // Listen for draft flush events. The shell uses these from the browser
  // pagehide/beforeunload cycle so no in-flight draft is lost.
  useEffect(() => {
    const handleFlush = () => {
      // onDraftChange always runs synchronously on every keystroke, so this
      // listener is effectively a hook for the shell to signal "we're about
      // to unmount, commit any debounced state". Re-fire with the current
      // draft so downstream stores can checkpoint it.
      props.onDraftChange(draftRef.current);
    };
    window.addEventListener(FLUSH_PROMPT_EVENT, handleFlush);
    window.addEventListener("beforeunload", handleFlush);
    window.addEventListener("pagehide", handleFlush);
    return () => {
      window.removeEventListener(FLUSH_PROMPT_EVENT, handleFlush);
      window.removeEventListener("beforeunload", handleFlush);
      window.removeEventListener("pagehide", handleFlush);
    };
  }, [props.onDraftChange]);

  const handleKeyDownCapture: React.KeyboardEventHandler<HTMLDivElement> = (event) => {
    if ((event.target as HTMLElement | null)?.closest?.("[data-composer-selection-toolbar]")) return;
    // Leave candidate confirmation, navigation and cancellation to the IME.
    const imeActive =
      imeComposingRef.current ||
      editorRef.current?.isComposing() ||
      (event.nativeEvent as KeyboardEvent).isComposing === true ||
      event.keyCode === 229;
    // Candidate navigation and Escape belong to the IME too.
    if (imeActive) return;
    // Editing shortcuts belong to the input even when a suggestion menu is open.
    if (event.key === "Enter" && (event.shiftKey || event.altKey)) {
      return;
    }
    const anyMenuOpen = plusMenuOpen || Boolean(activeMenu) || props.modelPickerOpen;
    if (!event.defaultPrevented && !anyMenuOpen) {
      if (workshopChat && !props.submissionPreparing && event.key === "Backspace" && !props.draft &&
        (event.target as HTMLElement)?.matches?.("[contenteditable='true']")) {
        event.preventDefault();
        workshopChat.exit();
        return;
      }
      // Tab only belongs to the editable itself, never toolbar controls.
      if (promptSuggestion && event.key === "Tab" && !event.repeat && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
        event.target instanceof HTMLElement && event.target.matches("[contenteditable='true']")) {
        if (editorRef.current?.acceptPromptSuggestion(promptSuggestion, () => props.onAcceptPromptSuggestion?.(promptSuggestion))) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      if (event.key === "Escape" && ((promptSuggestion && editorRef.current?.isEmpty()) || (!props.disabled && props.promptSuggestionPending))) {
        event.preventDefault();
        event.stopPropagation();
        props.onDismissPromptSuggestion?.();
        return;
      }
    }
    // Escape-to-stop remains after menus and suggestion dismissal.
    // First press arms a prompt for 3s; a second press stops the agent.
    if (event.key === "Escape" && props.busy && !anyMenuOpen) {
      event.preventDefault();
      if (escapeArmed) {
        disarmEscape();
        void props.onStop();
      } else {
        setEscapeArmed(true);
        if (escapeTimerRef.current) clearTimeout(escapeTimerRef.current);
        escapeTimerRef.current = setTimeout(() => {
          setEscapeArmed(false);
          escapeTimerRef.current = null;
        }, 3000);
      }
      return;
    }

    if (plusMenuOpen) {
      const total = plusMenuEntries.length;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setPlusMenuIndex((current) => (current + 1) % total);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setPlusMenuIndex((current) => (current - 1 + total) % total);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const entry = plusMenuEntries[plusMenuIndex];
        if (entry) activatePlusEntry(entry);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setPlusMenuOpen(false);
        return;
      }
    }

    // Input history recall (#2012). Only when no menu is consuming the
    // arrow keys and IME composition is not active.
    if (
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      !imeActive &&
      !plusMenuOpen &&
      (!activeMenu || !activeItems.length)
    ) {
      const history = props.inputHistory ?? [];
      const position = historyPosRef.current;
      if (event.key === "ArrowUp") {
        const startRecall = position === null && props.draft.trim() === "" && history.length > 0;
        const continueRecall = position !== null && position > 0;
        if (startRecall || continueRecall) {
          const nextPos = position === null ? history.length - 1 : position - 1;
          if (position === null) historyStashRef.current = props.draft;
          historyPosRef.current = nextPos;
          historyExpectedRef.current = history[nextPos];
          event.preventDefault();
          props.onDraftChange(history[nextPos]);
          return;
        }
      } else if (position !== null) {
        event.preventDefault();
        const nextPos = position + 1;
        if (nextPos >= history.length) {
          historyPosRef.current = null;
          historyExpectedRef.current = null;
          props.onDraftChange(historyStashRef.current);
        } else {
          historyPosRef.current = nextPos;
          historyExpectedRef.current = history[nextPos];
          props.onDraftChange(history[nextPos]);
        }
        return;
      }
    }

    if (activeMenu && event.key === "Escape") {
      event.preventDefault();
      setSlashOpen(false);
      setMentionOpen(false);
      return;
    }
    if (!activeMenu || !activeItems.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setMenuIndex((current) => (current + 1) % activeItems.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setMenuIndex((current) => (current - 1 + activeItems.length) % activeItems.length);
      return;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      void acceptActiveItem();
      return;
    }
  };

  const addAttachments = async (inputFiles: File[]) => {
    if (!inputFiles.length) return false;
    if (!props.attachmentsEnabled) {
      toast.warning(props.attachmentsDisabledReason ?? t("composer.attachments_unavailable"));
      return false;
    }

    if (workshopChat) {
      if (!workshopImage) { toast.warning(t("composer.workshop_text_only")); return false; }
      if (attaching.current || props.submissionPreparing || workshopChat.pending) return false;
      if (inputFiles.length !== 1 || props.attachments.length) { toast.warning(t("composer.workshop_image_limits")); return false; }
      const scope = attachmentScope.current;
      attaching.current = true;
      setCheckingReference(true);
      try {
        const file = inputFiles[0];
        const snapshot = await snapshotWorkshopImage(file);
        const current = attachmentContext.current;
        if (scope !== attachmentScope.current || current.attachments.length || current.submissionPreparing || !current.attachmentsEnabled) return false;
        current.onAttachFiles([new File([snapshot], file.name, { type: snapshot.type })]);
        return true;
      } catch {
        if (scope === attachmentScope.current) toast.warning(t("composer.workshop_image_limits"));
        return false;
      } finally { attaching.current = false; setCheckingReference(false); }
    }
    // The chat compressor may convert reference formats or silently shrink artwork.
    // Keep the originals and let image mode show any validation error on the draft.
    if (props.imageGeneration?.sessionImageJobs) {
      props.onAttachFiles(inputFiles);
      return true;
    }
    const accepted: File[] = [];
    const oversize: string[] = [];

    for (const original of inputFiles) {
      const processed = original.type.startsWith("image/") ? await compressImageFile(original) : original;
      rememberWorkshopOriginal(processed, original);
      if (processed.size > MAX_ATTACHMENT_BYTES) {
        oversize.push(processed.name || original.name);
        continue;
      }
      accepted.push(processed);
    }

    if (accepted.length) {
      props.onAttachFiles(accepted);
    }

    if (oversize.length) {
      toast.warning(
        oversize.length === 1
          ? t("composer.file_exceeds_limit", { name: oversize[0] })
          : `${oversize.length} files exceed the 8MB limit.`,
      );
    }
    return accepted.length === inputFiles.length;
  };

  const panelRoundedClass =
    mentionOpen
      ? "rounded-t-[18px] border-t-transparent"
      : "";

  const renderPlusMenu = () => {
    if (!plusMenuOpen) return null;
    const groups = [
      { id: "add", label: t("composer.plus_menu_section_add"), entries: plusMenuAddEntries },
      { id: "plugins", label: t("composer.plus_menu_section_plugins"), entries: plusMenuPluginEntries },
      { id: "mcp", label: t("composer.plus_menu_section_mcp"), entries: plusMenuMcpEntries },
    ];
    let flatIndex = 0;

    return (
      <div
        ref={plusMenuPopupRef}
        className="absolute bottom-[calc(100%+8px)] left-[-1px] right-[-1px] z-40 overflow-hidden rounded-[22px] border border-dls-border bg-dls-surface shadow-[var(--dls-shell-shadow)]"
      >
        <div
          role="menu"
          aria-label={t("composer.plus_label")}
          className="subtle-scrollbar max-h-[min(30rem,calc(100vh-12rem))] overflow-x-hidden overflow-y-auto p-1"
          onMouseDown={(event) => event.preventDefault()}
        >
          {groups.map((group, groupIndex) => (
            <section key={group.id} className={groupIndex > 0 ? "mt-1" : undefined}>
              <div className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-gray-9">
                {group.label}
              </div>
              <div className="grid gap-0">
                {group.entries.map((entry) => {
                  const index = flatIndex++;
                  const attachmentAction = entry.kind === "file" || entry.kind === "sketch";
                  const unavailableMcp = entry.kind === "mcp" && (entry.status !== "connected" || entry.entry.workspaceEnabled === false);
                  const disabled = unavailableMcp || modeBlocked(entry) || (
                    entry.kind === "image-generation" || entry.kind === "video-generation"
                      ? false
                      : attachmentAction
                        ? !props.attachmentsEnabled
                        : entry.kind === "motion-chat" ? motionModeConflict
                           : entry.kind === "office-plugin" ? officeConflict : entry.kind === "agent" && props.busy
                  );
                  const selected = entry.kind === "workshop-action" ? entry.project === true && workshopChat?.id === entry.pluginId
                    : entry.kind === "design-chat" ? Boolean(design?.active) : entry.kind === "agent"
                    ? entry.name === null ? !props.selectedAgent : props.selectedAgent === entry.name
                    : entry.kind === "image-generation"
                      ? Boolean(props.imageGeneration)
                       : entry.kind === "video-generation"
                         ? Boolean(props.videoGeneration)
                           : entry.kind === "office-plugin" ? activeOffice === entry.id
                             : entry.kind === "hyperframes" ? hyperFramesSelected : entry.kind === "workshop" ? Boolean(activeMotionSelection?.auto) : entry.kind === "motion-chat" && Boolean(activeMotionSelection && !activeMotionSelection.auto);
                  const isToggle = entry.kind === "design-chat" || entry.kind === "motion-chat" || entry.kind === "office-plugin" || entry.kind === "hyperframes";
                  const disabledTitle = workshopChat && modeBlocked(entry) ? t("composer.workshop_exit", { name: workshopChat.label })
                    : designLocked && modeBlocked(entry) ? "请先退出图文工作台"
                    : entry.kind === "workshop-action" && disabled ? t("composer.workshop_text_only")
                    : attachmentAction && disabled
                    ? props.attachmentsDisabledReason ?? t("composer.attachments_unavailable")
                    : entry.kind === "mcp" && disabled
                      ? entry.description
                      : undefined;
                  return (
                    <button
                      key={entry.id}
                      ref={(element) => {
                        plusItemRefs.current[index] = element;
                      }}
                      type="button"
                      role={isToggle ? "menuitemcheckbox" : "menuitem"}
                      aria-checked={isToggle ? selected : undefined}
                      disabled={disabled}
                      aria-expanded={entry.kind === "workshop" ? workshopExpanded : undefined}
                      style={combinedWorkshop && (entry.kind === "motion-chat" || entry.kind === "hyperframes") ? { paddingLeft: 28 } : undefined}
                      title={disabledTitle ?? entry.description}
                      className={`flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-[13px] px-1.5 py-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-gray-7 ${selected || plusMenuIndex === index ? "bg-gray-3 text-gray-12" : "text-gray-11 hover:bg-gray-2/80"} ${disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
                      onMouseEnter={() => setPlusMenuIndex(index)}
                      onClick={() => activatePlusEntry(entry)}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-gray-10">
                        {entry.kind === "file" ? <Paperclip size={18} strokeWidth={1.8} /> : null}
                         {entry.kind === "design-chat" ? desktopPluginLogo('juggledesign','size-5') : null}
                          {entry.kind === "workshop-action" ? desktopPluginLogo(entry.pluginId,'size-5') ?? <Blocks className="size-5" /> : null}
                         {entry.kind === "office-plugin" ? <OfficePluginIcon kind={entry.id} size={18} /> : null}
                        {entry.kind === "sketch" ? <PenLine size={18} strokeWidth={1.8} /> : null}
                        {entry.kind === "image-generation" ? <ImagePlus size={18} strokeWidth={1.8} /> : null}
                         {entry.kind === "video-generation" ? <SquarePlay size={18} strokeWidth={1.8} /> : null}
                          {entry.kind === "workshop" || entry.kind === "motion-chat" ? <JuggleMotionRailIcon active={selected} className="size-[18px]" /> : null}
                         {entry.kind === "hyperframes" ? <HyperFramesIcon className="size-5" /> : null}
                        {entry.kind === "agent" ? plusMenuAgentIcon(entry.name) : null}

                         {entry.kind === "extension" ? extensionIcon(entry.extension) : null}
                        {entry.kind === "plugin-file" ? <FileText size={18} strokeWidth={1.8} /> : null}
                        {entry.kind === "mcp" || entry.kind === "mcp-management" ? <Plug size={18} strokeWidth={1.8} /> : null}
                      </span>
                      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span className="shrink-0 text-[13px] font-medium text-gray-12">{entry.label}</span>
                        <span className="min-w-0 truncate text-[13px] text-gray-9">{entry.description}</span>
                      </span>
                      {selected ? <Check size={16} className="shrink-0 text-gray-10" /> : null}
                      {entry.kind === "mcp" ? (
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${mcpStatusBadgeClass(entry.status)}`}>
                          {entry.entry.workspaceEnabled === false ? t("connect.workspace_disabled_here") : connectorReadiness(entry.entry.config, mcpStatuses[entry.entry.id ?? entry.entry.name]).label}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {group.entries.every((entry) => entry.kind === "mcp-management") ? (
                  <div className="px-2.5 py-1.5 text-[13px] text-gray-9">
                    {group.id === "mcp" && mcpLoading
                      ? t("composer.plus_menu_loading_mcp")
                      : group.id === "mcp"
                        ? t("composer.plus_menu_no_mcp")
                        : t("composer.plus_menu_no_plugins")}
                  </div>
                ) : null}
              </div>
            </section>
          ))}
        </div>
      </div>
    );
  };

  const renderSlashMenu = () => {
    if (!slashOpen) return null;
    const groups = [
      { id: "commands", label: t("composer.slash_section_commands"), entries: slashCommandFiltered },
      { id: "skills", label: t("composer.slash_section_skills"), entries: slashSkillFiltered },
    ].filter((group) => group.entries.length > 0);
    let flatIndex = 0;
    return (
      <div className="absolute bottom-[calc(100%+8px)] left-[-1px] right-[-1px] z-30 overflow-hidden rounded-[22px] border border-dls-border bg-dls-surface shadow-[var(--dls-shell-shadow)]">
        <div
          role="menu"
          aria-label={t("composer.slash_menu_label")}
          className="subtle-scrollbar max-h-[min(30rem,calc(100vh-12rem))] overflow-x-hidden overflow-y-auto p-1"
          onMouseDown={(event) => event.preventDefault()}
        >
          {groups.length > 0 ? groups.map((group, groupIndex) => (
            <section key={group.id} className={groupIndex > 0 ? "mt-1" : undefined}>
              <div className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-gray-9">{group.label}</div>
              <div className="grid gap-0">
                {group.entries.map((command) => {
                  const index = flatIndex++;
                  const isSkill = group.id === "skills";
                  const scope = command.skill?.scope === "global"
                    ? t("composer.scope_personal")
                    : command.skill?.scope === "project"
                      ? t("composer.scope_workspace")
                      : command.origin === "jugglework-connect"
                        ? t("composer.source_cloud")
                        : null;
                  return (
                    <button
                      key={command.id}
                      ref={(element) => {
                        menuItemRefs.current[index] = element;
                      }}
                      type="button"
                      role="menuitem"
                      className={`flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-[13px] px-1.5 py-1 text-left outline-none transition-colors hover:bg-gray-2/70 focus-visible:ring-2 focus-visible:ring-gray-7 ${activeMenu === "slash" && slashFiltered[menuIndex]?.id === command.id ? "bg-gray-3 text-gray-12" : "text-gray-11"}`}
                      onMouseEnter={() => setMenuIndex(index)}
                      onMouseDown={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        applyCommandSelection(command, { replaceSkillDraft: true });
                      }}
                      onClick={(event) => {
                        if (event.detail === 0) applyCommandSelection(command, { replaceSkillDraft: true });
                      }}
                    >
                      <span className="flex size-5 shrink-0 items-center justify-center text-gray-10">
                        {slashCommandIcon(command, isSkill)}
                      </span>
                      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span className="shrink-0 text-[13px] font-medium text-gray-12">
                          {slashCommandLabel(command, isSkill)}
                        </span>
                        <span className="min-w-0 truncate text-[13px] text-gray-9">
                          {slashCommandDescription(command, isSkill)}
                        </span>
                      </span>
                      {scope ? <span className="shrink-0 text-[11px] text-gray-9">{scope}</span> : null}
                    </button>
                  );
                })}
              </div>
            </section>
          )) : (
            <div className="px-2.5 py-1.5 text-[13px] text-gray-10">
              {(!commandsLoaded && commandsLoading) || skillsLoading ? t("composer.loading_commands") : t("composer.no_commands")}
            </div>
          )}
        </div>
      </div>
    );
  };

  const renderMentionMenu = () => {
    if (!mentionOpen || (!mentionFiltered.length && !cloudDocSearchState)) return null;
    return (
      <div className="absolute bottom-full left-[-1px] right-[-1px] z-30">
          <div className="overflow-hidden rounded-t-[20px] border border-dls-border border-b-0 bg-dls-surface shadow-[var(--dls-shell-shadow)]">
            <div
              role="presentation"
              className="max-h-64 overflow-y-auto p-2"
              onMouseDown={(event) => event.preventDefault()}
          >
            <div className="grid gap-1">
              {mentionFiltered.map((item, index) => (
                <div key={item.id}>
                {item.kind === "cloud-doc" && index === regularMentions.length && <div className="px-3 py-1 text-xs text-gray-10">{t("cloud_docs.reference_label")}</div>}
                <button
                  key={item.id}
                  ref={(element) => {
                    menuItemRefs.current[index] = element;
                  }}
                  type="button"
                  className={`flex w-full items-start gap-3 rounded-[16px] px-3 py-2.5 text-left transition-colors hover:bg-gray-2/70 ${activeMenu === "mention" && mentionFiltered[menuIndex]?.id === item.id ? "bg-gray-3 text-gray-12" : "text-gray-11"}`}
                  onMouseEnter={() => setMenuIndex(index)}
                  onClick={() => {
                    selectMention(item);
                  }}
                >
                  {item.kind === "agent" ? (
                    <Zap size={14} className="mt-0.5 shrink-0 text-gray-9" />
                  ) : item.kind === "app" ? (
                    <AppWindowMac size={14} className="mt-0.5 shrink-0 text-gray-9" />
                  ) : (
                    <FileText size={14} className="mt-0.5 shrink-0 text-gray-9" />
                  )}
                  <div className="min-w-0">
                    <div className="truncate text-xs font-semibold">@{item.label}</div>
                    <div className="truncate text-xs text-gray-10">
                      {item.kind === "agent"
                        ? t("composer.agent_label")
                        : item.kind === "app"
                          ? t("composer.app_kind")
                          : item.kind === "cloud-doc" ? t(item.scope === "private" ? "cloud_docs.private_scope" : "cloud_docs.organization_scope") : t("composer.file_kind")}
                    </div>
                  </div>
                </button>
                </div>
              ))}
              {cloudDocSearchState && <div className="px-3 py-2 text-xs text-gray-10" role="status">{t("cloud_docs.reference_label")} · {t(`cloud_docs.search_${cloudDocSearchState}`)}</div>}
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className={`sticky bottom-0 ${plusMenuOpen || slashOpen ? "z-50" : "z-20"} ${props.compact ? "bg-transparent p-0" : props.restrictedHost ? "bg-gradient-to-t from-dls-surface via-dls-surface/95 to-transparent px-6 pb-4" : "bg-gradient-to-t from-dls-surface via-dls-surface/95 to-transparent px-4 pb-2 md:px-8"}`}
      style={{ contain: "layout style" }}
      onFocusCapture={props.onFocusCapture}
      onKeyDownCapture={handleKeyDownCapture}
      onCompositionStart={() => {
        imeComposingRef.current = true;
      }}
      onCompositionEnd={() => {
        imeComposingRef.current = false;
      }}
    >
      <div className="max-w-[800px] mx-auto">
        {/* Main composer panel */}
        <div
          className={`relative overflow-visible bg-dls-surface transition-[border-color,box-shadow] ${props.compact ? props.compactJoined ? "rounded-b-[31px] border-0 shadow-none" : "rounded-[31px] border border-dls-border shadow-[0_8px_24px_rgba(15,23,42,0.08)] dark:shadow-[0_10px_28px_rgba(0,0,0,0.26)]" : props.restrictedHost ? "rounded-[24px] border border-dls-border shadow-none" : "rounded-[24px] border border-dls-border shadow-[0_10px_30px_rgba(15,23,42,0.1)] dark:shadow-[0_14px_36px_rgba(0,0,0,0.3)]"} ${panelRoundedClass}`}
        >
          {props.topAccessory ? <div className="relative z-10">{props.topAccessory}</div> : null}

          {renderPlusMenu()}
          {renderMentionMenu()}
          {renderSlashMenu()}

          {/*
            The pasted-text chip used to render twice — once inline inside
            the Lexical editor (via ComposerPastedTextNode) and again as a
            separate rail here above the composer. Keep only the inline
            chip; its pill already shows label + line count, and the user
            removes it with backspace like any other inline token.
          */}

          {dropzoneActive ? (
            <div className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[20px] border-2 border-dashed border-dls-accent bg-[color:color-mix(in_oklab,var(--dls-accent)_10%,transparent)]">
              <div className="rounded-2xl border border-dls-border bg-dls-surface/95 px-5 py-4 text-center backdrop-blur-sm">
                <div className="text-sm font-medium text-dls-text">{t("composer.attach_files")}</div>
                <div className="mt-1 text-xs text-dls-secondary">{t("composer.any_file_type_supported")}</div>
              </div>
            </div>
          ) : null}

          {design?.active && (
            <div className="flex min-w-0 items-center px-4 pt-3">
              <div className={composerCapabilityTagClassName("extension")}>
                {desktopPluginLogo('juggledesign','size-3.5 mr-1')}图文工作台
                <button type="button" aria-label="退出图文工作台" title="退出图文工作台" disabled={design.pending}
                  className="ml-1 rounded-full hover:bg-orange-4" onMouseDown={event => event.preventDefault()}
                  onClick={() => design.exit()}><X size={14} /></button>
              </div>
            </div>
          )}
           {activeMotionSelection ? (
            <div className={cn("flex min-w-0 items-center px-4 pt-3", props.compact && "px-3")}>
              <div className={composerCapabilityTagClassName("extension")}>
                <JuggleMotionRailIcon active={false} className="mr-1 size-4" />
                <span title={t("navigation.jugglemotion")}>{t("navigation.jugglemotion")}{activeMotionSelection.auto
                  ? " · " + t("jugglemotion.auto") + (description ? " → " + t(workshopMode(description) === "animation" ? "jugglemotion.animation" : "jugglemotion.storyboard") : "")
                  : combinedWorkshop ? " · " + t("jugglemotion.storyboard") : ""}</span>
                <button
                  type="button"
                  className="-mr-1 ml-1 inline-flex size-4 items-center justify-center rounded-full hover:bg-orange-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-7"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setMotionSelection(null)}
                  aria-label={t("composer.motion_chat_clear")}
                  title={t("composer.motion_chat_clear")}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          ) : null}

            <div className={props.compact ? "grid h-[62px] grid-cols-[auto_minmax(120px,1fr)_auto] items-center gap-1 px-3" : "px-4 pt-3 pb-2"}>
            {props.selectedAgent?.trim().toLowerCase() === "plan" ? (
              <div className="mb-2 flex min-w-0 items-center" data-testid="composer-plan-mode-control">
                <div className="flex h-8 items-center gap-1.5 rounded-xl bg-gray-3 px-2.5 text-xs font-medium text-gray-11">
                  <Lightbulb size={15} strokeWidth={1.8} />
                  <span>{t("composer.agent_plan_badge")}</span>
                  <button
                    type="button"
                    className="-mr-1 inline-flex size-6 items-center justify-center rounded-lg text-gray-9 transition-colors hover:bg-gray-4 hover:text-gray-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-7"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => props.onSelectAgent(null)}
                    aria-label={t("composer.agent_plan_mode_close")}
                    title={t("composer.agent_plan_mode_close")}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            ) : null}
            {props.persistent ? (
              <div className="mb-2 flex min-w-0 items-center" data-testid="composer-goal-mode-control">
                <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-xl bg-gray-3 px-2.5 text-xs font-medium text-gray-11">
                  <span aria-hidden="true" className="text-lg">∞</span>
                  <span>{t("goal.persistent")}</span>
                  <select aria-label={t("goal.duration")} className="bg-transparent" value={props.persistent.minutes}
                    onChange={(event) => props.onPersistentChange?.({ ...props.persistent!, minutes: Number(event.target.value) })}>
                    {[30, 60, 240, 1440].map((minutes) => <option key={minutes} value={minutes}>{minutes < 60 ? "30 min" : (minutes / 60) + " h"}</option>)}
                  </select>
                  <select aria-label={t("goal.tokens")} className="bg-transparent" value={props.persistent.tokenLimit ?? 0}
                    onChange={(event) => props.onPersistentChange?.({ ...props.persistent!, tokenLimit: Number(event.target.value) || undefined })}>
                    <option value={0}>{t("goal.unlimited")}</option>
                    {[100000, 500000, 1000000].map((limit) => <option key={limit} value={limit}>{limit / 1000}k tokens</option>)}
                  </select>
                  {props.onEditCriteria && (
                    <button type="button" className="rounded-lg px-1 hover:bg-gray-4" onClick={props.onEditCriteria}>
                      {t("goal.criteria_label")}
                    </button>
                  )}
                  <button
                    type="button"
                    className="-mr-1 inline-flex size-6 items-center justify-center rounded-lg text-gray-9 transition-colors hover:bg-gray-4 hover:text-gray-12 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-7"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => props.onPersistentChange?.()}
                    aria-label={t("composer.goal_mode_close")}
                    title={t("composer.goal_mode_close")}
                  >
                    <X size={14} />
                  </button>
                </div>
              </div>
            ) : null}
            {props.imageGeneration ? (
              <ImageGenerationControls
                referenceCount={props.attachments.length}
                models={props.imageGenerationModels}
                value={props.imageGeneration}
                disabled={props.imageGenerationLoading}
                onChange={props.onImageGenerationChange}
                onClose={props.onDisableImageGeneration}
              />
            ) : null}
            {props.imageGeneration && props.imageIssue && !props.imageGenerationLoading ? (
              <div role="status" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-amber-11">
                {t(props.imageIssue)}
                {props.imageIssue === "image.confirm" ? (
                  <button type="button" className="font-medium underline" onClick={() => {
                    if (props.imageGeneration) props.onImageGenerationChange({ ...props.imageGeneration, pendingReferences: [] });
                  }}>{t("image.confirmAll")}</button>
                ) : null}
              </div>
            ) : null}
            {props.imageGeneration?.sessionImageJobs && props.attachments.length > 0 && !props.imageIssue ? (
              <div className="mb-2 text-xs text-gray-10">
                {t("image.order", { count: props.attachments.length, model: props.imageGeneration.modelName })}
              </div>
            ) : null}
            {props.videoGeneration ? (
              <VideoGenerationControls
                models={props.videoGenerationModels}
                value={props.videoGeneration}
                disabled={props.videoGenerationLoading}
                onChange={props.onVideoGenerationChange}
                onClose={props.onDisableVideoGeneration}
              />
            ) : null}

            {/* 附件行：文件独占区域，位于输入框上方，可横向滚动。 */}
            {props.attachments.length > 0 ? (
              <div className={cn("mb-2 flex gap-2 overflow-x-auto pb-1", props.compact && "order-4 col-span-3 w-full")}>
                {props.attachments.map((attachment, index) => (
                  <div
                    key={attachment.id}
                    className="group relative flex shrink-0 items-center"
                    title={attachment.name}
                  >
                    {props.imageGeneration && isImageAttachment(attachment) ? (
                      <div className="mr-1 flex flex-col items-center gap-0.5 text-xs text-gray-11">
                        <span>{t("image.reference")} {index + 1}</span>
                        {props.imageGeneration.pendingReferences?.includes(attachment.id) ? (
                          <button type="button" className="underline" onClick={() => {
                            const mode = props.imageGeneration;
                            if (mode) props.onImageGenerationChange({ ...mode, pendingReferences: mode.pendingReferences?.filter(id => id !== attachment.id) });
                          }}>{t("image.use")}</button>
                        ) : null}
                        {props.attachments.length > 1 ? <div className="flex">
                          {[-1, 1].map(delta => <button key={delta} type="button" className="px-1 disabled:opacity-30"
                            disabled={!props.attachments[index + delta]} aria-label={t(delta < 0 ? "image.left" : "image.right")}
                            onClick={() => props.onMoveReference?.(index, delta)}>{delta < 0 ? "←" : "→"}</button>)}
                        </div> : null}
                      </div>
                    ) : null}
                    {isImageAttachment(attachment) && attachment.previewUrl ? (
                      // TIPS: 图片附件复用会话页的 ImageAttachmentBadge：点击缩略图
                      // 打开灯箱预览（与消息区行为一致），移除按钮由组件内置。
                      // thumbnailClassName 维持输入栏原有 14×14 规格（组件默认 10×10）。
                      <ImageAttachmentBadge
                        src={attachment.previewUrl}
                        alt={attachment.name}
                        thumbnailClassName="h-14 w-14"
                        onRemove={() => props.onRemoveAttachment(attachment.id)}
                      />
                    ) : (
                      <div className="relative flex w-[220px] max-w-[220px] items-center gap-2 rounded-xl border border-border/70 bg-muted/40 py-1.5 pl-2.5 pr-7">
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:text-primary"
                          disabled={openingAttachment || !props.onOpenAttachment}
                          onClick={async () => {
                            setOpeningAttachment(true);
                            try {
                              await props.onOpenAttachment?.(attachment);
                            } finally {
                              setOpeningAttachment(false);
                            }
                          }}
                          aria-label={`${t("file_window.open")} ${attachment.name}`}
                        >
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground">
                            <FileText size={18} />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] font-medium leading-tight text-foreground">
                              {attachment.name}
                            </span>
                            <span className="truncate text-[11px] font-medium uppercase leading-tight text-muted-foreground">
                              {attachmentTypeLabel(attachment.name)}
                            </span>
                          </div>
                        </button>
                        <button
                          type="button"
                          className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          aria-label={`Remove ${attachment.name}`}
                          title="Remove"
                          onClick={() => props.onRemoveAttachment(attachment.id)}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
            {/* Editor */}
            {workshopImage && !!props.attachments.length ? <div role="status" className="mb-1.5 text-xs text-muted-foreground">
              {t("composer.workshop_image_hint")}
            </div> : workshopChat?.editing && <div role="status" className="mb-1.5 text-xs text-muted-foreground">
              {workshopChat.pending ? t("composer.workshop_wait") : workshopChat.feedback || t("composer.workshop_edit_hint")}
            </div>}
            <div className={workshopChat ? "flex min-w-0 items-start gap-1.5" : props.compact ? "order-2 min-w-0" : undefined}>
            {workshopChat && <div className="flex max-w-[45%] flex-col items-start">
              <div className="flex max-w-full items-center gap-1">
              <button type="button" className={cn(composerCapabilityTagClassName("extension"), "min-w-0 max-w-full")}
                aria-label={t("composer.workshop_exit", { name: workshopChat.label })} disabled={props.submissionPreparing}
                onMouseDown={event => event.preventDefault()} onClick={workshopChat.exit}>
                {desktopPluginLogo(workshopChat.id, "mr-1 size-3.5") ?? <Blocks className="mr-1 size-3.5" />}
                <span className="truncate">{workshopChat.label}</span><X className="ms-1 size-3.5 shrink-0" />
              </button>
              {!workshopChat.editing && workshopChat.pickProject && <button type="button" className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                title={t("composer.workshop_open_project")} aria-label={t("composer.workshop_open_project")} disabled={props.submissionPreparing}
                onClick={workshopChat.pickProject}><ProjectFolder className="size-3.5" /></button>}
              </div>
              {!workshopChat.instruction && <span role="alert" className="text-xs text-destructive">{t("desktop_plugins.workshop_needed")}</span>}
            </div>}
            <div className={workshopChat ? "min-w-0 flex-1" : "contents"}>
            <LexicalPromptEditor
              key={props.sessionId}
              officeSessionId={props.sessionId}
              officeGroups={props.officeGroups}
              ref={editorRef}
              value={draftWithoutAttachments}
              promptSuggestion={promptSuggestion}
              mentions={props.mentions}
              pastedText={props.pastedText}
              disabled={props.disabled}
              placeholder={workshopChat ? t(workshopChat.id === "workshop-music" ? "composer.music_placeholder" : workshopImage ? "composer.workshop_image_placeholder" : workshopChat.editing ? "composer.workshop_edit" : "composer.workshop_placeholder") : design?.active ? "描述想创作的作品或要修改的内容…"
                : props.compact && props.compactPlaceholder ? props.compactPlaceholder : props.persistent
                ? t("composer.goal_placeholder")
                : props.videoGeneration
                ? t("composer.video_generation_placeholder")
                : props.imageGeneration
                  ? t(props.attachments.length ? "image.editPrompt" : "composer.image_generation_placeholder")
                  : t("composer.placeholder")}
              onChange={handleEditorDraftChange}
              onUserEdit={props.onUserEdit}
               onSubmit={handleSubmit}
              isComposing={() => imeComposingRef.current}
              onPastePartsChange={props.onPastePartsChange}
              onRemoveAttachment={props.onRemoveAttachment}
              createPastePart={props.createPastePart}
              onPasteCapture={(event) => {
                // TIPS: 必须早于 Lexical 的默认粘贴，避免链接被插入两次。
                const pasted = event.clipboardData?.getData("text/plain")?.trim() ?? "";
                if (docsTenantId && !props.restrictedHost && !event.clipboardData?.files.length && /^https?:\/\/[^\s]+$/.test(pasted)) {
                  let url: URL | null = null;
                  try { url = new URL(pasted); } catch { /* 普通文本按原样粘贴。 */ }
                  const path = url ? /^\/workspace\/([\w-]+)\/([\w-]+)\/?$/.exec(url.pathname) : null;
                  if (url && path) {
                    event.preventDefault();
                    event.stopPropagation();
                    editorRef.current?.insertTextAtSelection(pasted);
                    const targetUrl = url;
                    const sessionId = props.sessionId;
                    void (async () => {
                      try {
                        if (targetUrl.origin !== await configuredCloudDocsOrigin(docsTenantId)) return;
                        const linkTenant = targetUrl.searchParams.get('tenantId');
                        if (!linkTenant || linkTenant !== docsTenantId) {
                          toast.warning(t('cloud_docs.link_other_organization'));
                          return;
                        }
                        const body = await requestDocs("read", { workspaceId: path[1], docId: path[2], mode: "outline" });
                        if (draftScopeRef.current !== sessionId || cloudDocsTenantId() !== docsTenantId) return;
                        editorRef.current?.insertCloudDocReference({ tenantId: docsTenantId, workspaceId: path[1], docId: path[2], title: body.title ?? "" }, { link: pasted });
                      } catch (error) {
                        if (draftScopeRef.current === sessionId) toast.warning(t(error instanceof Error && ["cloud_docs.no_access", "cloud_docs.search_error"].includes(error.message) ? error.message : "cloud_docs.link_unavailable"));
                      }
                    })();
                    return;
                  }
                }
              }}
              onPaste={(event) => {
                // The editor owns textual pastes, including link lists.
                const files = Array.from(event.clipboardData?.files ?? []);
                if (files.length) {
                  event.preventDefault();
                  void addAttachments(files);
                  return;
                }

                const text = event.clipboardData?.getData("text/plain") ?? "";

                // PasteChipPlugin handles text insertion and chip expansion.

                if (
                  text.trim() &&
                  (props.isRemoteWorkspace || props.isSandboxWorkspace) &&
                  /file:\/\/|(^|\s)\/(Users|home|var|etc|opt|tmp|private|Volumes|Applications)\//.test(text)
                ) {
                  const attachedFiles = props.attachments.map((attachment) => attachment.file);
                  toast.warning(t("composer.remote_worker_paste_warning"), {
                    action:
                      props.onUploadInboxFiles && attachedFiles.length > 0
                        ? {
                            label: t("composer.upload_to_shared_folder"),
                            onClick: () => void props.onUploadInboxFiles?.(attachedFiles),
                          }
                        : undefined,
                  });
                  // Intentionally no preventDefault — the notice is advisory,
                  // the paste still goes through the editor.
                }
              }}
              onDragOver={(event) => {
                if (event.dataTransfer?.files?.length || event.dataTransfer?.types?.includes("Files")) {
                  event.preventDefault();
                  if (!dropzoneActive) setDropzoneActive(true);
                }
              }}
              onDragLeave={(event) => {
                const nextTarget = event.relatedTarget;
                if (nextTarget instanceof Node && event.currentTarget.contains(nextTarget)) return;
                setDropzoneActive(false);
              }}
              onDrop={(event) => {
                const files = Array.from(event.dataTransfer?.files ?? []);
                setDropzoneActive(false);
                if (!files.length) return;
                event.preventDefault();
                void addAttachments(files);
              }}
              compact={props.compact}
            />
            </div>
            </div>

            {/* Action row — add menu, model controls, and send */}
            <div className={props.compact ? "contents" : "mt-2 flex items-center gap-1"}>
              <div className={cn("flex min-w-0 flex-1 flex-wrap items-center gap-1.5", props.compact && "order-1 flex-none flex-nowrap gap-0.5")}>
                <input
                  ref={(element) => {
                    fileInput = element ?? undefined;
                  }}
                  type="file"
                  multiple={!workshopImage}
                  accept={workshopImage ? "image/png,image/jpeg,image/webp" : undefined}
                  className="hidden"
                  onChange={(event) => {
                    const files = Array.from(event.currentTarget.files ?? []);
                    if (files.length) void addAttachments(files);
                    event.currentTarget.value = "";
                  }}
                />
                {/* Unified add button: one entry point for files, agents, and
                    the tool menu (commands / skills / extensions / MCPs). */}
                <div
                  ref={plusMenuRef}
                  className="relative"
                  onMouseDown={(event) => {
                    const target = event.target;
                    if (target instanceof Element && target.closest("button")) event.preventDefault();
                  }}
                >
                  <button
                    type="button"
                    className={`inline-flex items-center justify-center transition-colors ${props.compact ? "size-10 rounded-full" : "h-9 max-h-9 w-9 rounded-md"} ${plusMenuOpen ? "bg-gray-3 text-gray-12" : "text-gray-11 hover:bg-gray-3"}`}
                    onClick={() => {
                      setMentionOpen(false);
                      setMentionItems([]);
                      setSlashOpen(false);
                      setPlusMenuOpen((value) => !value);
                    }}
                    aria-expanded={plusMenuOpen}
                    aria-haspopup="menu"
                    title={t("composer.plus_label")}
                  >
                     <Plus size={props.compact ? 23 : 16} strokeWidth={props.compact ? 1.7 : 2} />
                   </button>
                   {hyperFramesSelected && hyperFramesStatus && (
                     <span role="status" className="absolute -right-1 -top-1 inline-flex" aria-label={hyperFramesStatus} title={hyperFramesStatus}>
                       {runtimeState === "checking"
                         ? <LoaderCircle size={14} className="animate-spin" aria-hidden />
                         : <TriangleAlert size={14} className="text-amber-11" aria-hidden />}
                     </span>
                   )}
                </div>

                {/* Agent selection moved into the unified add menu above; the
                    same selection is still reachable from the command palette
                    ("Switch agent") and @agent mentions. */}

                {/* 权限模式（请求审批/完全访问）放在模型选择左侧。 */}
                {props.permissionModeSelector}

                {props.modelUnavailable ? (
                  <span className="text-xs font-medium text-red-10">{t("composer.model_unavailable")}</span>
                ) : null}

                {props.compact && persistentAvailable && !props.goalActive ? (
                  <button type="button" aria-label={t("goal.persistent")} title={t("goal.persistent_hint")}
                    aria-pressed={Boolean(props.persistent)}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-xl text-gray-10 hover:bg-gray-3 aria-pressed:bg-gray-4 aria-pressed:text-gray-12"
                    onClick={() => props.onPersistentChange?.(props.persistent ? undefined : { minutes: 60 })}>∞</button>
                ) : null}
                <div className={props.compact ? "contents" : "ml-auto flex min-w-0 max-w-full items-center gap-1"}>
                  {!props.compact ? <ContextUsage
                    messages={props.contextUsageMessages}
                    transcript={props.contextUsageTranscript}
                    model={props.selectedModel}
                    contextLimit={props.contextWindowTokens}
                    streaming={props.busy}
                  /> : null}
                  <ModelSelect
                    restrictedHost={props.restrictedHost}
                    open={props.modelPickerOpen}
                    disabledProviderIds={props.modelPickerDisabledProviders}
                    syncState={props.modelPickerSyncState}
                    value={props.selectedModel}
                    onOpenChange={props.onModelPickerOpenChange}
                    onChange={(model) => {
                      if (!props.steering) props.onModelChange(model);
                    }}
                    disabled={props.steering}
                    compact={props.compact}
                    controls={props.compact ? undefined : {
                      value: props.modelVariant,
                      options: props.modelBehaviorOptions,
                      onChange: (value) => {
                        if (!props.steering) props.onModelVariantChange(value);
                      },
                      persistent: Boolean(props.persistent),
                      onTogglePersistent: persistentAvailable && !props.goalActive
                        ? () => props.onPersistentChange?.(props.persistent ? undefined : { minutes: 60 })
                        : undefined,
                    }}
                  />
                </div>
              </div>

              {/*
                Action area (icon-only):
                - Idle: a circular send button (Enter or click sends).
                - Busy: a circular stop button. Every follow-up submit joins
                  the FIFO queue via Enter; the queued count surfaces as a
                  badge on the stop button. Escape arms a "Hit Escape again
                  to stop the agent" prompt.
              */}
              <div className={cn("ml-auto flex shrink-0 items-center gap-1.5", props.compact && "order-3 ml-0 gap-0.5")}>
                <Tooltip>
                  <TooltipTrigger render={<span className={`inline-flex ${voiceServiceDisabled ? "cursor-not-allowed" : ""}`} />}>
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={toggleVoiceDictation}
                      disabled={voiceDictation.phase === "transcribing" || voiceServiceDisabled}
                      aria-pressed={voiceDictation.phase === "recording"}
                      aria-label={voiceButtonLabel}
                      className={`inline-flex items-center justify-center rounded-full transition-colors active:scale-[0.98] disabled:pointer-events-none ${props.compact ? "size-9" : "h-9 max-h-9 w-9"} ${
                        voiceServiceDisabled
                          ? "text-gray-7 opacity-70"
                          : voiceDictation.phase === "recording"
                            ? "bg-red-3 text-red-10 motion-safe:animate-pulse"
                            : "text-gray-11 hover:bg-gray-3 hover:text-gray-12"
                      }`}
                    >
                      {voiceDictation.phase === "requesting-permission" ||
                      voiceDictation.phase === "connecting" ||
                      voiceDictation.phase === "transcribing" ? (
                        <LoaderCircle size={17} className="animate-spin" />
                      ) : (
                        <Mic size={props.compact ? 21 : 18} strokeWidth={1.8} />
                      )}
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{voiceButtonLabel}</TooltipContent>
                </Tooltip>
                {props.busy ? (
                  <>
                    {escapeArmed ? (
                      <span className="self-center pr-1 text-[12px] font-medium text-gray-10">
                        {t("composer.escape_to_stop")}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={props.stopPending ? undefined : props.onStop}
                      aria-disabled={props.stopPending ? true : undefined}
                      data-stop-pending={props.stopPending ? "true" : undefined}
                      className={`relative inline-flex h-9 max-h-9 w-9 items-center justify-center rounded-full bg-black text-white transition-colors hover:bg-black/90 dark:bg-white dark:text-black dark:hover:bg-white/90 ${props.stopPending ? "cursor-wait opacity-70" : ""}`}
                      title={props.queuedCount > 0 ? t("composer.queued_count", { count: props.queuedCount }) : t("composer.stop")}
                    >
                      {props.stopPending ? <LoaderCircle size={14} className="animate-spin" /> : <Square size={12} fill="currentColor" />}
                      {props.queuedCount > 0 ? (
                        <span className="absolute -right-1.5 -top-1.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--dls-accent)] px-1 text-[9px] font-semibold tabular-nums text-[var(--dls-accent-fg)]">
                          {props.queuedCount}
                        </span>
                      ) : null}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                     onClick={handleSubmit}
                     disabled={props.disabled || props.submissionDisabled || !canSend || props.submissionPreparing}
                    className={`inline-flex items-center justify-center rounded-full transition-colors active:scale-[0.98] ${props.compact ? "size-10" : "h-9 max-h-9 w-9"} ${
                       !canSend || props.disabled || props.submissionDisabled || props.submissionPreparing
                        ? "bg-gray-4 text-gray-10"
                        : "bg-[var(--dls-accent)] text-[var(--dls-accent-fg)] hover:bg-[var(--dls-accent-hover)]"
                    }`}
                     title={props.submissionPreparingLabel ?? t("composer.run_task")}
                  >
                     {props.submissionPreparing ? <LoaderCircle size={props.compact ? 18 : 15} className="animate-spin" /> : <ArrowUp size={props.compact ? 19 : 15} strokeWidth={props.compact ? 1.8 : 2} />}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {sketchOpen ? (
          <Suspense fallback={null}>
            <SketchDialog
              open
              onOpenChange={setSketchOpen}
              onComplete={async (file) => {
                const attached = await addAttachments([file]);
                if (!attached) throw new Error("Sketch attachment was rejected.");
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
