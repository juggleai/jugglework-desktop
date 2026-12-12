import { useEffect, useRef, useState } from "react";
import { Check, CircleCheckBig, Loader2, Plus, Search } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { desktopBridge } from "@/app/lib/desktop";
import type { SkillHubSkill } from "@/app/lib/desktop-types";
import { t } from "@/i18n";
import type { SkillItem } from "../mcp-view";
import { SkillAvatar } from "./skill-avatar";
import { SkillHubDetail, type TrySkill } from "./skill-hub-detail";

type HubTab = "recommended" | "skillhub" | "installed";
type Props = {
  open: boolean;
  projectDir?: string;
  scope?: "project" | "global";
  skills: SkillItem[];
  catalog: Map<string, SkillHubSkill>;
  disabledNames?: string[];
  onClose: () => void;
  onInstalled: (result: { installedCount: number; failedCount: number }) => Promise<SkillItem[] | void>;
  onTry?: TrySkill;
  onLocal: (skill: SkillItem) => void;
  onUninstall?: (skill: SkillItem) => void;
};

// 服务端清单返回 SKILL.md 路径，桌面清单和安装结果返回目录。
function installedDirectory(item: SkillItem) {
  if (item.ownerPluginId || item.sourceKind === "plugin" || item.sourceKind === "public") return "";
  return item.path.replace(/[/\\]SKILL\.md$/, "");
}

/** 技能中心。已安装页直接使用宿主的完整清单，切换搜索或分页不会丢失批量选择。 */
export function SkillHubModal(props: Props) {
  return props.open ? <SkillHubBrowser key={props.projectDir} {...props} /> : null;
}

