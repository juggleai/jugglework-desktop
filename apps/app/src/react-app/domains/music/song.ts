import { briefSettings } from "./chat";

export const sectionNames = {
  verse: ["主歌", "Verse"], prechorus: ["预副歌", "Pre-chorus"], chorus: ["副歌", "Chorus"],
  bridge: ["桥段", "Bridge"], intro: ["前奏", "Intro"], outro: ["尾声", "Outro"],
} as const;
export type Section = keyof typeof sectionNames;
export const sections = Object.keys(sectionNames) as Section[];
export const scoreNames = [
  ["叙事与意象", "Story & imagery"], ["韵律与字调", "Rhyme & tone"], ["可唱性", "Singability"],
  ["Hook", "Hook"], ["风格与原创表达", "Style & originality"],
];
export const validScores = (v: unknown): v is number[] => Array.isArray(v) && v.length === scoreNames.length &&
  v.every(n => Number.isInteger(n) && n >= 0 && n <= 20);

// Only explicit whole-song creation gets a write-capable first turn. Quoted
// material, advice, excerpts and planning requests are not write authority.
export function wholeSong(request: string) {
  const s = request.normalize("NFKC").replace(/“[^”]*”|「[^」]*」|"[^"]*"/g, " ").trim();
  if (!s || briefSettings(request).mode === "instrumental") return false;
  const discussion = /\[jugglework:|提示词|如何|怎么|讲解|举例|示例|评审|点评|分析|改写|润色|翻译|续写|修改|重写|\b(?:prompt|review|critique|translate|rewrite|edit|how to|outline)\b/i;
  const decline = /(?:不(?:要|用|必|想|打算|需要)?|别|无需)(?:帮我|自动)?(?:写(?!得|成)|作词|创作|填词|生成|保存|导入)|只在聊天|\b(?:don't|do not|no lyrics)\b/i;
  const limited = /(?:只|仅|先).{0,10}(?:主歌|预?副歌|桥段|开头|结尾|Hook|方案|大纲|思路|结构|建议|编曲|曲谱|旋律|歌名|标题)|(?:一段|几句|[一两三四五六七八九十\d]+句)(?:原创)?歌词|\b(?:only (?:a |the )?(?:chorus|verse|bridge)|one stanza)\b/i;
  if (discussion.test(s) || decline.test(s) || limited.test(s)) return false;
  const full = /整首|完整(?:版)?(?:的)?(?:歌|词)|一首|(?:写|作|来|做)首|\b(?:full|complete)\s+(?:song|lyrics)\b/i.test(s);
  if (!full && /主歌|副歌|桥段|一段|几句|片段|开头|结尾|\b(?:verse|chorus|bridge|snippet)\b/i.test(s)) return false;
  const subject = /歌词|作词|填词|歌曲|首歌|中文歌|英文歌|\b(?:song|lyrics)\b/i.test(s);
  const create = /写|作词|填词|创作|原创|生成|做一?首|来一?首|\b(?:write|compose|create|draft|make)\b/i.test(s);
  if (!create && /评分|打分|评价|评估|检查|推荐|建议|\b(?:rate|evaluate|suggest)\b/i.test(s)) return false;
  return (subject && (create || full)) || (full && create && /歌|民谣|说唱|摇滚|流行曲|国风|主题曲/.test(s));
}

export const songProtocol = `本轮是为用户新建的空白歌词页创作整首原创歌词。按要求完成两轮自评打磨，只交付定稿。调用一次 jugglework_workshop_plan，command 为单个 JSON 对象序列化成的字符串，最多8192字符。仅含以下四个键：
op 固定为 "writeSong"；title 是不超过80字的歌名；parts 是按演唱顺序排列的2至32个对象，每个对象只能有 kind 和 text。kind 仅可为 ${sections.join("、")}，至少有主歌 verse 和副歌 chorus，各段 text 是完整歌词字符串，用换行分行，重复副歌也要写全，不加段名、演唱提示、占位符或说明。scores 为定稿五项自评分组成的整数数组，每项0至20，顺序：${scoreNames.map(([name]) => name).join("、")}。不传总分、ID、速度、路径或其他参数。
工具只提交定稿供桌面校验。随后在聊天中按段展示同一份歌词，不声称写入成功。若不应创作或需要澄清，则不调用工具。若本轮无法使用工具，直接以纯文本输出定稿：首行《歌名》，每段用独占一行的 [主歌1]、[预副歌]、[副歌]、[桥段] 等标注，歌词逐行写全。说明与评分另起标题放在最后，不要输出 JSON 或模拟工具调用。`;

function exact(value: unknown, fields: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype ||
    Reflect.ownKeys(value).length !== fields.length || !fields.every(k => Object.getOwnPropertyDescriptor(value, k)?.value !== undefined)) throw Error("invalid_song");
}
function words(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|\[jugglework:|^(?:同上|副歌同上|重复副歌|略|待填|repeat chorus|[.…。]+)$/i.test(value.trim())) throw Error("invalid_song");
  return value.trim().replace(/\r\n?/g, "\n");
}
export function parseSong(command: unknown) {
  exact(command, ["op", "title", "parts", "scores"]);
  if (command.op !== "writeSong" || !Array.isArray(command.parts) || command.parts.length < 2 || command.parts.length > 32 || !validScores(command.scores)) throw Error("invalid_song");
  const title = words(command.title, 80);
  if (title.includes("\n") || JSON.stringify(command).length > 8192) throw Error("invalid_song");
  const parts = command.parts.map((p: unknown) => {
    exact(p, ["kind", "text"]);
    const kind = sections.find(k => k === p.kind);
    if (!kind) throw Error("invalid_song");
    return { kind, id: crypto.randomUUID(), text: words(p.text, 5000) };
  });
  if (!parts.some(p => p.kind === "verse") || !parts.some(p => p.kind === "chorus")) throw Error("incomplete_song");
  return { title, parts, scores: [...command.scores] };
}
