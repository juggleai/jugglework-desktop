import type { Section } from "./song";
import { scoreNames, sectionNames, sections, validScores } from "./song";

export type LyricCandidate = {
  title: string;
  parts: { kind: Section; text: string }[];
  scores?: number[];
  automatic: boolean;
};

// Only compare normalized labels. Keep the author's punctuation and spelling in the result.
const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s‐‑–—-]/g, "");
const names = new Map<string, Section>([["尾奏", "outro"], ["桥", "bridge"]]);
for (const kind of sections) for (const label of sectionNames[kind]) names.set(key(label), kind);

function clean(raw: string) {
  return raw.trim().replace(/^>\s*/, "").replace(/^#{1,6}\s*/, "").replace(/^[-*+]\s+/, "")
    .replace(/\*\*|__/g, "").replace(/\s+#+$/, "").trim();
}

function section(line: string) {
  const label = line.normalize("NFKC").replace(/\([^()]*\)/g, "").trim().replace(/:$/, "").trim()
    .replace(/^\[([^\]]+)\]$|^【([^】]+)】$/, "$1$2").replace(/:$/, "").trim();
  return names.get(key(label).replace(/(?:#?\d{1,2}|[一二三四五六七八九十]{1,3}|[ab])$/, ""));
}

const version = /^(?:[【\[]\s*)?(?:(?:版本|方案|version|option|draft)\s*(?:[一二三四五六七八九十甲乙丙丁\d]{1,3}|[a-z]|one|two|three)|第?[一二三四五六七八九十甲乙丙丁a-z\d]{1,3}版)(?=$|[\s:：、.《（(【\]】—-])[\]】\s:：、.—-]*/i;
const titleLabel = /^(?:(?:歌曲名|歌名|曲名|标题|(?:song\s+)?title)\s*[:：]|[【\[](?:歌名|标题|title)[】\]]\s*[:：]?)\s*/i;
const generic = /^[【\[]?(?:原创|完整|最终|定稿|中文|英文|歌曲|正式|完整版)?(?:歌词|歌词正文|歌词定稿|正文|定稿|(?:original |song |final |full )?lyrics)[】\]]?[:：]?$/i;
const preamble = /^(?:好的[，,！!。]|以下是|下面是|这是(?:一首|为你)|为你(?:创作|写)|(?:sure[,!]|here(?:'s| is| are) |of course[,!]))/i;
const notes = /^(?:[【\[(（]\s*)?(?:开场白|尾注|注释|备注|后记|说明|创作(?:说明|思路|背景|理念|笔记|谈)|(?:歌词|歌曲)?(?:点评|评价|解析|分析|解读|说明)|修改建议|编曲建议|演唱建议|总结|如果你.*(?:我可以|我还|修改|调整)|如果需要|如需|希望你喜欢|以上是|注[:：]|(?:songwriting |writer['’]s |author['’]s )?notes?(?=[:：\]）】)]|$)|commentary\b|explanation\b|analysis\b|feedback\b|review\b|if you (?:want|need|like)\b.*\bI can|hope you (?:like|enjoy)\b)/i;
const directions = /^(?:演唱提示|演唱指导|唱法|提示|和声|男声|女声|旁白|风格|曲风|作词|作曲|编曲|节奏|速度|vocal(?: directions?| notes?| tips?)?|performance(?: notes?)?|singing tips?|style|tempo|bpm)\s*[:：]/i;
const cue = /^(?:演唱|唱法|提示|和声|旁白|独白|念白|男声|女声|合唱|轻声|轻唱|低声|低唱|轻柔|渐强|渐弱|气声|换气|停顿|高音|伴奏|间奏|钢琴|吉他|清唱|softly|whisper|spoken|instrumental|backing vocals?|sing |vocal|performance|singing)/i;
const placeholder = /^(?:同上|略|待填|省略|副歌同上|重复副歌|副歌重复|repeat chorus|same as above|\.{2,}|[…。]+|[x×]\s*\d+)$/i;
const explanation = /^(?:(?:这[一首个段]?|本)?(?:主歌|预副歌|副歌|桥段|歌词|段落|部分|首歌|里|一段|段)\s*(?:是|指|通常|应该|可以|用来|用于|负责|建议|需要|主要|通过|采用|描写|讲述|表达|体现)|(?:这里|此处)(?:写|填|可|应)|建议|(?:可以|应该|需要|通常)(?:用|写|描述|描写|表达|突出|重复|强调|有)|用于|用来|(?:the |this )?(?:verse|chorus|bridge|section|song|lyrics?)\s+(?:is|are|should|can|usually|introduces?|describes?|explains?|sets? up|tells?)\b)/i;
const discussion = /(?:如何|怎么)(?:写|创作|区分|理解)|(?:歌词|段落|歌曲)(?:结构|示例|举例)|仅供参考|(?:片段|节选|草稿)|\b(?:how to write|example|excerpt|draft|sample lyrics|song structure)\b/i;

function stripCues(line: string) {
  return line.replace(/[（(【\[]([^()（）【】\[\]]+)[）)】\]]/g, (all, text: string) =>
    cue.test(text.trim()) ? "" : all).trim();
}

const scoreHeading = /^[【\[]?(?:(?:定稿|最终|五项|歌词)?(?:自评分?|评分|打分|得分)|(?:self[- ]?)?(?:scores?|ratings?)\b)[】\]]?(?:\s*\([^)]*\))?\s*:?\s*/i;
const dimensions = scoreNames.map(pair => pair.map(s => s.toLowerCase().replace(/\s/g, "")));
const dimension = new RegExp(`(${dimensions.flat().join("|")})`, "i");
const scoreValue = /^(\d{1,2})(?:\/20)?分?$/;

// Accept a labelled five-value vector or one unambiguous value per named dimension.
// Never fill gaps from a total, nearby numbers, or another version's assessment.
function readScore(line: string, scores: Map<number, number>, afterHeading: boolean) {
  const s = line.normalize("NFKC").replace(/^\d+[.)、]\s*(?=\p{L})/u, "").trim();
  if (/^(?:总分|总计|total(?: score)?)\s*[:\d]/i.test(s)) return true;
  const heading = scoreHeading.exec(s);
  const rest = s.slice(heading?.[0].length ?? 0).replace(/[,;、\s]+(?:总分|total)\s*:?\s*\d+(?:\/100)?分?$/i, "")
    .replace(/\bAND\b/gi, "&").toLowerCase();
  const fields = rest.replace(/^\||\|$/g, "").replace(/(\d)\s+(?=\d)/g, "$1,").replace(/\s/g, "").split(dimension);
  const named = fields.length > 1 && !fields[0] && /^[:=|\d]/.test(fields[2]);
  if (!heading && !named && !(afterHeading && /^\[?\d/.test(rest))) return false;
  if (!rest) return true;

  function add(index: number, value: string) {
    const n = scoreValue.exec(value)?.[1];
    scores.set(index, scores.has(index) || n === undefined ? NaN : Number(n));
  }
  if (fields.length === 1) {
    const list = rest.replace(/^\[(.*)\]$/, "$1").trim();
    const values = /^\d{1,2}(?:\s*\/\s*\d{1,2}){4}$/.test(list) ? list.split(/\s*\/\s*/) : list.split(/\s*[,、;|]\s*|\s+/);
    values.forEach((v, i) => add(i, v));
  } else {
    if (fields[0]) scores.set(-1, NaN);
    for (let i = 1; i < fields.length; i += 2) {
      const index = dimensions.findIndex(pair => pair.includes(fields[i]));
      add(index, fields[i + 1].replace(/^[:=|]/, "").replace(/[,、;。/|]$/, ""));
    }
  }
  return true;
}

type Block = { kind: Section; lines: string[] };
function draft() {
  return { titles: new Set<string>(), blocks: [] as Block[], scores: new Map<number, number>(), uncertain: false };
}

const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b\u202a-\u202e\u2066-\u2069]|\[\s*(?:jugglework\s*:|\/?(?:inst|system|tool)\])|<\||\|>|jugglework_workshop_plan/i;
const code = /`|~~~|<\/?[a-z!][^>]*>|\b(?:javascript:|(?:eval|require|alert|fetch|Function|print)\s*\()|(?:globalThis|window|document|process|console)\.|=>|^\s*(?:[{}]|(?:const|let|var)\s+\w+\s*=|(?:function|def)\s+\w+\s*\(|["']\w+["']\s*:)/im;

export function parseLyricText(text: string): LyricCandidate[] {
  if (typeof text !== "string" || text.length > 32768 || controls.test(text.normalize("NFKC"))) return [];
  const lines = text.split(/\r\n?|[\n\u2028\u2029]/).map(s => s.trim()).filter(Boolean);
  if (lines.length > 800 || lines.some(s => s.length > 512 || code.test(s.normalize("NFKC")))) return [];

  let song = draft(), block: Block | undefined, separated = false;
  const needsReview = discussion.test(text);
  const songs = [song];
  function next() {
    song = draft();
    songs.push(song);
    block = undefined;
    separated = false;
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    let line = clean(raw);
    if (/^(?:-{3,}|_{3,}|\*{3,}|—{2,})$/.test(raw)) {
      separated = true;
      continue;
    }
    if (!line || generic.test(line) || directions.test(line)) continue;
    if (!block && preamble.test(line)) continue;
    const marker = version.exec(line);
    if (marker) {
      if (song.blocks.length || song.titles.size || song.scores.size) next();
      song.uncertain = true;
      line = line.slice(marker[0].length).trim();
      if (!line) continue;
    }
    if (discussion.test(line) && !titleLabel.test(line) && !line.startsWith("《")) continue;

    const kind = section(line);
    if (kind) {
      const restart = kind === "intro" || (kind === "verse" && !/(?:[2-9二三四五六七八九十])/.test(line));
      if (restart && (separated || song.scores.size) && song.blocks.some(b => b.kind === "chorus")) next();
      if (restart && song.blocks.some(b => b.kind === "outro" || b.kind === kind && /[1一]/.test(line))) song.uncertain = true;
      separated = false;
      block = { kind, lines: [] };
      song.blocks.push(block);
      if (song.blocks.length > 32) return [];
      continue;
    }

    const afterHeading = i > 0 && scoreHeading.test(clean(lines[i - 1]).normalize("NFKC"));
    if (readScore(line, song.scores, afterHeading) || notes.test(line)) {
      block = undefined;
      continue;
    }
    const labelled = titleLabel.test(line);
    const value = line.replace(titleLabel, "").trim().replace(/^(?:“(.+)”|"(.+)")$/, "$1$2");
    const quoted = /^《([^《》]+)》$/.exec(value);
    const heading = /^#{1,6}\s/.test(raw);
    const bold = /^(?:\*\*.+\*\*|__.+__)$/.test(raw);
    const following = section(clean(lines[i + 1] ?? ""));
    const standalone = !marker && (heading || bold) && following && (!song.blocks.length || separated ||
      ((following === "verse" || following === "intro") && song.blocks.some(b => b.kind === "chorus"))) &&
      !/[：:。！？!?【】\[\]《》（）()]/.test(line) &&
      !/歌词|示例|演唱提示|版本|备选|^(?:标题|歌名|title)$|\b(?:lyrics|alternative|version|example|draft)\b/i.test(line);
    if (labelled || quoted || standalone) {
      if (song.blocks.length) next();
      const title = (quoted?.[1] ?? value).trim();
      if (title.length > 80) return [];
      if (!title || /[《》]|^(?:待定|未命名|无标题|untitled|tbd)$/i.test(title) || placeholder.test(title)) song.uncertain = true;
      else song.titles.add(title);
      continue;
    }
    if (!block) continue;
    if (separated || heading) {
      song.uncertain = true;
      block = undefined;
      continue;
    }
    if (placeholder.test(line.replace(/^[（(【\[]|[）)】\]]$/g, "")) || explanation.test(line)) {
      song.uncertain = true;
      continue;
    }
    const lyric = stripCues(line);
    if (!lyric) continue;
    if (/^[【\[].+[】\]]$/.test(lyric)) {
      song.uncertain = true;
      block = undefined;
      continue;
    }
    if (/^[（(].+[)）]$/.test(lyric) || !/\p{L}/u.test(lyric)) continue;
    if (lyric.length > 160 || /^(?:.{1,20}[:：]|[【\[])/.test(lyric)) song.uncertain = true;
    block.lines.push(lyric);
  }

  // Count boundaries before dropping empty fragments: a broken alternative still vetoes automatic use.
  if (songs.length > 8) return [];
  const result: LyricCandidate[] = [];
  for (const { titles, blocks, scores, uncertain } of songs) {
    const parts = blocks.filter(b => b.lines.length).map(b => ({ kind: b.kind, text: b.lines.join("\n") }));
    if (parts.some(p => p.text.length > 5000) || JSON.stringify(parts).length > 8192) return [];
    if (blocks.reduce((n, b) => n + b.lines.length, 0) < 2) continue;
    const title = titles.size === 1 ? [...titles][0] : "";
    const values = scoreNames.map((_, i) => scores.get(i));
    const rated = scores.size === values.length && validScores(values);
    const automatic = songs.length === 1 && !!title && !needsReview && !uncertain && (!scores.size || rated) &&
      blocks.length === parts.length && parts.some(p => p.kind === "verse") && parts.some(p => p.kind === "chorus") &&
      blocks.every(b => (b.kind !== "verse" && b.kind !== "chorus") || b.lines.length >= 2);
    result.push({ title, parts, ...(rated ? { scores: values } : {}), automatic });
  }
  return result;
}
