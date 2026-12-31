/** @jsxImportSource react */
import { useState } from "react";
import { cn } from "@/lib/utils";

const AVATAR_PALETTE = [
  "bg-blue-3 text-blue-11",
  "bg-green-3 text-green-11",
  "bg-amber-3 text-amber-11",
  "bg-purple-3 text-purple-11",
  "bg-pink-3 text-pink-11",
  "bg-cyan-3 text-cyan-11",
  "bg-orange-3 text-orange-11",
  "bg-indigo-3 text-indigo-11",
];

function hashString(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return Math.abs(hash);
}

function initialOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  // 取首个「字母/数字/CJK」字符作为头像文字。
  const match = trimmed.match(/[\p{L}\p{N}]/u);
  return (match ? match[0] : trimmed[0]).toUpperCase();
}

/**
 * 技能头像，加载失败时使用按名称配色的首字母。
 * @param icon 市场图标地址或本地缓存
 * @param name 技能名称，用于生成首字母与配色
 * @param sizeClass 尺寸类名（默认 size-8）
 */
export function SkillAvatar({ name, icon, sizeClass = "size-8", className }: {
  name: string;
  icon?: string;
  sizeClass?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<string>();
  if (icon && icon !== failed && /^(https:\/\/|data:image\/)/i.test(icon)) {
    return <img src={icon} alt="" referrerPolicy="no-referrer" onError={() => setFailed(icon)}
      className={cn("shrink-0 rounded-lg border border-dls-border bg-white object-contain", sizeClass, className)} />;
  }
  const palette = AVATAR_PALETTE[hashString(name) % AVATAR_PALETTE.length];
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg text-sm font-semibold",
        sizeClass,
        palette,
        className,
      )}
      aria-hidden
    >
      {initialOf(name)}
    </span>
  );
}
