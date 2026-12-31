/** @jsxImportSource react */
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type ForwardedRef } from "react";
import { LexicalComposer } from "@lexical/react/LexicalComposer.js";
import { createPortal } from "react-dom";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin.js";
import { ContentEditable } from "@lexical/react/LexicalContentEditable.js";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary.js";
import { OnChangePlugin } from "@lexical/react/LexicalOnChangePlugin.js";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin.js";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext.js";
import {
  $addUpdateTag,
  $applyNodeReplacement,
  $createRangeSelection,
  $createParagraphNode,
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getNodeByKey,
  setDOMUnmanaged,
  $getRoot,
  $getSelection,
  $nodesOfType,
  $setSelection,
  $isElementNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_LEFT_COMMAND,
  KEY_ARROW_RIGHT_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  PASTE_COMMAND,
  HISTORIC_TAG,
  HISTORY_PUSH_TAG,
  type SerializedTextNode,
  type Spread,
  TextNode,
  type EditorConfig,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import { ComposerCloudDocNode, $createCloudDocNode, $insertCloudDocReference } from "./cloud-doc-node";
import { parseCloudDocToken, type CloudDocReference } from "@/app/lib/cloud-doc-reference";
import { openCloudDocTab } from "@/app/lib/cloud-doc-tabs";
import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { useLocale } from "@/i18n/use-locale";
import { pluginTagIcon, pluginTagIconClass } from "./plugin-tag-icon";
import type { InitialConfigType } from "@lexical/react/LexicalComposer.js";
import { decodeComposerMentionValue, encodeComposerMentionValue, type ComposerMentionKind } from "./mention-encoding";
import {
  COMPOSER_TOKEN_SPLIT_RE,
  composerCapabilityTagClassName,
  composerCapabilityTagTitlePrefix,
  composerCapabilityToken,
  localizedCapabilityLabel,
  parseComposerCapabilityToken,
  type ComposerCapabilityKind,
} from "./capability-tags";
import { parseClipboardUriList, shouldCollapsePastedText } from "./pasted-text";
import { insertPastedText } from "./pasted-text-insertion";
import { insertTextAtSelection } from "./editor-insertion";
import { $continueComposerList, $editingBlock, $restoreRichDraft, $startComposerList, composerRichTheme, registerComposerMarkdown } from "./markdown-editing";
import { LinkNode } from "@lexical/link";
import { ListNode, ListItemNode } from "@lexical/list";
import { HeadingNode } from "@lexical/rich-text";
import { ComposerSelectionToolbar } from "./selection-toolbar";
import { ComposerOfficeInstructionNode, ComposerOfficeSelectionTagNode, $createOfficeInstructionNode, $readOfficeComposerDraft, $syncOfficeInstructionNode, registerOfficeSelectionEditing, OfficeComposerContext } from "./office-selection-node";
import { getComposerCapabilities, getComposerOfficeGroups, releasableOfficeReferences, useComposerStateStore, type ComposerPastePart } from "../composer-state-store";
import type { OfficeComposerGroup } from "./office-selection-draft";

const EXTERNAL_SYNC_TAG = "composer-external-sync";
const SUGGESTION_ACCEPT_TAG = "composer-suggestion-accept";

export type ComposerAttachmentToken = {
  id: string;
  name: string;
  kind: "image" | "file";
  previewUrl?: string;
};

type EditorProps = {
  textOnly?: boolean;
  officeSessionId?: string;
  officeGroups?: OfficeComposerGroup[];
  value: string;
  promptSuggestion?: string | null;
  mentions: Record<string, ComposerMentionKind>;
  pastedText?: ComposerPastePart[];
  attachments?: ComposerAttachmentToken[];
  disabled: boolean;
  placeholder: string;
  onChange: (value: string) => void;
  /** Content edits including undo/redo; excludes external value sync and suggestion acceptance. */
  onUserEdit?: () => void;
  onSubmit?: (options: { queue: boolean }) => void | Promise<void>;
  isComposing?: () => boolean;
  onPastePartsChange?: (parts: ComposerPastePart[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onPaste?: React.ClipboardEventHandler<HTMLDivElement>;
  onPasteCapture?: React.ClipboardEventHandler<HTMLDivElement>;
  createPastePart?: (text: string) => ComposerPastePart;
  onDrop?: React.DragEventHandler<HTMLDivElement>;
  onDragOver?: React.DragEventHandler<HTMLDivElement>;
  onDragLeave?: React.DragEventHandler<HTMLDivElement>;
  compact?: boolean;
};

export type LexicalPromptEditorHandle = {
  isComposing: () => boolean;
  isEmpty: () => boolean;
  /** 仅在草稿完全空时插入纯文本，作为独立撤销步骤；不发送、不主动聚焦。 */
  acceptPromptSuggestion: (text: string, onAccept?: () => void) => boolean;
  /** 将云文档引用插入光标，或替换待选提及／已校验链接。 */
  insertCloudDocReference: (reference: CloudDocReference, options?: { mention?: boolean; link?: string }) => void;
  insertSkillAtSelection: (skillName: string, kind?: ComposerCapabilityKind) => void;
  insertTextAtSelection: (text: string) => void;
};

type SerializedComposerMentionNode = Spread<
  {
    mentionValue: string;
    mentionKind: ComposerMentionKind;
    type: "composer-mention";
    version: 1;
  },
  SerializedTextNode
>;

type SerializedComposerSlashCommandNode = Spread<
  {
    commandName: string;
    type: "composer-slash-command";
    version: 1;
  },
  SerializedTextNode
>;

type SerializedComposerSkillNode = Spread<
  {
    skillName: string;
    /** 省略时按本地技能处理，兼容旧的序列化数据。 */
    capabilityKind?: ComposerCapabilityKind;
    type: "composer-skill";
    version: 1;
  },
  SerializedTextNode
>;

const MENTION_PILL_CLASS: Record<ComposerMentionKind, string> = {
  file: "inline-flex items-center rounded-full border border-gray-6 bg-gray-3 px-2.5 py-1 text-xs font-medium text-gray-11",
  agent: "inline-flex items-center rounded-full border border-sky-6/35 bg-sky-3/20 px-2.5 py-1 text-xs font-medium text-sky-11",
  app: "inline-flex items-center rounded-full border border-cyan-6/35 bg-cyan-3/20 px-2.5 py-1 text-xs font-medium text-cyan-11",
};

function mentionPillText(value: string, kind: ComposerMentionKind) {
  return `@${kind === "file" ? value.split(/[\\/]/).pop() || value : value}`;
}

class ComposerMentionNode extends TextNode {
  __value: string;
  __kind: ComposerMentionKind;

  static override getType() {
    return "composer-mention";
  }

  static override clone(node: ComposerMentionNode) {
    return new ComposerMentionNode(node.__value, node.__kind, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerMentionNode) {
    return $createComposerMentionNode(serializedNode.mentionValue, serializedNode.mentionKind);
  }

  constructor(value = "", kind: ComposerMentionKind = "file", key?: NodeKey) {
    super(`@${encodeComposerMentionValue(value)}`, key);
    this.__value = value;
    this.__kind = kind;
  }

  override exportJSON(): SerializedComposerMentionNode {
    return {
      ...super.exportJSON(),
      mentionValue: this.__value,
      mentionKind: this.__kind,
      type: "composer-mention",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    const dom = document.createElement("span");
    dom.className = MENTION_PILL_CLASS[this.__kind];
    dom.textContent = mentionPillText(this.__value, this.__kind);
    dom.contentEditable = "false";
    dom.setAttribute("spellcheck", "false");
    dom.title = `@${this.__value}`;
    return dom;
  }

  override updateDOM(prevNode: ComposerMentionNode, dom: HTMLElement) {
    if (prevNode.__value !== this.__value || prevNode.__kind !== this.__kind) {
      dom.className = MENTION_PILL_CLASS[this.__kind];
      dom.textContent = mentionPillText(this.__value, this.__kind);
      dom.title = `@${this.__value}`;
    }
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerMentionNode(value: string, kind: ComposerMentionKind) {
  return $applyNodeReplacement(new ComposerMentionNode(value, kind));
}

class ComposerSlashCommandNode extends TextNode {
  __commandName: string;

  static override getType() {
    return "composer-slash-command";
  }

  static override clone(node: ComposerSlashCommandNode) {
    return new ComposerSlashCommandNode(node.__commandName, node.__key);
  }

  static override importJSON(serializedNode: SerializedComposerSlashCommandNode) {
    return $createComposerSlashCommandNode(serializedNode.commandName);
  }

  constructor(commandName = "", key?: NodeKey) {
    super(`/${commandName}`, key);
    this.__commandName = commandName;
  }

  override exportJSON(): SerializedComposerSlashCommandNode {
    return {
      ...super.exportJSON(),
      commandName: this.__commandName,
      type: "composer-slash-command",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    const dom = document.createElement("span");
    dom.className = "inline-flex items-center rounded-full border border-violet-6/35 bg-violet-3/20 px-2.5 py-1 text-xs font-medium text-violet-11";
    dom.textContent = `/${this.__commandName}`;
    dom.contentEditable = "false";
    dom.setAttribute("spellcheck", "false");
    dom.title = `/${this.__commandName}`;
    return dom;
  }

  override updateDOM(prevNode: ComposerSlashCommandNode, dom: HTMLElement) {
    if (prevNode.__commandName !== this.__commandName) {
      dom.textContent = `/${this.__commandName}`;
      dom.title = `/${this.__commandName}`;
    }
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerSlashCommandNode(commandName: string) {
  return $applyNodeReplacement(new ComposerSlashCommandNode(commandName));
}

/**
 * 能力标签节点：本地技能、云端技能、扩展、MCP 共用一种节点，只在 kind 上区分。
 *
 * TIPS: 类型名保留 `composer-skill` 以兼容既有的序列化数据（旧数据没有 capabilityKind，
 * 按本地技能处理）。节点文本是紧凑 token，展示出来的始终是干净完整的能力名。
 */
class ComposerSkillNode extends TextNode {
  __skillName: string;
  __label?: { displayName: string; icon?: string };
  __capabilityKind: ComposerCapabilityKind;

  static override getType() {
    return "composer-skill";
  }

  static override clone(node: ComposerSkillNode) {
    return new ComposerSkillNode(node.__skillName, node.__capabilityKind, node.__key, node.__label);
  }

  static override importJSON(serializedNode: SerializedComposerSkillNode) {
    return $createComposerSkillNode(serializedNode.skillName, serializedNode.capabilityKind ?? "skill");
  }

  constructor(skillName = "", capabilityKind: ComposerCapabilityKind = "skill", key?: NodeKey, label?: ComposerSkillNode["__label"]) {
    super(composerCapabilityToken(capabilityKind, skillName), key);
    this.__skillName = skillName;
    this.__label = label;
    this.__capabilityKind = capabilityKind;
  }

  override exportJSON(): SerializedComposerSkillNode {
    return {
      ...super.exportJSON(),
      skillName: this.__skillName,
      capabilityKind: this.__capabilityKind,
      type: "composer-skill",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    const dom = document.createElement("span");
    const plugin = this.__capabilityKind === "extension" || (this.__capabilityKind === "skill" && this.__skillName === "web-clone");
    dom.className = composerCapabilityTagClassName(plugin ? "extension" : this.__capabilityKind);
    const localized = localizedCapabilityLabel(this.__capabilityKind, this.__skillName);
    const displayName = localized ?? (this.__label?.displayName || this.__skillName);
    dom.textContent = displayName;
    const icon = this.__label?.icon;
    if (plugin) {
      const slot = document.createElement("span");
      slot.className = pluginTagIconClass;
      slot.setAttribute("aria-hidden", "true");
      setDOMUnmanaged(slot);
      dom.prepend(slot);
    } else if (icon && /^(https:\/\/|data:image\/)/i.test(icon)) {
      const image = document.createElement("img");
      image.alt = "";
      image.className = "mr-1 size-4 rounded-sm";
      image.draggable = false;
      image.referrerPolicy = "no-referrer";
      image.onerror = () => image.remove();
      image.src = icon;
      dom.prepend(image);
    }
    dom.contentEditable = "false";
    dom.setAttribute("spellcheck", "false");
    dom.title = `${composerCapabilityTagTitlePrefix(this.__capabilityKind)}: ${localized ?? this.__skillName}`;
    return dom;
  }

  override updateDOM(prevNode: ComposerSkillNode) {
    return prevNode.__skillName !== this.__skillName || prevNode.__capabilityKind !== this.__capabilityKind
      || prevNode.__label !== this.__label;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerSkillNode(skillName: string, capabilityKind: ComposerCapabilityKind = "skill", label?: ComposerSkillNode["__label"]) {
  return $applyNodeReplacement(new ComposerSkillNode(skillName, capabilityKind, undefined, label));
}

function pastedTextChipLabel(lines: number) {
  return `Pasted · ${lines} line${lines === 1 ? "" : "s"}`;
}

function createPastedTextChipDom(label: string, lines: number) {
  const dom = document.createElement("span");
  dom.className = "inline-flex items-center gap-1 rounded-full border border-amber-6/35 bg-amber-3/15 px-2.5 py-1 text-xs font-medium text-amber-11";
  dom.contentEditable = "false";
  dom.setAttribute("spellcheck", "false");
  dom.title = `Pasted text · ${label}`;

  const text = document.createElement("span");
  text.textContent = pastedTextChipLabel(lines);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "ml-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] font-medium text-amber-11 underline decoration-amber-8 underline-offset-2 transition-colors hover:bg-amber-4 hover:text-amber-12";
  button.title = "Expand";
  button.setAttribute("aria-label", "Expand pasted text in composer");
  button.dataset.pastedExpandLabel = label;

  const actionText = document.createElement("span");
  actionText.textContent = "Expand";

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", "h-3 w-3");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "m6 3 5 5-5 5");
  svg.append(path);
  button.append(actionText, svg);
  dom.append(text, button);
  return dom;
}

function updatePastedTextChipDom(dom: HTMLElement, label: string, lines: number) {
  const text = dom.firstElementChild;
  if (text) text.textContent = pastedTextChipLabel(lines);
  const button = dom.querySelector("button[data-pasted-expand-label]");
  if (button instanceof HTMLButtonElement) {
    button.title = "Expand";
    button.setAttribute("aria-label", "Expand pasted text in composer");
    button.dataset.pastedExpandLabel = label;
  }
  dom.title = `Pasted text · ${label}`;
}

type SerializedComposerPastedTextNode = Spread<
  {
    pastedPart?: ComposerPastePart;
    type: "composer-pasted-text";
    version: 1;
  },
  SerializedTextNode
>;

class ComposerPastedTextNode extends TextNode {
  __part: ComposerPastePart;

  static override getType() {
    return "composer-pasted-text";
  }

  static override clone(node: ComposerPastedTextNode) {
    return new ComposerPastedTextNode(node.__part, node.__key);
  }

  static override importJSON(serialized: SerializedComposerPastedTextNode) {
    // Older serialized nodes contain only the placeholder.
    return serialized.pastedPart ? $createComposerPastedTextNode(serialized.pastedPart) : $createTextNode(serialized.text);
  }

  constructor(part: ComposerPastePart, key?: NodeKey) {
    super(`[pasted text ${part.label}]`, key);
    this.__part = part;
  }

  getPart() {
    return this.getLatest().__part;
  }

  override exportJSON(): SerializedComposerPastedTextNode {
    return { ...super.exportJSON(), pastedPart: this.__part, type: "composer-pasted-text", version: 1 };
  }

  override createDOM(_config: EditorConfig) {
    return createPastedTextChipDom(this.__part.label, this.__part.lines);
  }

  override updateDOM(prevNode: ComposerPastedTextNode, dom: HTMLElement) {
    if (prevNode.__part !== this.__part) updatePastedTextChipDom(dom, this.__part.label, this.__part.lines);
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerPastedTextNode(part: ComposerPastePart) {
  return $applyNodeReplacement(new ComposerPastedTextNode(part));
}

// 文件图标（document 轮廓），用于非图片附件卡片。
const ATTACHMENT_FILE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h5"/></svg>';

/** 从文件名推导类型标签（如 "1785884400000.log" -> "LOG"）。 */
function attachmentTypeLabel(name: string) {
  const match = /\.([^.\\/]+)$/.exec(name.trim());
  return match ? match[1].toUpperCase() : "FILE";
}

function createAttachmentChipDom(attachment: ComposerAttachmentToken) {
  const dom = document.createElement("span");
  // 块级展示：每个附件独占一行，输入文本自然落到附件下方的新行。
  dom.className = "relative my-1 flex w-fit max-w-[280px] items-center align-middle";
  dom.contentEditable = "false";
  dom.setAttribute("spellcheck", "false");
  dom.title = attachment.name;

  if (attachment.kind === "image" && attachment.previewUrl) {
    const img = document.createElement("img");
    img.src = attachment.previewUrl;
    img.alt = attachment.name;
    img.decoding = "async";
    img.className = "h-16 w-16 rounded-xl border border-border/70 object-cover";
    dom.append(img);
  } else {
    const card = document.createElement("span");
    card.className = "flex max-w-[280px] items-center gap-2 rounded-xl border border-border/70 bg-muted/40 px-2.5 py-1.5";
    const iconBox = document.createElement("span");
    iconBox.className = "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground";
    iconBox.innerHTML = ATTACHMENT_FILE_ICON_SVG;
    const meta = document.createElement("span");
    meta.className = "flex min-w-0 flex-col";
    const label = document.createElement("span");
    label.className = "truncate text-[12px] font-medium leading-tight text-foreground";
    label.dataset.attachmentLabel = "";
    label.textContent = attachment.name;
    const type = document.createElement("span");
    type.className = "truncate text-[10px] font-medium uppercase leading-tight text-muted-foreground";
    type.dataset.attachmentType = "";
    type.textContent = attachmentTypeLabel(attachment.name);
    meta.append(label, type);
    card.append(iconBox, meta);
    dom.append(card);
  }

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "absolute -right-1.5 -top-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full border border-border bg-background text-xs leading-none text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground";
  remove.title = "Remove";
  remove.setAttribute("aria-label", `Remove ${attachment.name}`);
  remove.dataset.attachmentRemoveId = attachment.id;
  remove.textContent = "×";
  dom.append(remove);
  return dom;
}

function updateAttachmentChipDom(dom: HTMLElement, attachment: ComposerAttachmentToken) {
  dom.title = attachment.name;
  const remove = dom.querySelector("button[data-attachment-remove-id]");
  if (remove instanceof HTMLButtonElement) {
    remove.dataset.attachmentRemoveId = attachment.id;
    remove.setAttribute("aria-label", `Remove ${attachment.name}`);
  }
  const img = dom.querySelector("img");
  if (img instanceof HTMLImageElement && attachment.previewUrl) {
    img.src = attachment.previewUrl;
    img.alt = attachment.name;
  }
  const label = dom.querySelector("[data-attachment-label]");
  if (label) label.textContent = attachment.name;
  const type = dom.querySelector("[data-attachment-type]");
  if (type) type.textContent = attachmentTypeLabel(attachment.name);
}

type SerializedComposerAttachmentNode = Spread<
  {
    attachmentId: string;
    attachmentName: string;
    attachmentKind: "image" | "file";
    attachmentPreviewUrl?: string;
    type: "composer-attachment";
    version: 1;
  },
  SerializedTextNode
>;

class ComposerAttachmentNode extends TextNode {
  __attachmentId: string;
  __attachmentName: string;
  __attachmentKind: "image" | "file";
  __attachmentPreviewUrl?: string;

  static override getType() {
    return "composer-attachment";
  }

  static override clone(node: ComposerAttachmentNode) {
    return new ComposerAttachmentNode(
      {
        id: node.__attachmentId,
        name: node.__attachmentName,
        kind: node.__attachmentKind,
        previewUrl: node.__attachmentPreviewUrl,
      },
      node.__key,
    );
  }

  static override importJSON(serializedNode: SerializedComposerAttachmentNode) {
    return $createComposerAttachmentNode({
      id: serializedNode.attachmentId,
      name: serializedNode.attachmentName,
      kind: serializedNode.attachmentKind,
      previewUrl: serializedNode.attachmentPreviewUrl,
    });
  }

  constructor(attachment: ComposerAttachmentToken, key?: NodeKey) {
    super(`[attachment ${attachment.id}]`, key);
    this.__attachmentId = attachment.id;
    this.__attachmentName = attachment.name;
    this.__attachmentKind = attachment.kind;
    this.__attachmentPreviewUrl = attachment.previewUrl;
  }

  getAttachmentId() {
    return this.__attachmentId;
  }

  override exportJSON(): SerializedComposerAttachmentNode {
    return {
      ...super.exportJSON(),
      attachmentId: this.__attachmentId,
      attachmentName: this.__attachmentName,
      attachmentKind: this.__attachmentKind,
      attachmentPreviewUrl: this.__attachmentPreviewUrl,
      type: "composer-attachment",
      version: 1,
    };
  }

  override createDOM(_config: EditorConfig) {
    return createAttachmentChipDom({
      id: this.__attachmentId,
      name: this.__attachmentName,
      kind: this.__attachmentKind,
      previewUrl: this.__attachmentPreviewUrl,
    });
  }

  override updateDOM(prevNode: ComposerAttachmentNode, dom: HTMLElement) {
    if (
      prevNode.__attachmentId !== this.__attachmentId
      || prevNode.__attachmentName !== this.__attachmentName
      || prevNode.__attachmentKind !== this.__attachmentKind
      || prevNode.__attachmentPreviewUrl !== this.__attachmentPreviewUrl
    ) {
      updateAttachmentChipDom(dom, {
        id: this.__attachmentId,
        name: this.__attachmentName,
        kind: this.__attachmentKind,
        previewUrl: this.__attachmentPreviewUrl,
      });
    }
    return false;
  }

  override canInsertTextBefore(): false {
    return false;
  }

  override canInsertTextAfter(): false {
    return false;
  }

  override isTextEntity(): true {
    return true;
  }

  override isToken(): true {
    return true;
  }
}

function $createComposerAttachmentNode(attachment: ComposerAttachmentToken) {
  return $applyNodeReplacement(new ComposerAttachmentNode(attachment));
}

type ComposerInlineTokenNode =
  | ComposerMentionNode
  | ComposerCloudDocNode
  | ComposerSlashCommandNode
  | ComposerSkillNode
  | ComposerPastedTextNode
  | ComposerAttachmentNode;

function isComposerInlineTokenNode(node: unknown): node is ComposerInlineTokenNode {
  return node instanceof ComposerCloudDocNode || node instanceof ComposerMentionNode
    || node instanceof ComposerSlashCommandNode
    || node instanceof ComposerSkillNode
    || node instanceof ComposerPastedTextNode
    || node instanceof ComposerAttachmentNode;
}

function setSelectionAfterNode(node: TextNode) {
  const parent = node.getParent();
  if (!parent || !$isElementNode(parent)) return;
  const selection = $createRangeSelection();
  const offset = node.getIndexWithinParent() + 1;
  selection.anchor.set(parent.getKey(), offset, "element");
  selection.focus.set(parent.getKey(), offset, "element");
  $setSelection(selection);
}

function setSelectionBeforeNode(node: ComposerInlineTokenNode) {
  const parent = node.getParent();
  if (!parent || !$isElementNode(parent)) return;
  const selection = $createRangeSelection();
  const offset = node.getIndexWithinParent();
  selection.anchor.set(parent.getKey(), offset, "element");
  selection.focus.set(parent.getKey(), offset, "element");
  $setSelection(selection);
}

function appendSegmentWithNewlines(
  paragraph: ReturnType<typeof $createParagraphNode>,
  segment: string,
) {
  // Preserve newlines in plain text segments. A single paragraph cannot
  // render "\n" as a line break in contenteditable, so we split on "\n"
  // and start a new paragraph per line. Return the paragraph the caller
  // should keep appending to (i.e. the last one we produced).
  if (!segment.includes("\n")) {
    paragraph.append($createTextNode(segment));
    return paragraph;
  }
  const lines = segment.split("\n");
  let current = paragraph;
  lines.forEach((line, index) => {
    if (index > 0) {
      const next = $createParagraphNode();
      current.insertAfter(next);
      current = next;
    }
    if (line.length > 0) {
      current.append($createTextNode(line));
    }
  });
  return current;
}

function setPrompt(
  value: string,
  mentions: Record<string, ComposerMentionKind>,
  pastedText?: ComposerPastePart[],
  attachments?: ComposerAttachmentToken[],
  officeGroups?: OfficeComposerGroup[],
  textOnly?: boolean,
  sessionId?: string,
) {
  const root = $getRoot();
  root.clear();
  let paragraph = $createParagraphNode();
  root.append(paragraph);
  if (textOnly) {
    appendSegmentWithNewlines(paragraph, value);
    return;
  }

  const slashMatch = value.match(/^\/(\S+)\s(.*)$/s);
  if (slashMatch?.[1]) {
    paragraph.append($createComposerSlashCommandNode(slashMatch[1]));
    paragraph.append($createTextNode(" "));
    value = slashMatch[2] ?? "";
  }

  const segments = value.split(COMPOSER_TOKEN_SPLIT_RE);
  const pastedTextByLabel = new Map((pastedText ?? []).map((item) => [item.label, item]));
  const attachmentsById = new Map((attachments ?? []).map((item) => [item.id, item]));
  for (const segment of segments) {
    if (!segment) continue;
    const cloudDoc = parseCloudDocToken(segment);
    if (cloudDoc) { paragraph.append($createCloudDocNode(cloudDoc)); continue; }
    const officeMatch = /^\[office-instruction ([\w-]+)\]$/.exec(segment);
    const officeGroup = officeMatch ? officeGroups?.find((group) => group.instruction.instructionId === officeMatch[1]) : undefined;
    if (officeGroup) {
      // TIPS: 指令组本身是可编辑段落，避免 inline 容器在换行和粘贴时拆出要求文字。
      const instruction = $createOfficeInstructionNode(officeGroup);
      if (paragraph.isEmpty()) paragraph.replace(instruction);
      else paragraph.insertAfter(instruction);
      paragraph = instruction;
      continue;
    }
    const attachmentMatch = segment.match(/^\[attachment (.+)\]$/);
    if (attachmentMatch?.[1]) {
      const target = attachmentsById.get(attachmentMatch[1]);
      if (target) {
        paragraph.append($createComposerAttachmentNode(target));
        continue;
      }
    }
    const pasteMatch = segment.match(/^\[pasted text (.+)\]$/);
    if (pasteMatch?.[1]) {
      const target = pastedTextByLabel.get(pasteMatch[1]);
      if (target) {
        paragraph.append($createComposerPastedTextNode(target));
        continue;
      }
    }
    const capability = parseComposerCapabilityToken(segment);
    if (capability) {
      const entry = sessionId && capability.kind === "skill"
        ? getComposerCapabilities(useComposerStateStore.getState(), sessionId)
          .find((item) => item.kind === "skill" && item.name === capability.name)
        : undefined;
      const label = entry?.displayName ? { displayName: entry.displayName, icon: entry.icon } : undefined;
      paragraph.append($createComposerSkillNode(capability.name, capability.kind, label));
      continue;
    }
    if (segment.startsWith("@")) {
      const token = decodeComposerMentionValue(segment.slice(1));
      const kind = mentions[token];
      if (kind) {
        paragraph.append($createComposerMentionNode(token, kind));
        continue;
      }
    }
    paragraph = appendSegmentWithNewlines(paragraph, segment);
  }
  $restoreRichDraft();
}

function appendSkillAtEnd(skillName: string, kind: ComposerCapabilityKind) {
  const root = $getRoot();
  const lastChild = root.getLastChild();
  const paragraph = $isElementNode(lastChild) ? lastChild : $createParagraphNode();
  if (!$isElementNode(lastChild)) root.append(paragraph);
  const skillNode = $createComposerSkillNode(skillName, kind);
  const spaceNode = $createTextNode(" ");
  paragraph.append(skillNode, spaceNode);
  setSelectionAfterNode(spaceNode);
}

function insertSkillAtSelection(skillName: string, kind: ComposerCapabilityKind) {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) {
    appendSkillAtEnd(skillName, kind);
    return;
  }
  const skillNode = $createComposerSkillNode(skillName, kind);
  const spaceNode = $createTextNode(" ");
  selection.insertNodes([skillNode, spaceNode]);
  setSelectionAfterNode(spaceNode);
}

// Serialize the current editor state to the external draft string. Lexical's
// root.getTextContent() joins element children with "\n\n" (its "text content
// mode" for the root node), which causes single newlines typed/pasted by the
// user to round-trip as double newlines and quickly corrupts the draft. We
// walk root children ourselves and join with a single "\n" so every newline
// the user sees onscreen is preserved exactly in the stored draft.
function serializePromptFromRoot(): string {
  return $readOfficeComposerDraft([]).draft;
}

/** 外部重绑或模型失效只更新标签；保持文本节点身份，不因普通输入重设选区。 */
function OfficeSelectionEditingPlugin(props: { sessionId?: string; groups?: OfficeComposerGroup[] }) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => registerOfficeSelectionEditing(editor), [editor]);
  useEffect(() => {
    const groups = props.sessionId ? getComposerOfficeGroups(useComposerStateStore.getState(), props.sessionId) : props.groups ?? [];
    const needsSync = editor.getEditorState().read(() => $nodesOfType(ComposerOfficeInstructionNode).some((node) => {
      const group = groups.find((item) => item.instruction.instructionId === node.__instructionId);
      if (!group) return false;
      const children = node.getChildren();
      const ids = children.filter((child): child is ComposerOfficeSelectionTagNode => child instanceof ComposerOfficeSelectionTagNode).map((tag) => tag.__referenceId);
      const expected = group.instruction.bindingState === "needs-selection" ? [null] : group.references.map((ref) => ref.referenceId);
      const text = children.filter((child) => !(child instanceof ComposerOfficeSelectionTagNode)).map((child) => child.getTextContent()).join("");
      return JSON.stringify(ids) !== JSON.stringify(expected) || text !== group.instruction.text;
    }));
    if (!needsSync) return;
    editor.update(() => {
      for (const node of $nodesOfType(ComposerOfficeInstructionNode)) {
        const group = groups.find((item) => item.instruction.instructionId === node.__instructionId);
        if (group) $syncOfficeInstructionNode(node, group);
      }
    }, { tag: [HISTORIC_TAG, EXTERNAL_SYNC_TAG] });
  }, [editor, props.sessionId, props.groups]);
  return null;
}

function SyncPlugin(props: {
  textOnly?: boolean;
  officeSessionId?: string;
  officeGroups?: OfficeComposerGroup[];
  value: string;
  mentions: Record<string, ComposerMentionKind>;
  pastedText?: ComposerPastePart[];
  attachments?: ComposerAttachmentToken[];
  disabled: boolean;
}) {
  const [editor] = useLexicalComposerContext();
  const valueRef = useRef(props.value);

  useEffect(() => {
    editor.setEditable(!props.disabled);
  }, [editor, props.disabled]);

  useEffect(() => {
    // When the external value is cleared (e.g. after sending a message),
    // always force-rebuild the editor to remove any stale chip nodes.
    // The valueRef check can false-positive when both refs converge to ""
    // through different paths (SyncPlugin vs OnChange).
    //
    // NOTE: serializePromptFromRoot() calls $getRoot() which requires an
    // active editor state. Outside of editor.update()/editor.read() we
    // must wrap it in editor.getEditorState().read().
    const currentText = editor.getEditorState().read(() => serializePromptFromRoot());
    const forceRebuild = !props.value.trim() && currentText.trim() !== "";
    if (!forceRebuild && valueRef.current === props.value) return;
    valueRef.current = props.value;
    // Check whether the editor already reflects the desired state BEFORE
    // entering editor.update(). Even a bail-out inside editor.update()
    // triggers Lexical's reconciliation cycle which can normalise the DOM
    // selection and reset the cursor (e.g. after a multi-line paste the
    // cursor jumps to position 0 instead of staying after the pasted
    // content). The read() above already gave us `currentText` — reuse it.
    if (!forceRebuild && currentText === props.value) return;
    editor.update(() => {
      // Double-check inside the update in case another queued update
      // changed the state between the read above and this callback.
      if (!forceRebuild && serializePromptFromRoot() === props.value) return;
      setPrompt(props.value, props.mentions, props.pastedText, props.attachments, props.officeGroups, props.textOnly, props.officeSessionId);
      // $getRoot().selectEnd() doesn't work when the last node is a
      // token (chip) — Lexical can't position a cursor inside a token,
      // so the selection collapses to position 0. Use element-level
      // selection instead: place the cursor *after* the last child of
      // the last paragraph.
      const last = $getRoot().getLastChild();
      const lastParagraph = last instanceof ListNode ? last.getLastChild() : last;
      if ($isElementNode(lastParagraph)) {
        const childCount = lastParagraph.getChildrenSize();
        lastParagraph.select(childCount, childCount);
      } else {
        $getRoot().selectEnd();
      }
    }, { tag: EXTERNAL_SYNC_TAG });
  }, [editor, props.attachments, props.mentions, props.pastedText, props.value, props.officeGroups, props.textOnly, props.officeSessionId]);

  return null;
}

function ComposerEditingPlugin(props: Pick<EditorProps, "onSubmit" | "disabled" | "isComposing">) {
  const [editor] = useLexicalComposerContext();
  const onSubmitRef = useRef(props.onSubmit);
  const isComposingRef = useRef(props.isComposing);
  useEffect(() => registerComposerMarkdown(editor), [editor]);

  useEffect(() => {
    onSubmitRef.current = props.onSubmit;
    isComposingRef.current = props.isComposing;
  }, [props.onSubmit, props.isComposing]);

  useEffect(() => {
    return editor.registerCommand(KEY_DOWN_COMMAND, (event) => {
      if (event.key !== "." || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || props.disabled) return false;
      if (editor.isComposing() || isComposingRef.current?.() || event.isComposing || event.keyCode === 229) return false;
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || !$startComposerList(selection)) return false;
      event.preventDefault();
      return true;
    }, COMMAND_PRIORITY_HIGH);
  }, [editor, props.disabled]);

  useEffect(() => {
    return editor.registerCommand(
      KEY_ENTER_COMMAND,
      (event: KeyboardEvent | null) => {
        if (props.disabled) return false;
        // Capture returning early does not stop Lexical's command chain.
        // Include both composition states even when the key event lacks IME flags.
        if (editor.isComposing() || isComposingRef.current?.() || event?.isComposing === true || event?.keyCode === 229) return false;
        if (event?.altKey || event?.defaultPrevented) return false;
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return false;
        const queue = event?.metaKey === true || event?.ctrlKey === true;
        if (event?.shiftKey) {
          if (queue) return false;
          if (!$continueComposerList(selection)) {
            if ($editingBlock(selection.anchor.getNode()) instanceof ComposerOfficeInstructionNode) return false;
            selection.insertParagraph();
          }
          event.preventDefault();
          return true;
        }
        if (!onSubmitRef.current) return false;
        event?.preventDefault();
        void onSubmitRef.current({ queue });
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    );
  }, [editor, props.disabled]);

  return null;
}

function PasteChipPlugin({ createPastePart }: Pick<EditorProps, "createPastePart">) {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    return editor.registerCommand(
      PASTE_COMMAND,
      (event: ClipboardEvent) => {
        if (event.defaultPrevented) return false;
        // File bytes are handled by the attachment UI. Insert all textual
        // representations in this transaction while the paste selection is live.
        const files = event.clipboardData?.files;
        if (files && files.length > 0) return false;
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return false;
        const links = event.clipboardData ? parseClipboardUriList(event.clipboardData) : [];
        if (links.length) {
          event.preventDefault();
          selection.insertRawText(links.join("\n"));
          return true;
        }
        const text = event.clipboardData?.getData("text/plain") ?? "";
        if (!text.trim()) return false;
        if (createPastePart && shouldCollapsePastedText(text) &&
          !(selection.anchor.getNode().getTopLevelElement() instanceof ComposerOfficeInstructionNode)) {
          event.preventDefault();
          const part = createPastePart(text);
          const chip = $createComposerPastedTextNode(part);
          selection.insertNodes([chip]);
          setSelectionAfterNode(chip);
          return true;
        }
        event.preventDefault();
        return insertPastedText(text);
      },
      COMMAND_PRIORITY_CRITICAL,
    );
  }, [editor, createPastePart]);

  return null;
}

function pastedExpandButton(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const button = target.closest("button[data-pasted-expand-label]");
  return button instanceof HTMLButtonElement ? button : null;
}

export function $expandPastedTextChip(chip: LexicalNode | null) {
  if (!(chip instanceof ComposerPastedTextNode)) return;
  $addUpdateTag(HISTORY_PUSH_TAG);
  chip.select(0, chip.getTextContentSize());
  insertPastedText(chip.getPart().text);
}

function PastedTextExpandPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const handleMouseDown = (event: MouseEvent) => {
      if (!pastedExpandButton(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const handleClick = (event: MouseEvent) => {
      const button = pastedExpandButton(event.target);
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      editor.update(() => $expandPastedTextChip($getNearestNodeFromDOMNode(button)));
    };

    return editor.registerRootListener((rootElement, previousRootElement) => {
      previousRootElement?.removeEventListener("mousedown", handleMouseDown, true);
      previousRootElement?.removeEventListener("click", handleClick, true);
      rootElement?.addEventListener("mousedown", handleMouseDown, true);
      rootElement?.addEventListener("click", handleClick, true);
    });
  }, [editor]);

  return null;
}

/** 点击引用在当前会话面板打开，不改变草稿标签。 */
function CloudDocClickPlugin({ sessionId }: { sessionId?: string }) {
  const [editor] = useLexicalComposerContext();
  useEffect(() => {
    const click = (event: MouseEvent) => {
      const element = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-cloud-doc-reference]") : null;
      const ref = element?.dataset.cloudDocReference ? parseCloudDocToken(element.dataset.cloudDocReference) : null;
      if (ref && sessionId) { event.preventDefault(); openCloudDocTab(sessionId, ref); }
    };
    const keydown = (event: KeyboardEvent) => {
      if ((event.key === "Enter" || event.key === " ") && event.target instanceof HTMLElement && event.target.dataset.cloudDocReference) {
        event.preventDefault();
        event.stopPropagation();
        const ref = parseCloudDocToken(event.target.dataset.cloudDocReference);
        if (ref && sessionId) openCloudDocTab(sessionId, ref);
      }
    };
    return editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("click", click, true);
      previous?.removeEventListener("keydown", keydown, true);
      root?.addEventListener("click", click, true);
      root?.addEventListener("keydown", keydown, true);
    });
  }, [editor, sessionId]);
  return null;
}

function MentionChipNavigationPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const unregisterBackspace = editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        // --- Slash command chip: atomic delete ---
        // When cursor is in the text node right after a slash chip,
        // remove the chip (and any trailing whitespace text) in one action.
        if ($isTextNode(anchorNode)) {
          const previous = anchorNode.getPreviousSibling();
          if (previous instanceof ComposerSlashCommandNode) {
            // At offset 0: cursor is right after the chip -> remove chip
            // At offset > 0 but text is only whitespace: also remove chip
            const textBefore = anchorNode.getTextContent().slice(0, selection.anchor.offset);
            if (selection.anchor.offset === 0 || textBefore.trim() === "") {
              previous.remove();
              // Also remove the whitespace-only prefix
              if (selection.anchor.offset > 0) {
                const remaining = anchorNode.getTextContent().slice(selection.anchor.offset);
                if (remaining) {
                  anchorNode.setTextContent(remaining);
                  const sel = $createRangeSelection();
                  sel.anchor.set(anchorNode.getKey(), 0, "text");
                  sel.focus.set(anchorNode.getKey(), 0, "text");
                  $setSelection(sel);
                } else {
                  anchorNode.remove();
                }
              }
              return true;
            }
          }
        }

        // --- Mention / pasted-text / attachment chips: atomic delete ---
        if ($isTextNode(anchorNode) && selection.anchor.offset === 0) {
          const previous = anchorNode.getPreviousSibling();
          if (isComposerInlineTokenNode(previous) && !(previous instanceof ComposerSlashCommandNode)) {
            previous.remove();
            return true;
          }
        }

        if ($isElementNode(anchorNode)) {
          const previous = anchorNode.getChildAtIndex(selection.anchor.offset - 1);
          if (isComposerInlineTokenNode(previous)) {
            previous.remove();
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const unregisterLeft = editor.registerCommand(
      KEY_ARROW_LEFT_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        if ($isTextNode(anchorNode) && selection.anchor.offset === 0) {
          const previous = anchorNode.getPreviousSibling();
          if (isComposerInlineTokenNode(previous)) {
            setSelectionBeforeNode(previous);
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    const unregisterRight = editor.registerCommand(
      KEY_ARROW_RIGHT_COMMAND,
      () => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || !selection.isCollapsed()) return false;
        const anchorNode = selection.anchor.getNode();

        if (isComposerInlineTokenNode(anchorNode)) {
          setSelectionAfterNode(anchorNode);
          return true;
        }

        if ($isElementNode(anchorNode)) {
          const current = anchorNode.getChildAtIndex(selection.anchor.offset);
          if (isComposerInlineTokenNode(current)) {
            setSelectionAfterNode(current);
            return true;
          }
        }

        return false;
      },
      COMMAND_PRIORITY_HIGH,
    );

    return () => {
      unregisterBackspace();
      unregisterLeft();
      unregisterRight();
    };
  }, [editor]);

  return null;
}

function LocalizedCapabilityLabelsPlugin() {
  const [editor] = useLexicalComposerContext();
  const locale = useLocale();
  // Keep the atomic text node and its selection intact. React owns only the icon slot.
  const [icons, setIcons] = useState(() => new Map<NodeKey, ReturnType<typeof createPortal>>());
  useEffect(() => editor.registerMutationListener(ComposerSkillNode, mutations => {
    const changes = editor.getEditorState().read(() => Array.from(mutations.keys(), key => {
      const node = $getNodeByKey(key);
      const slot = editor.getElementByKey(key)?.firstElementChild;
      const icon = node instanceof ComposerSkillNode && slot?.tagName === "SPAN"
        ? pluginTagIcon(node.__capabilityKind, node.__skillName) : null;
      return [key, icon && slot ? createPortal(icon, slot, key) : null] as const;
    }));
    setIcons(previous => {
      const next = new Map(previous);
      for (const [key, portal] of changes) {
        if (portal) next.set(key, portal);
        else next.delete(key);
      }
      return next;
    });
  }, { skipInitialization: false }), [editor]);
  useEffect(() => {
    editor.getEditorState().read(() => {
      for (const node of $nodesOfType(ComposerSkillNode)) {
        const label = localizedCapabilityLabel(node.__capabilityKind, node.__skillName);
        const dom = label && editor.getElementByKey(node.getKey());
        if (dom) {
          // Preserve the optional icon, editor selection and draft token.
          const text = dom.lastChild;
          if (text?.nodeType === 3) text.nodeValue = label;
          dom.title = `${composerCapabilityTagTitlePrefix(node.__capabilityKind)}: ${label}`;
        }
      }
    });
  }, [editor, locale]);
  return <>{Array.from(icons.values())}</>;
}

function ImperativeHandlePlugin(props: { editorRef: ForwardedRef<LexicalPromptEditorHandle>; canAcceptPromptSuggestion: boolean }) {
  const [editor] = useLexicalComposerContext();

  useImperativeHandle(props.editorRef, () => ({
    isComposing: () => editor.isComposing(),
    isEmpty: () => props.canAcceptPromptSuggestion && editor.getEditorState().read(() => serializePromptFromRoot().length === 0),
    acceptPromptSuggestion(text, onAccept) {
      if (!text || !props.canAcceptPromptSuggestion || !editor.isEditable() || editor.isComposing()) return false;
      let accepted = false;
      editor.update(() => {
        if (serializePromptFromRoot().length !== 0) return;
        $getRoot().selectEnd();
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) return;
        // Plain text, not setPrompt's capability/mention token interpretation.
        selection.insertRawText(text);
        accepted = true;
        // Hide the placeholder before syncing the draft; the caller retains
        // the suggestion so clearing or undo can reveal it again.
        onAccept?.();
      }, { tag: [HISTORY_PUSH_TAG, SUGGESTION_ACCEPT_TAG], discrete: true });
      return accepted;
    },
    insertCloudDocReference(reference, options) {
      editor.update(() => {
        try { $insertCloudDocReference(reference, options); }
        catch (error) { toast.warning(t((error as Error).message)); }
      });
      editor.focus();
    },
    insertSkillAtSelection(skillName: string, kind: ComposerCapabilityKind = "skill") {
      editor.update(() => insertSkillAtSelection(skillName, kind));
      editor.focus();
    },
    insertTextAtSelection(text: string) {
      if (!text) return;
      editor.update(() => insertTextAtSelection(text, {
        getSelection: $getSelection,
        isRangeSelection: $isRangeSelection,
        selectEnd: () => { $getRoot().selectEnd(); },
      }), { tag: "composer-voice-dictation" });
      editor.focus();
    },
  }), [editor, props.canAcceptPromptSuggestion]);

  return null;
}

function attachmentRemoveButton(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const button = target.closest("button[data-attachment-remove-id]");
  return button instanceof HTMLButtonElement ? button : null;
}

function AttachmentRemovePlugin(props: { onRemoveAttachment?: (id: string) => void }) {
  const [editor] = useLexicalComposerContext();
  const onRemoveAttachmentRef = useRef(props.onRemoveAttachment);

  useEffect(() => {
    onRemoveAttachmentRef.current = props.onRemoveAttachment;
  }, [props.onRemoveAttachment]);

  useEffect(() => {
    const handleMouseDown = (event: MouseEvent) => {
      if (!attachmentRemoveButton(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };

    const handleClick = (event: MouseEvent) => {
      const button = attachmentRemoveButton(event.target);
      if (!button) return;
      const id = button.dataset.attachmentRemoveId;
      if (!id) return;
      event.preventDefault();
      event.stopPropagation();
      onRemoveAttachmentRef.current?.(id);
    };

    return editor.registerRootListener((rootElement, previousRootElement) => {
      previousRootElement?.removeEventListener("mousedown", handleMouseDown, true);
      previousRootElement?.removeEventListener("click", handleClick, true);
      rootElement?.addEventListener("mousedown", handleMouseDown, true);
      rootElement?.addEventListener("click", handleClick, true);
    });
  }, [editor]);

  return null;
}

export const LexicalPromptEditor = forwardRef<LexicalPromptEditorHandle, EditorProps>(function LexicalPromptEditor(props, ref) {
  const suggestionHintId = useId();
  const [editorEmpty, setEditorEmpty] = useState(props.value.length === 0);
  const draftEmpty = props.value.length === 0 &&
    !Object.keys(props.mentions).length && !props.attachments?.length && !props.pastedText?.length && !props.officeGroups?.length;
  const promptSuggestion = !props.disabled && draftEmpty && editorEmpty ? props.promptSuggestion : null;
  const valueRef = useRef(props.value);
  const onChangeRef = useRef(props.onChange);
  const pastePartsChangeRef = useRef(props.onPastePartsChange);
  pastePartsChangeRef.current = props.onPastePartsChange;
  const onUserEditRef = useRef(props.onUserEdit);
  onUserEditRef.current = props.onUserEdit;
  const officeSessionRef = useRef(props.officeSessionId);
  officeSessionRef.current = props.officeSessionId;

  useEffect(() => {
    valueRef.current = props.value;
  }, [props.value]);

  useEffect(() => {
    onChangeRef.current = props.onChange;
  }, [props.onChange]);

  const initialConfig = useMemo(
    () => ({
      namespace: "jugglework-react-session-composer",
      theme: composerRichTheme,
      onError(error: Error) {
        throw error;
      },
        editable: !props.disabled,
        nodes: [HeadingNode, ListNode, ListItemNode, LinkNode, ComposerCloudDocNode, ComposerMentionNode, ComposerSlashCommandNode, ComposerSkillNode, ComposerPastedTextNode, ComposerAttachmentNode, ComposerOfficeInstructionNode, ComposerOfficeSelectionTagNode],
        editorState: () => {
          setPrompt(props.value, props.mentions, props.pastedText, props.attachments, props.officeGroups, props.textOnly, props.officeSessionId);
        },
      }),
    [],
  );

  const syncPromptFromEditorState = useCallback(
    (state: Parameters<NonNullable<React.ComponentProps<typeof OnChangePlugin>["onChange"]>>[0], _editor: LexicalEditor, tags: Set<string>) => {
      state.read(() => {
        const sessionId = officeSessionRef.current;
        const store = useComposerStateStore.getState();
        const priorGroups = sessionId ? getComposerOfficeGroups(store, sessionId) : [];
        const parsed = $readOfficeComposerDraft(priorGroups);
        setEditorEmpty(parsed.draft.length === 0);
        const changed = parsed.draft !== valueRef.current || JSON.stringify(parsed.groups) !== JSON.stringify(priorGroups);
        // Undo/redo carry HISTORIC_TAG too: only our explicit external-sync
        // and acceptance tags suppress user-edit notification.
        if (changed && !tags.has(EXTERNAL_SYNC_TAG) && !tags.has(SUGGESTION_ACCEPT_TAG)) onUserEditRef.current?.();
        if (sessionId) {
          store.syncOfficeEditor(sessionId, parsed.draft, parsed.groups);
          const ids = releasableOfficeReferences(useComposerStateStore.getState(), sessionId, priorGroups.flatMap((group) => group.references.map((ref) => ref.referenceId)));
          for (const workspaceId of new Set(priorGroups.flatMap((group) => group.references.filter((ref) => ids.includes(ref.referenceId)).map((ref) => ref.workspaceId)))) {
            const referenceIds = priorGroups.flatMap((group) => group.references.filter((ref) => ref.workspaceId === workspaceId && ids.includes(ref.referenceId)).map((ref) => ref.referenceId));
            if (typeof window !== "undefined") void window.__JUGGLEWORK_ELECTRON__?.office?.releaseReferences?.({ workspaceId, sessionId, referenceIds }).catch(() => {});
          }
        }
        // Keep submission data in step with the chips restored by undo/redo.
        pastePartsChangeRef.current?.($nodesOfType(ComposerPastedTextNode).map((node) => node.getPart()));
        const next = parsed.draft;
        if (next === valueRef.current) return;
        valueRef.current = next;
        onChangeRef.current(next);
      });
    },
    [],
  );

  return (
    <OfficeComposerContext.Provider value={{ sessionId: props.officeSessionId, disabled: props.disabled }}>
    <LexicalComposer initialConfig={initialConfig}>
      {/*
        Tight start, bounded growth:
        - min-h holds the editor to a single-line look until the user starts typing.
        - max-h caps the composer — long pastes / multi-paragraph drafts scroll
          inside the editor instead of pushing the transcript out of view.
      */}
      <div className="relative grid">
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              data-session-composer-input={props.officeSessionId ? "" : undefined}
              className={props.compact
                ? "h-10 min-h-10 max-h-[112px] w-full resize-none overflow-y-auto bg-transparent px-2 py-2 text-[17px] leading-6 text-dls-text outline-none [&_p]:m-0 [&_p]:min-h-6 [&_p]:leading-6 col-start-1 row-start-1"
                : "min-h-[60px] max-h-[280px] w-full resize-none overflow-y-auto bg-transparent text-[15px] leading-6 text-dls-text outline-none placeholder:text-dls-secondary [&_p]:min-h-[1.5rem] [&_p]:m-0 col-start-1 row-start-1"}
              aria-placeholder={props.placeholder}
              aria-describedby={promptSuggestion ? suggestionHintId : undefined}
              aria-keyshortcuts={promptSuggestion ? "Tab" : undefined}
              placeholder={<span />}
              onPaste={props.onPaste}
              onPasteCapture={props.onPasteCapture}
              onDrop={props.onDrop}
              onDragOver={props.onDragOver}
              onDragLeave={props.onDragLeave}
            />
          }
          placeholder={promptSuggestion ? null : (
            <div className={props.compact
              ? "pointer-events-none absolute left-2 top-2 text-[17px] leading-6 text-gray-8"
              : "pointer-events-none absolute left-0 top-0 text-[15px] leading-6 text-dls-secondary/70"}>
              {props.placeholder}
            </div>
          )}
          ErrorBoundary={LexicalErrorBoundary}
        />
        {promptSuggestion ? (
          <div aria-hidden={true} className={[
            "pointer-events-none col-start-1 min-w-0 whitespace-pre-wrap break-words text-dls-secondary/70",
            "row-start-1 overflow-hidden",
            props.compact ? "px-2 py-2 text-[17px] leading-6" : "text-[15px] leading-6",
            props.compact ? "max-h-[112px]" : "max-h-[280px]",
          ].join(" ")}>
            {promptSuggestion}
          </div>
        ) : null}
        <span id={suggestionHintId} className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {promptSuggestion ? t("composer.prompt_suggestion.available_hint") : ""}
        </span>
        <OnChangePlugin onChange={syncPromptFromEditorState} />
        <HistoryPlugin />
        {!props.disabled && <ComposerSelectionToolbar />}
        {!props.textOnly && <OfficeSelectionEditingPlugin sessionId={props.officeSessionId} groups={props.officeGroups} />}
        <SyncPlugin
          textOnly={props.textOnly}
          officeSessionId={props.officeSessionId}
          officeGroups={props.officeGroups}
          value={props.value}
          mentions={props.mentions}
          pastedText={props.pastedText}
          attachments={props.attachments}
          disabled={props.disabled}
        />
        <ComposerEditingPlugin onSubmit={props.onSubmit} disabled={props.disabled} isComposing={props.isComposing} />
        <PasteChipPlugin createPastePart={props.createPastePart} />
        <PastedTextExpandPlugin />
        <AttachmentRemovePlugin onRemoveAttachment={props.onRemoveAttachment} />
        {!props.textOnly && <CloudDocClickPlugin sessionId={props.officeSessionId} />}
        <MentionChipNavigationPlugin />
        <LocalizedCapabilityLabelsPlugin />
        <ImperativeHandlePlugin editorRef={ref} canAcceptPromptSuggestion={draftEmpty} />
      </div>
    </LexicalComposer>
    </OfficeComposerContext.Provider>
  );
});
