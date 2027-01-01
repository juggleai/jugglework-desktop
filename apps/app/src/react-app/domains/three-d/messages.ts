import { currentLocale, t as host } from "@/i18n";
import { workshop as en } from "../../../i18n/locales/en";
import { workshop as zh } from "../../../i18n/locales/zh";

export const t: typeof host = (key, options, legacy) => {
  if (!Object.hasOwn(en, key)) return host(key, options, legacy);
  const locale = typeof options === "string" ? options : options?.lng ?? currentLocale();
  const params = legacy ?? (typeof options === "object" ? options : undefined);
  const messages: typeof en | Record<keyof typeof en, string> = locale === "zh" ? zh : en;
  return messages[key as keyof typeof en].replace(/\{(\w+)\}/g, (match, name) => String(params?.[name] ?? match));
};
