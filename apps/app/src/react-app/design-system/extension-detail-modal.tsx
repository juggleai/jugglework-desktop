/** @jsxImportSource react */
import { useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea, ScrollAreaViewport } from "@/components/ui/scroll-area";
import {
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import type { ExtensionKind } from "@/app/constants";
import { MarkdownBlock } from "../domains/session/surface/markdown";
import { resolveExtensionIconUrl } from "./extension-icon-src";
import { ExtensionMeshAvatar } from "./extension-mesh-avatar";
import { t } from "@/i18n";

export type ExtensionDetailModalProps = {
  /** Page bodies are hosted by CatalogDetailPage, which supplies the title. */
  presentation?: "modal" | "page";
  open: boolean;
  onClose: () => void;
  name: string;
  description: string;
  iconSlug?: string;
  iconSrc?: string;
  icon?: ReactNode;
  kind?: ExtensionKind;
  /** Compact origin/scope labels shown beside the extension kind. */
  contextLabels?: string[];
  connected?: boolean;
  connectedLabel?: string;
  disconnectedLabel?: string;
  connecting?: boolean;
  /** Whether this item is hidden from the normal extensions catalog. */
  hidden?: boolean;
  /** Whether this extension is still in preview. */
  preview?: boolean;
  /** Whether this extension is beta / untested. */
  beta?: boolean;
  /** Reason this item is visible but unavailable. */
  disabledReason?: string | null;
  /** Remote URL if applicable. */
  url?: string;
  /** Declarative setup instructions from an extension manifest. */
  setupInstructions?: string;
  /** Raw failure text reported by the engine, shown verbatim when the server failed to start. */
  errorDetail?: string;
  /** Actionable hint for opaque failures (e.g. a bare JSON-RPC code), shown alongside the raw text. */
  errorHint?: string;
  /** Edit the underlying configuration. Shown for user-configurable entries. */
  onEdit?: () => void;
  editLabel?: string;
  /** Permanently delete the entry from config. Always available, unlike onUninstall. */
  onRemove?: () => void;
  removeLabel?: string;
  removeConfirmLabel?: string;
  /** Declarative install resource labels from an extension manifest. */
  resourceLabels?: string[];
  /** Declarative UI/runtime contribution labels from an extension manifest. */
  contributionLabels?: string[];
  /** Whether OAuth is required. */
  oauth?: boolean;
  /** Exact local command this extension will launch, when known. */
  launchCommand?: string[];
  /** Environment passed to the local MCP process, when known. */
  environment?: Record<string, string>;
  /** Filesystem path (for skills). Not shown directly, used for reveal. */
  path?: string;
  /** Skill trigger phrase (e.g. "when user asks to create an agent"). */
  trigger?: string;
  /** Reveal the file in Finder/Explorer. */
  onReveal?: () => void;
  /** Skill content preview (first ~500 chars of the SKILL.md). */
  contentPreview?: string;
  /** Connect handler. */
  onConnect?: () => void;
  connectLabel?: string;
  connectingLabel?: string;
  /** Uninstall/disconnect handler. Shown when connected. */
  onUninstall?: () => void;
  uninstallLabel?: string;
  /** Hide from the normal catalog view. */
  onHide?: () => void;
  /** Show again in the normal catalog view. */
  onShow?: () => void;
  /** Extension-specific configuration UI rendered inside the modal body. */
  configSlot?: React.ReactNode;
  showEnablementCard?: boolean;
  size?: "default" | "wide";
};

const kindLabel: Record<ExtensionKind, string> = {
  mcp: "MCP Server",
  plugin: "Plugin",
  skill: "Skill",
  "ui-control": "UI Control",
  extension: "JuggleWork Extension",
};

const kindDesc: Record<ExtensionKind, string> = {
  mcp: "Connects as a Model Context Protocol server, giving your agent access to external tools and data.",
  plugin: "Extends JuggleWork with additional capabilities managed by your organization.",
  skill: "A reusable workflow that your agent can execute on demand.",
  "ui-control": "Lets another MCP client inspect and drive this JuggleWork desktop UI through a local stdio wrapper.",
  extension: "A JuggleWork extension that adds tools, providers, or integrations to your workspace.",
};

function uiControlClientConfig(command: string[], environment?: Record<string, string>) {
  return JSON.stringify({
    mcpServers: {
      "jugglework-ui": {
        command: command[0],
        args: command.slice(1),
        ...(environment ? { env: environment } : {}),
      },
    },
  }, null, 2);
}

function uiControlOpencodeConfig(command: string[], environment?: Record<string, string>) {
  return JSON.stringify({
    mcp: {
      "jugglework-ui": {
        type: "local",
        command,
        ...(environment ? { environment } : {}),
        enabled: true,
      },
    },
  }, null, 2);
}

/**
 * Strip YAML-like frontmatter from the beginning of a skill content string.
 * Handles both `---` delimited blocks and bare `key: value` lines at the top.
 */
function stripSkillFrontmatter(content: string): string {
  let text = content;

  // Handle --- delimited frontmatter block
  const fencedMatch = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  if (fencedMatch) {
    text = text.slice(fencedMatch[0].length);
  } else {
    // Handle bare key: value lines at the top
    const lines = text.split("\n");
    let startIndex = 0;

    // Skip leading blank lines
    while (startIndex < lines.length && !lines[startIndex].trim()) {
      startIndex++;
    }

    // Skip any key: value lines (common frontmatter keys)
    while (startIndex < lines.length) {
      const line = lines[startIndex].trim();
      if (/^[a-zA-Z_-]+\s*:/.test(line) && !line.startsWith("#")) {
        startIndex++;
      } else {
        break;
      }
    }

    if (startIndex > 0) {
      text = lines.slice(startIndex).join("\n");
    }
  }

  return text.trim();
}

export function ExtensionDetailModal({
  presentation = "modal",
  open,
  onClose,
  name,
  description,
  iconSlug,
  iconSrc,
  icon,
  kind = "mcp",
  contextLabels = [],
  connected = false,
  connectedLabel,
  disconnectedLabel,
  connecting = false,
  hidden = false,
  preview = false,
  beta = false,
  disabledReason = null,
  url,
  setupInstructions,
  errorDetail,
  errorHint,
  onEdit,
  editLabel,
  onRemove,
  removeLabel,
  removeConfirmLabel,
  resourceLabels = [],
  contributionLabels = [],
  oauth,
  launchCommand,
  environment,
  path,
  trigger,
  contentPreview,
  onReveal,
  onConnect,
  connectLabel = "Connect",
  connectingLabel = "Connecting...",
  onUninstall,
  uninstallLabel,
  onHide,
  onShow,
  configSlot,
  showEnablementCard = true,
  size = "default",
}: ExtensionDetailModalProps) {
  "use memo";
  const resolvedIconSrc = resolveExtensionIconUrl({ iconSrc, iconSlug, serviceUrl: url });
  const [removeArmed, setRemoveArmed] = useState(false);

  // 关闭后复位确认态，避免下次打开时删除按钮还停在「确认」上。
  useEffect(() => {
    if (!open) setRemoveArmed(false);
  }, [open]);

  const page = presentation === "page";
  const Body = page ? "div" : ScrollArea;
  const Viewport = page ? "div" : ScrollAreaViewport;
  const Footer = page ? "div" : DialogFooter;
  const content = (
    <>
        {!page ? <DialogHeader>
          <div className="flex min-w-0 items-start gap-4">
            {/* Icon */}
            <div className="relative shrink-0">
              <div
                className={cn(
                  "flex size-12 items-center justify-center rounded-xl border",
                  connected ? "border-green-6 bg-green-2" : "border-dls-border bg-dls-hover",
                )}
              >
                 {icon ?? (resolvedIconSrc ? (
                  <div className="flex size-8 items-center justify-center rounded-md bg-white">
                    <img src={resolvedIconSrc} alt="" width={20} height={20} loading="lazy" style={{ display: "block" }} />
                  </div>
                ) : (
                  <ExtensionMeshAvatar
                    name={name}
                    category={kind}
                    className="size-9 rounded-lg shadow-inner"
                  />
                 ))}
              </div>
              {connected ? (
                <div className="absolute -bottom-0.5 -right-0.5 flex size-5 items-center justify-center rounded-full border-2 border-dls-surface bg-green-9">
                  <CheckCircle2 size={11} className="text-white" strokeWidth={3} />
                </div>
              ) : null}
            </div>

            <div className="min-w-0 flex flex-col gap-1 justify-center self-stretch">
              <DialogTitle>{name}</DialogTitle>
              <DialogDescription className="flex flex-wrap items-center gap-2">
                <span>{kindLabel[kind]}</span>
                {contextLabels.map((label) => (
                  <span key={label} className="rounded-md bg-dls-active px-1.5 py-0.5 text-[10px] font-medium text-dls-text">
                    {label}
                  </span>
                ))}
                {preview ? (
                  <span className="rounded-md bg-blue-3 px-1.5 py-0.5 text-[10px] font-medium text-blue-11">
                    Preview
                  </span>
                ) : null}
                {beta ? (
                  <span className="rounded-md bg-amber-3 px-1.5 py-0.5 text-[10px] font-medium text-amber-11">
                    Beta
                  </span>
                ) : null}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader> : null}

        {/* Body */}
        <Body className="flex min-h-0 flex-1 flex-col">
          <Viewport className="min-h-0 flex-1 h-auto!">
            <div className="space-y-5 px-px">
            {/* Description */}
            <div className="text-sm leading-relaxed text-card-foreground">
              {description}
            </div>

            {/* TIPS: 失败原文原样呈现且不截断——服务器自述的失败原因往往直接点名缺失的参数。 */}
            {errorDetail ? (
              <Card variant="outline" size="sm" className="border-red-6 bg-red-2">
                <CardHeader>
                  <CardTitle className="text-red-11">{t("mcp.failure_detail_title")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-red-11">
                    {errorDetail}
                  </pre>
                  {/* TIPS: 提示是补充不是替代——原文永远保留，否则真正的失败线索会被泛化文案盖掉。 */}
                  {errorHint ? (
                    <div className="mt-2 text-xs leading-relaxed text-red-11/80">{errorHint}</div>
                  ) : null}
                </CardContent>
              </Card>
            ) : null}

            {setupInstructions ? (
              <Card variant="outline" size="sm">
                <CardHeader>
                  <CardTitle>Setup</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-sm leading-relaxed text-muted-foreground">
                    {setupInstructions}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {resourceLabels.length > 0 || contributionLabels.length > 0 ? (
              <Card variant="outline" size="sm">
                <CardHeader>
                  <CardTitle>Extension manifest</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3 text-sm">
                    {resourceLabels.length > 0 ? (
                      <div>
                        <div className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Resources</div>
                        <div className="flex flex-wrap gap-1.5">
                          {resourceLabels.map((label) => (
                            <span key={label} className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                    {contributionLabels.length > 0 ? (
                      <div>
                        <div className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Contributions</div>
                        <div className="flex flex-wrap gap-1.5">
                          {contributionLabels.map((label) => (
                            <span key={label} className="rounded-full border border-border bg-muted px-2 py-0.5 text-xs text-muted-foreground">{label}</span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {/* Details */}
            <Card variant="outline" size="sm">
              <CardHeader>
                <CardTitle>Details</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Type</span>
                    <span className="font-medium text-card-foreground">{kindLabel[kind]}</span>
                  </div>

                  {url ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Endpoint</span>
                      <span className="flex items-center gap-1.5 truncate font-mono text-xs text-card-foreground">
                        {url.replace(/^https?:\/\//, "").slice(0, 40)}
                        <ExternalLink size={10} className="shrink-0 text-muted-foreground" />
                      </span>
                    </div>
                  ) : null}

                  {kind === "ui-control" ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Launch</span>
                      <span className="max-w-[300px] truncate font-mono text-xs text-card-foreground">
                        {launchCommand?.length ? launchCommand.join(" ") : "Unavailable in this runtime"}
                      </span>
                    </div>
                  ) : null}

                  {path && onReveal ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Location</span>
                      <Button
                        variant="link"
                        size="xs"
                        onClick={onReveal}
                      >
                        Reveal in Finder
                        <ExternalLink data-icon="inline-end" />
                      </Button>
                    </div>
                  ) : null}

                  {oauth ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Authentication</span>
                      <span className="font-medium text-card-foreground">OAuth required</span>
                    </div>
                  ) : null}

                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Status</span>
                    <span className={cn("font-medium", connected ? "text-green-11" : "text-muted-foreground")}>
                      {connected
                        ? connectedLabel ?? (kind === "skill" || kind === "plugin" ? t("ext_card.installed") : t("ext_card.connected"))
                        : connecting
                          ? connectingLabel
                          : disconnectedLabel ?? (kind === "skill" || kind === "plugin" ? "Not installed" : "Not connected")}
                    </span>
                  </div>

                  <div className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">Visibility</span>
                    <span className="font-medium text-card-foreground">{hidden ? "Hidden" : "Shown"}</span>
                  </div>

                  {preview ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Release stage</span>
                      <span className="font-medium text-blue-11">Preview</span>
                    </div>
                  ) : null}

                  {beta ? (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">Release stage</span>
                      <span className="font-medium text-amber-11">Beta</span>
                    </div>
                  ) : null}

                  {disabledReason ? (
                    <div className="flex items-center justify-between gap-4 text-sm">
                      <span className="text-muted-foreground">Availability</span>
                      <span className="text-right font-medium text-amber-11">{disabledReason}</span>
                    </div>
                  ) : null}
                </div>
              </CardContent>
            </Card>

            {/* Skill-specific: trigger + content preview */}
            {kind === "ui-control" ? <UiControlConnectionDetails launchCommand={launchCommand} environment={environment} /> : null}

            {kind === "skill" && trigger ? (
              <Card variant="outline" size="sm">
                <CardHeader>
                  <CardTitle>Trigger</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-sm leading-relaxed text-card-foreground">
                    {trigger}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {kind === "skill" && contentPreview ? (() => {
              const body = stripSkillFrontmatter(contentPreview);

              if (!body) {
                return null;
              }

              return (
                <div className="flex flex-col gap-2">
                  <div className="text-sm font-medium text-card-foreground">
                    Skill content
                  </div>
                  <div className="max-h-[300px] overflow-y-auto rounded-xl border border-border bg-card p-4 text-sm leading-relaxed text-card-foreground">
                    <MarkdownBlock text={body} />
                  </div>
                </div>
              );
            })() : null}

            {/* What this enables (generic, for non-skills or skills without preview) */}
            {showEnablementCard && ((kind !== "skill" && kind !== "ui-control") || (!trigger && !contentPreview && kind !== "ui-control")) ? (
              <Card variant="outline" size="sm">
                <CardHeader>
                  <CardTitle>What this enables</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="text-sm leading-relaxed text-muted-foreground">
                    {kindDesc[kind]}
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {configSlot}
            </div>
          </Viewport>
        </Body>

        <Footer className="flex shrink-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-2">
            {hidden && onShow ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onShow();
                  onClose();
                }}
              >
                Show
              </Button>
            ) : !hidden && onHide ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  onHide();
                  onClose();
                }}
              >
                Hide
              </Button>
            ) : null}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            {/* TIPS: 编辑与连接状态无关——启动失败的条目恰恰最需要改配置，
                若跟着 connected 走，用户就只能删掉重建。 */}
            {onEdit ? (
              <Button variant="outline" size="sm" onClick={onEdit}>
                {editLabel ?? "Edit"}
              </Button>
            ) : null}
            {/* TIPS: 删除会连同命令与环境变量一起丢失且无法撤销，故走两段式确认；
                与 onUninstall 不同，它不以 connected 为前提——失败或已停用的条目同样需要能删。 */}
            {onRemove ? (
              <Button
                variant={removeArmed ? "destructive" : "outline"}
                size="sm"
                onClick={() => {
                  if (!removeArmed) { setRemoveArmed(true); return; }
                  onRemove();
                  onClose();
                }}
              >
                {removeArmed ? (removeConfirmLabel ?? "Confirm remove") : (removeLabel ?? "Remove")}
              </Button>
            ) : null}
            {connected && onUninstall ? (
              <Button
                variant="destructive"
                size="sm"
                onClick={() => {
                  onUninstall();
                  onClose();
                }}
              >
                {uninstallLabel ?? (kind === "skill" ? "Uninstall" : "Disconnect")}
              </Button>
            ) : null}
            {!connected && onConnect ? (
              <Button
                onClick={onConnect}
                disabled={connecting}
              >
                {connecting ? (
                  <>
                    <Loader2 data-icon="inline-start" className="animate-spin" />
                    {connectingLabel}
                  </>
                ) : (
                  connectLabel
                )}
              </Button>
            ) : null}
          </div>
        </Footer>
    </>
  );

  if (page) return open ? <div className="min-w-0 space-y-5">{content}</div> : null;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent
        className={cn(
          "flex max-h-[90vh] min-h-0 w-full flex-col overflow-hidden",
          size === "wide" ? "max-w-3xl sm:max-w-3xl" : "max-w-xl sm:max-w-xl",
        )}
      >
        {content}
      </DialogContent>
    </Dialog>
  );
}

interface UiControlConnectionDetailsProps {
  launchCommand?: string[];
  environment?: Record<string, string>;
}

function UiControlConnectionDetails(props: UiControlConnectionDetailsProps) {
  "use memo";

  const command = props.launchCommand?.length ? props.launchCommand : null;
  const clientConfig = command ? uiControlClientConfig(command, props.environment) : null;
  const opencodeConfig = command ? uiControlOpencodeConfig(command, props.environment) : null;

  return (
    <div className="space-y-4">
      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>How to connect another client</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-2 text-sm leading-relaxed text-muted-foreground">
            <div>JuggleWork desktop starts a private localhost bridge automatically.</div>
            <div>Your MCP client starts <span className="font-mono text-card-foreground">jugglework-ui-mcp</span> over stdio; the wrapper discovers the bridge and proxies UI tools to it.</div>
            <div>Do not point clients at the random localhost bridge URL directly.</div>
            {!command ? <div>The bundled launch command is unavailable. Restart or reinstall JuggleWork before copying a client configuration.</div> : null}
          </div>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>Claude Desktop, Codex, Cursor</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[180px] overflow-x-auto rounded-xl border border-border p-3 text-xs leading-relaxed text-card-foreground">
            <code>{clientConfig ?? "Bundled launch command unavailable."}</code>
          </pre>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>OpenCode</CardTitle>
        </CardHeader>
        <CardContent>
          <pre className="max-h-[180px] overflow-x-auto rounded-xl border border-border p-3 text-xs leading-relaxed text-card-foreground">
            <code>{opencodeConfig ?? "Bundled launch command unavailable."}</code>
          </pre>
        </CardContent>
      </Card>

      <Card variant="outline" size="sm">
        <CardHeader>
          <CardTitle>Discovery</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="relative overflow-hidden rounded-xl bg-clip-padding before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-xl)-1px)] before:border before:border-border">
            <Table className="text-xs">
              <TableBody>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 w-40 py-2 text-xs font-medium">
                    Production discovery file
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">~/Library/Application Support/com.juggleai.jugglework/jugglework-ui-control.json</span>
                  </TableCell>
                </TableRow>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                    Dev discovery file
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">~/Library/Application Support/com.juggleai.jugglework.dev/jugglework-ui-control.json</span>
                  </TableCell>
                </TableRow>
                <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                  <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                    Override
                  </TableCell>
                  <TableCell className="py-2 whitespace-normal">
                    <span className="font-mono text-xs break-all">JUGGLEWORK_UI_CONTROL_DISCOVERY=/path/to/jugglework-ui-control.json</span>
                  </TableCell>
                </TableRow>
                {props.environment?.JUGGLEWORK_UI_CONTROL_DISCOVERY ? (
                  <TableRow className="*:border-border hover:bg-transparent [&>:not(:last-child)]:border-r">
                    <TableCell className="bg-muted/50 py-2 text-xs font-medium">
                      Current override
                    </TableCell>
                    <TableCell className="py-2 whitespace-normal">
                      <span className="font-mono text-xs break-all">{props.environment.JUGGLEWORK_UI_CONTROL_DISCOVERY}</span>
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
