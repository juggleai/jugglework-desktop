import { useEffect, useState } from "react";
import { CircleCheckBig, Ellipsis, Lightbulb, List, Loader2, MessageCircle } from "lucide-react";
import { desktopBridge } from "@/app/lib/desktop";
import type { SkillHubSkill } from "@/app/lib/desktop-types";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { t } from "@/i18n";
import type { SkillItem } from "../mcp-view";
import { SkillAvatar } from "./skill-avatar";

/** 将市场展示信息附加到实际安装清单，保留本地技能的名称、路径和作用域。 */
export function useSkillHubCatalog(open: boolean, projectDir: string, skills: SkillItem[]) {
  const [entries, setEntries] = useState<Map<string, SkillHubSkill>>(new Map());
  useEffect(() => {
    if (!open || !skills.length) return;
    let active = true;
    const targets = skills.filter((item) => item.path && !item.ownerPluginId && item.sourceKind !== "public")
      .map(({ name, path, scope }) => ({ name, path, scope }));
    void desktopBridge.skillhubInstalled(projectDir, targets).then((items) => {
      if (active) setEntries(new Map(items.map((item) => [item.path, item.skill])));
    }).catch(() => { if (active) setEntries(new Map()); });
    return () => { active = false; };
  }, [open, projectDir, skills]);
  return entries;
}

/** 将技能和提示词带回打开面板的会话，不自动发送。 */
export type TrySkill = (skill: SkillHubSkill, prompt: string) => void;

/** 技能中心和本地管理共用的详情弹窗。安装和试用由当前作用域的宿主处理。 */
export function SkillHubDetail({ skill, installed, busy, disabled, error, onClose, onInstall, onTry, onLocal, onUninstall }: {
  skill: SkillHubSkill;
  installed: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onClose: () => void;
  onInstall?: () => void;
  onTry?: TrySkill;
  onLocal?: () => void;
  onUninstall?: () => void;
}) {
  const examples = Array.isArray(skill.catalog?.examples)
    ? skill.catalog.examples.filter((value) => typeof value === "string" && value.trim()).slice(0, 3)
    : [];
  const version = skill.headlineVersion?.version;
  const installs = skill.catalog?.installs;
  const canTry = Boolean(onTry && !disabled && !busy);
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent overlayClassName="bg-black/15 backdrop-blur-sm" className="block max-h-[90vh] overflow-y-auto rounded-3xl sm:max-w-[640px]">
        <div className="flex items-start gap-4 pr-8">
          <SkillAvatar name={skill.displayName} icon={skill.catalog?.icon} sizeClass="size-[68px]" className="rounded-2xl" />
          <div className="min-w-0">
            <DialogTitle className="break-words text-xl font-semibold">{skill.displayName}</DialogTitle>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {!installed && onInstall ? (
                <Button size="sm" className="px-6" disabled={busy} onClick={onInstall}>
                  {busy && <Loader2 className="size-4 animate-spin" />}
                  {t(busy ? "project_extensions.installing" : "skills.install")}
                </Button>
              ) : null}
              {onTry ? (
                <Button size="sm" className="px-5" variant={installed ? "default" : "secondary"} disabled={!canTry}
                  onClick={() => onTry(skill, examples[0] ?? skill.summary ?? "")}>
                  {t("project_extensions.try_skill")}
                </Button>
              ) : installed ? <span className="text-dls-secondary">{t("ext_card.installed")}</span> : null}
              {installed && (onLocal || onUninstall) ? (
                <DropdownMenu>
                  <DropdownMenuTrigger render={<Button size="icon-sm" variant="secondary" aria-label={t("artifact.more")} />}>
                    <Ellipsis className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {onLocal && <DropdownMenuItem onClick={onLocal}>{t("project_extensions.local_detail")}</DropdownMenuItem>}
                    {onUninstall && <DropdownMenuItem onClick={onUninstall}>{t("project_extensions.uninstall")}</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              {disabled && <span className="text-xs text-dls-secondary">{t("connect.workspace_disabled_here")}</span>}
            </div>
          </div>
        </div>
        {error && <p role="alert" className="mt-4 text-destructive">{error}</p>}
        {skill.summary && <p className="mt-6 text-sm">{skill.summary}</p>}
        {(version || installs != null) && (
          <div className="mt-8 flex border-y border-dls-border py-4 text-center text-xs text-dls-secondary">
            {version && <div className="flex-1"><b className="mb-1 block text-base font-semibold text-dls-text">v{version.replace(/^v/, "")}</b>{t("project_extensions.version")}</div>}
            {installs != null && <div className="flex-1"><b className="mb-1 flex items-center justify-center gap-1 text-base font-semibold text-dls-text"><CircleCheckBig className="size-4" />{installs.toLocaleString()}</b>{t("project_extensions.installs")}</div>}
          </div>
        )}
        {examples.length > 0 && <>
          <h3 className="mb-4 mt-8 flex items-center gap-1 text-base font-semibold"><Lightbulb className="size-4" />{t("project_extensions.examples")}</h3>
          {examples.map((prompt, index) => (
            <button key={index} type="button" disabled={!canTry} onClick={() => onTry?.(skill, prompt)}
              className="group mt-3 flex min-h-[50px] w-full items-center justify-between gap-3 rounded-2xl bg-muted/60 px-5 py-3 text-left enabled:cursor-pointer enabled:hover:bg-muted">
              {prompt}
              {onTry && <span className="flex shrink-0 items-center gap-1 text-xs text-dls-secondary">
                <span className="hidden group-hover:inline group-focus-visible:inline">{t("project_extensions.try_skill")}</span><MessageCircle className="size-4" />
              </span>}
            </button>
          ))}
        </>}
        <h3 className="mb-4 mt-8 flex items-center gap-1 text-base font-semibold"><List className="size-4" />{t("navigation.more")}</h3>
        <p className="break-all rounded-2xl bg-muted/60 px-4 py-3 text-dls-secondary">ID: {skill.catalog?.id ?? skill.slug}</p>
      </DialogContent>
    </Dialog>
  );
}
