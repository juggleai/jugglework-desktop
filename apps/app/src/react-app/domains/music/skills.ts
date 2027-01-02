// Static imports keep the entire skill set inside the verified studio module.
// Neither a skill name nor a path is resolved from conversation text.
import producer from "./skills/music-producer/SKILL.md?raw";
import writer from "./skills/lyrics-writer/SKILL.md?raw";
import structure from "./skills/song-structure/SKILL.md?raw";
import style from "./skills/music-style/SKILL.md?raw";
import prompt from "./skills/music-prompt/SKILL.md?raw";
import arranger from "./skills/music-arranger/SKILL.md?raw";
import theory from "./skills/music-theory/SKILL.md?raw";
import instrumental from "./skills/instrumental-composer/SKILL.md?raw";
import vocal from "./skills/vocal-director/SKILL.md?raw";
import reviewer from "./skills/music-reviewer/SKILL.md?raw";
import revision from "./skills/music-revision/SKILL.md?raw";
import { briefSettings } from "./chat";
import { wholeSong, songProtocol } from "./song";
import type { Mode } from "./project";

function skill(id: string, zh: string, en: string, source: string) {
  const match = /^---\nname: ([a-z-]+)\ndescription: ([^\n]+)\n---\n+([\s\S]+)$/.exec(source.replaceAll("\r\n", "\n"));
  if (!match || match[1] !== id || !match[3].trim()) throw Error(`invalid_skill:${id}`);
  return { id, zh, en, description: match[2], body: match[3].trim() };
}

export const skills = {
  producer: skill("music-producer", "音乐制作人", "Producer", producer),
  writer: skill("lyrics-writer", "专业作词", "Lyrics", writer),
  structure: skill("song-structure", "歌曲结构", "Structure", structure),
  style: skill("music-style", "风格设计", "Style", style),
  prompt: skill("music-prompt", "音乐提示词", "Music prompt", prompt),
  arranger: skill("music-arranger", "专业编曲", "Arrangement", arranger),
  theory: skill("music-theory", "乐理与作曲", "Music theory", theory),
  instrumental: skill("instrumental-composer", "纯音乐创作", "Instrumental", instrumental),
  vocal: skill("vocal-director", "演唱设计", "Vocal direction", vocal),
  reviewer: skill("music-reviewer", "作品评审", "Review", reviewer),
  revision: skill("music-revision", "精准改稿", "Revision", revision),
};
export type SkillKey = keyof typeof skills;
const cues = {
  writer: /填词|作词|歌词|副歌|主歌|押韵|韵脚|\b(?:lyrics?|chorus|verse|rhyme)\b/i,
  structure: /歌曲结构|段落结构|曲式|前奏|间奏|尾奏|桥段|小节|转场|\b(?:song structure|bridge|intro|outro|bars?)\b/i,
  style: /曲风|风格|流派|音色|爵士|民谣|摇滚|电子乐|\b(?:style|genre|timbre|jazz|folk|rock)\b/i,
  prompt: /提示词|生成描述|\bprompts?\b/i,
  arranger: /编曲|配器|乐器|伴奏|鼓组|贝斯|钢琴|吉他|弦乐|\b(?:arrange(?:ment)?|orchestration|instruments?|drums?|guitar|bass|piano)\b/i,
  theory: /作曲|旋律|乐理|调性|调式|和弦|和声|节拍|拍号|节奏|速度|\b(?:chords?|harmony|melody|rhythm|theory|tempo|time signature)\b|bpm\b/i,
  instrumental: /配乐|器乐|纯音乐|背景音乐|无缝循环|游戏音乐|环境音乐|\b(?:instrumental|soundtrack|bgm|background music|game music|ambient music)\b/i,
  vocal: /演唱|唱法|怎么唱|人声|男声|女声|换气|咬字|气声|音域|\b(?:sing|singing|vocals?|singer|breathing)\b/i,
  reviewer: /评审|评价|点评|评分|评估|分析|检查|打分|挑毛病|优缺点|\b(?:review|critique|evaluate|assess|analyze|analyse|rate)\b/i,
  revision: /改|替换|重写|润色|调整|优化|\b(?:rewrite|revise|edit|change|replace|adjust|improve)\b/i,
};
const topic = /音乐|歌曲|这首歌|曲子|曲风|编曲|配器|节拍|和弦|和声|旋律|乐理|调性|拍号|歌词|主歌|副歌|唱法|演唱|配乐|器乐|小样|\b(?:music|song|lyrics?|chorus|verse|vocals?|melody|chords?|harmony|arrangement|instrumental|soundtrack|bgm|tempo)\b/i;
const consult = /建议|如何|怎么|怎样|能否|适合|是否|思路|方案|设计|推荐|给出|讲解|解释|[?]|\b(?:suggest|how|what|design|recommend|explain|plan|advise)\b/i;
const clean = (request: string) => request.trim().normalize("NFKC").replace(/“[^”]*”|「[^」]*」|"[^"]*"/g, "…");

