import { currentLocale } from "@/i18n";
export { Studio, ProjectPicker } from "./studio";
export { chatProject, projects, snapshot, subscribe, dispose } from "./project";
export const projectActions = ["new", "switch", "rename"] as const;
export const title = () => currentLocale() === "zh" ? "音乐工坊" : "JuggleMusic";
export const description = () => currentLocale() === "zh" ? "11 项创作技能按需选用，支持分段写词、本地器乐试听与 WAV 导出。" : "11 adaptive skills for songwriting and production, local instrumental previews and WAV export.";