function SkillHubBrowser({ projectDir, scope = "project", skills, catalog, disabledNames, onClose, onInstalled, onTry, onLocal, onUninstall }: Props) {
  const [tab, setTab] = useState<HubTab>("skillhub");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<SkillHubSkill[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Map<string, SkillHubSkill> | null>(null);
  const [busy, setBusy] = useState("");
  const [installError, setInstallError] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillHubSkill | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (tab === "installed") return;
    let active = true;
    setLoading(true);
    setError(null);
    if (!page) setItems([]);
    const timer = setTimeout(async () => {
      try {
        const result = await desktopBridge.skillhubSearch({
          q: query.trim(), sort: tab === "recommended" ? "downloads" : "newest", page, size: 12,
        });
        if (!active) return;
        setTotal(result.total);
        setItems((prev) => page ? [...prev, ...result.items] : result.items);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (active) setLoading(false);
      }
    }, query && !page ? 300 : 0);
    return () => { active = false; clearTimeout(timer); };
  }, [query, tab, page]);

  const [recent, setRecent] = useState(new Map<string, SkillHubSkill>());
  const installed = tab === "installed";
  const keyword = query.trim().toLowerCase();
  // 缓存读回前，使用刚安装条目的信息。独立技能与插件同名时只关联独立技能。
  const entryFor = (item: SkillItem) => catalog.get(item.path) ?? recent.get(installedDirectory(item));
  const local = new Map<string, SkillItem>();
  for (const item of skills) {
    if (!local.has(item.name) || entryFor(item)) local.set(item.name, item);
  }
  const rows = installed
    ? skills.map((item) => {
        const skill: SkillHubSkill = entryFor(item) ?? {
          id: 0, slug: item.name, namespace: "", displayName: item.name, summary: item.description,
        };
        return { skill, match: item };
      }).filter(({ skill }) => [skill.displayName, skill.summary, skill.slug]
        .some((value) => value?.toLowerCase().includes(keyword)))
    : items.map((skill) => ({ skill, match: local.get(skill.slug) }));

  // 安装目录按 slug 唯一，不能用可能重复的中文展示名判定已安装。
  const install = async (targets: SkillHubSkill[], prompt?: string) => {
    if (busy || !targets.length) return;
    setInstallError(null);
    const failures: string[] = [];
    const successes = new Map<string, SkillHubSkill>();
    try {
      for (const skill of targets) {
        if (!mounted.current) return;
        if (local.has(skill.slug)) continue;
        setBusy(skill.slug);
        try {
          // 包已落盘但清单刷新失败时，重试仅刷新，避免覆盖已写入的技能。
          const pending = [...recent].find(([, item]) => item.slug === skill.slug);
          if (pending) {
            if (pending[1].namespace !== skill.namespace) throw new Error(t("project_extensions.name_taken"));
            successes.set(...pending);
          } else {
            const result = await desktopBridge.skillhubInstall({
              projectDir, scope, namespace: skill.namespace, slug: skill.slug,
              version: skill.headlineVersion?.version, skill,
            });
            if (!result?.ok || !result.installedPath) throw new Error(result?.stderr || result?.message || t("skills.install_failed"));
            successes.set(result.installedPath, skill);
          }
          if (detail) setSelected((prev) => {
            if (!prev) return null;
            const next = new Map(prev);
            next.delete(skill.slug);
            return next;
          });
        } catch (cause) {
          failures.push(`${skill.displayName}: ${cause instanceof Error ? cause.message : String(cause)}`);
        }
      }
      if (!mounted.current) return;
      if (successes.size) {
        setRecent((prev) => new Map([...prev, ...successes]));
        const inventory = await onInstalled({ installedCount: successes.size, failedCount: failures.length });
        if (scope === "project") {
          for (const [path, skill] of successes) {
            if (!inventory || !inventory.some((item) => item.scope !== "global" && item.name === skill.slug && installedDirectory(item) === path)) {
              throw new Error(t("project_extensions.not_ready"));
            }
          }
        }
      }
      if (!mounted.current) return;
      if (!detail) setSelected(null);
      if (failures.length) setInstallError(failures.join("\n"));
      else if (prompt !== undefined && successes.size) onTry?.(targets[0]!, prompt);
      else if (scope === "global" || (selected && !detail)) onClose();
    } catch (cause) {
      setInstallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy("");
    }
  };

  const toggle = (skill: SkillHubSkill) => {
    if (!selected) {
      void install([skill]);
      return;
    }
    const next = new Map(selected);
    if (next.has(skill.slug)) next.delete(skill.slug);
    else next.set(skill.slug, skill);
    setSelected(next);
  };
  const current = detail && local.get(detail.slug);
  const currentCatalog = current && entryFor(current);
  const conflict = current && currentCatalog?.namespace !== detail?.namespace;
  const trySkill: TrySkill = (skill, prompt) => {
    if (current) onTry?.(skill, prompt);
    else void install([skill], prompt);
  };
  const openDetail = (skill: SkillHubSkill, item?: SkillItem) => {
    setInstallError(null);
    if (!skill.namespace && item) return onLocal(item);
    setDetail(skill);
  };
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="flex h-[85vh] max-h-[85vh] flex-col sm:max-w-[1100px]">
        <DialogHeader className="flex-row flex-wrap items-center gap-3 space-y-0 pr-8">
          <DialogTitle>{t("project_extensions.skill_hub_title")}</DialogTitle>
          <div className="relative w-52">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-dls-secondary" />
            <input value={query} onChange={(event) => { setPage(0); setQuery(event.currentTarget.value); }}
              placeholder={t("project_extensions.search_skills")}
              className="w-full rounded-lg border border-dls-border bg-dls-surface py-1.5 pl-8 pr-3 text-sm text-dls-text" />
          </div>
          <div className="flex gap-1">
            {(["recommended", "skillhub", "installed"] as const).map((key) => (
              <Button key={key} aria-pressed={tab === key} variant={tab === key ? "secondary" : "ghost"} size="sm"
                onClick={() => { if (key !== tab) { setPage(0); setTab(key); setInstallError(null); } }}>
                {t(`project_extensions.tab_${key}`)}{key === "installed" && ` (${skills.length})`}
              </Button>
            ))}
          </div>
          {!installed && <Button variant="outline" size="sm" className="ml-auto" disabled={!!busy}
            onClick={() => setSelected(selected ? null : new Map())}>
            {t(selected ? "common.cancel" : "project_extensions.batch")}
          </Button>}
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!installed && error ? <p role="alert" className="py-8 text-center text-destructive">{error}</p>
            : !rows.length && (installed || !loading) ? <p className="py-8 text-center text-dls-secondary">{t("project_extensions.no_skills_found")}</p>
            : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {rows.map(({ skill, match }) => {
                const taken = !installed && match && entryFor(match)?.namespace !== skill.namespace;
                const checked = !match && selected?.get(skill.slug)?.namespace === skill.namespace;
                const label = taken ? t("project_extensions.name_taken") : match ? t("ext_card.installed") : t("skills.install");
                return (
                  <div key={installed ? match?.path || skill.slug : `${skill.namespace}/${skill.slug}`} className="relative rounded-2xl border border-dls-border bg-dls-surface hover:border-dls-border-hover">
                    <button type="button" disabled={!!busy} onClick={() => openDetail(skill, match)}
                      className="flex h-full w-full flex-col gap-4 rounded-2xl p-4 text-left hover:bg-muted/30">
                      <span className="flex w-full items-center gap-3 pr-8">
                        <SkillAvatar name={skill.displayName} icon={skill.catalog?.icon} sizeClass="size-12" className="rounded-xl" />
                        <span className="min-w-0">
                          <span className="block truncate font-semibold">{skill.displayName}</span>
                          <span className="mt-1 block truncate text-xs text-dls-secondary">{skill.summary}</span>
                        </span>
                      </span>
                      <span className="flex w-full items-center gap-1 text-xs text-dls-secondary">
                        {skill.catalog?.installs != null && <><CircleCheckBig className="size-3.5" />{t("project_extensions.installs")} {skill.catalog.installs.toLocaleString()}</>}
                        {match && <span className={cn("ml-auto", !taken && "text-green-11")}>{taken ? label : t(match.scope === "global" ? "project_extensions.scope_global" : "project_extensions.scope_workspace")}</span>}
                      </span>
                    </button>
                    <button type="button" hidden={!!taken} disabled={!!busy} title={label} aria-label={`${label} ${skill.displayName}`}
                      aria-pressed={selected && !match ? checked : undefined}
                      onClick={() => match ? openDetail(skill, match) : toggle(skill)}
                      className={cn("absolute right-3 top-3 grid size-7 place-items-center rounded-lg bg-muted hover:bg-muted/70",
                        taken && "hidden", match && !taken && "bg-green-3 text-green-11", selected && !match && "border border-dls-border", checked && "bg-primary text-primary-foreground")}>
                      {busy === skill.slug ? <Loader2 className="size-4 animate-spin" /> : match || checked ? <Check className="size-4" /> : !selected && <Plus className="size-4" />}
                    </button>
                  </div>
                );
              })}
            </div>}
          {!installed && loading && <Loader2 className="mx-auto my-5 size-5 animate-spin" />}
          {!installed && !loading && !error && items.length < total && (
            <div className="flex justify-center py-3"><Button variant="outline" size="sm" onClick={() => setPage(page + 1)}>{t("project_extensions.load_more")}</Button></div>
          )}
        </div>
        {!detail && installError && <p role="alert" className="whitespace-pre-wrap text-destructive">{installError}</p>}
        {selected && <div className="flex items-center justify-between border-t border-dls-border pt-3">
          <span>{t("project_extensions.selected_count", { count: selected.size })}</span>
          <Button disabled={!!busy || !selected.size} onClick={() => void install([...selected.values()])}>
            {t(busy ? "project_extensions.installing" : "skills.install")}
          </Button>
        </div>}
        {detail && <SkillHubDetail skill={currentCatalog && !conflict ? currentCatalog : detail}
          installed={!!current && !conflict} busy={!!busy} error={conflict ? t("project_extensions.name_taken") : installError}
          disabled={disabledNames?.includes(detail.slug)}
          onClose={() => { setDetail(null); setInstallError(null); }}
          onInstall={current ? undefined : () => void install([detail])}
          onTry={onTry && !conflict ? trySkill : undefined}
          onLocal={current && !conflict ? () => onLocal(current) : undefined}
          onUninstall={!conflict && current && current.scope !== "global" && onUninstall ? () => onUninstall(current) : undefined}
        />}
      </DialogContent>
    </Dialog>
  );
}