// Discussion is opt-in by topic, even with a visible project. Never allow a
// review or prompt request to escalate to a draft write just because it says “改”.
export function musicAdvice(request: string) {
  const s = clean(request);
  if (/^[!/[<]|\[jugglework:|文件|代码|网页|文档|下载|脚本|翻译|\b(?:code|file|website|document|download|translate)\b/i.test(s)) return false;
  return topic.test(s) && (cues.reviewer.test(s) || cues.prompt.test(s) || consult.test(s) ||
    /怎么唱|配器|演唱指导|唱法指导|编曲思路|换气|给.{0,8}编曲|(?:副歌|主歌|歌词).{0,12}(?:更有|再有|记忆点|更押韵|更好唱)/.test(s));
}

type Purpose = "create" | "advice" | "edit" | "song";
export function skillPlan(request: string, purpose: Purpose, mode: Mode = briefSettings(request).mode, fields: string[] = []) {
  const text = clean(request);
  const creation = purpose === "create" || purpose === "song";
  const edit = purpose === "edit";
  const noVoice = mode === "instrumental" || (!creation && briefSettings(text).mode === "instrumental");
  const review = cues.reviewer.test(text);
  const promptOnly = cues.prompt.test(text);
  const focused = /只(?:要|写|做|需|给)|仅(?:写|做|需)|\bonly\b/i.test(text) || cues.revision.test(text) || consult.test(text) ||
    (cues.writer.test(text) && !/歌曲|首歌|\bsong\b/i.test(text)) || /歌曲结构|song structure/i.test(text);
  const broad = creation && !review && !promptOnly && !focused && (noVoice ||
    /创作|写一?首|做一?首|歌曲|一首歌|\b(?:compose|song)\b/i.test(text) || !Object.values(cues).some(rule => rule.test(text)));
  const keys = new Set<SkillKey>();
  if (broad) {
    keys.add("producer"); keys.add("style"); keys.add("structure"); keys.add("arranger");
    if (noVoice) keys.add("instrumental");
    else { keys.add("writer"); keys.add("vocal"); }
  }
  if (creation && wholeSong(request)) { keys.add("writer"); keys.add("structure"); }
  if (noVoice && !edit && !review) keys.add("instrumental");
  for (const key of Object.keys(cues) as (keyof typeof cues)[]) {
    if (!cues[key].test(text)) continue;
    if (noVoice && (key === "writer" || key === "vocal")) continue;
    if (!noVoice && key === "instrumental" && /伴奏|人声|演唱|歌曲|不是纯音乐|不要纯音乐|not (?:an? )?instrumental/i.test(text)) continue;
    if (key === "revision" && (review || promptOnly) && !edit) continue;
    keys.add(key);
  }
  if (purpose === "advice" && !review && /记忆点|更押韵|更好唱/.test(text)) keys.add("revision");
  if (edit) {
    keys.add("revision");
    if (fields.includes("bpm")) keys.add("theory");
    if (fields.includes("style")) keys.add("style");
    if (fields.includes("text")) keys.add(mode === "lyrics" ? "writer" : noVoice ? "instrumental" : "producer");
  }
  if (!keys.size) keys.add("producer");
  const instructions = [...keys].map(k => `【${skills[k].id}】\n${skills[k].body}`).join("\n");
  const delivery = purpose === "song" ? songProtocol : edit ? "仅按上方本轮允许的字段和工具协议处理，技能不扩大权限。没有允许字段时不调用工具。"
    : "本轮只在聊天中输出文字，不调用任何工具，不改写项目。" + (review ? "只评审用户提供的材料，不自行重写。"
    : promptOnly ? "按要求给出可复制的音乐描述。" : broad ? "给出精炼的创作方案（主题、速度与律动、结构、配器），并提供" +
      (noVoice ? "器乐动机及场景衔接，不写歌词。" : "有明确段落标注的原创歌词和演唱建议。") : "只回答用户指定的任务。");
  return { keys: [...keys], instruction: ["以下是本轮内置音乐技能，按需综合执行，不逐个介绍技能，不加载其他技能。使用用户的语言。", instructions,
    "仅做原创，禁止复现受保护作品。仅依据用户主动提供的内容，不假定看到私有草稿。方案和本地八小节器乐参考是两回事，不能声称已合成演唱、试听或导出。", delivery].join("\n") };
}
