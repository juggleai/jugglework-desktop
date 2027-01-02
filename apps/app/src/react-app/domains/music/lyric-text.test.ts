// @ts-ignore Colocated tests execute in Bun.
import { expect, test } from "bun:test";
import { parseLyricText } from "./lyric-text";

const verse = "我把影子折成纸尺\n量过门前一寸春";
const chorus = "小巷把脚步还给我\n一声比一声认真";
const body = `[主歌1]\n${verse}\n【副歌】\n${chorus}`;
const song = `《纸尺》\n${body}`;

test("中文标题、段落和重复副歌按原次序保留，提示与点评不占歌词行", () => {
  const input = `好的，下面是定稿：
  # **歌名：《纸尺》**
  曲风：民谣
  **【主歌一】**
  （轻声）我把影子折成纸尺
  量过门前一寸春（换气）
  ### 预副歌：
  风刚好路过
  **[副歌]**
  演唱提示：放开声音
  ${chorus}
  [主歌2]
  石阶记得谁的鞋纹
  雨停还留一双水印
  副歌（合唱）
  ${chorus}
  **点评**
  这里的尺子呼应了第一段。
  尾注：可再调整。`;
  expect(parseLyricText(input.replace(/\n/g, "\r\n"))).toEqual([{
    title: "纸尺", automatic: true,
    parts: [
      { kind: "verse", text: verse }, { kind: "prechorus", text: "风刚好路过" },
      { kind: "chorus", text: chorus }, { kind: "verse", text: "石阶记得谁的鞋纹\n雨停还留一双水印" },
      { kind: "chorus", text: chorus },
    ],
  }]);
});

test("English headings are whole labels, not words embedded in lyrics", () => {
  const input = `Here's the song:
  **Title:** Tin Roof Radio
  [Intro]
  Ticking in the eaves
  ## Verse 1
  (softly) A thimble for the rain
  The bridge lights blink in blue
  **Pre-Chorus**
  I turn the dial a mile
  Chorus:
  Tin roof radio
  Bring the street back home
  ### Bridge
  I tune my coat to June
  [OUTRO]
  Sing it to the drain
  Notes: Try a slower tempo.
  Count four before the first line.`;
  expect(parseLyricText(input)).toEqual([{
    title: "Tin Roof Radio", automatic: true,
    parts: [
      { kind: "intro", text: "Ticking in the eaves" },
      { kind: "verse", text: "A thimble for the rain\nThe bridge lights blink in blue" },
      { kind: "prechorus", text: "I turn the dial a mile" },
      { kind: "chorus", text: "Tin roof radio\nBring the street back home" },
      { kind: "bridge", text: "I tune my coat to June" }, { kind: "outro", text: "Sing it to the drain" },
    ],
  }]);
});

test("只从明确的标题位置取名", () => {
  for (const line of ["《纸尺》", "标题：纸尺", "# 纸尺", "**纸尺**", "### Title: 纸尺"]) {
    expect(parseLyricText(`${line}\n${body}`)[0]).toMatchObject({ title: "纸尺", automatic: true });
  }
  for (const line of ["", "纸尺", "## 原创歌词", "以下是《纸尺》的改编：", "《纸尺》\nTitle: Another Name"]) {
    expect(parseLyricText(`${line}\n${body}`)[0]).toMatchObject({ title: "", automatic: false });
  }
});

test("按维度归位，不采用总分或出现顺序", () => {
  const scores = `### 五项评分（每项20分）
    - Hook：20/20
    - **韵律与字调**：１６分
    - 风格与原创表达：18
    - 叙事与意象：0
    - 可唱性：17
    总分：71/100`;
  const english = "Scores: Style & originality: 18; Singability: 17; Story & imagery: 0; Hook: 20; Rhyme & tone: 16";
  for (const evaluation of [scores, english, "自评：0、16、17、20、18", "Scores:\n[0, 16, 17, 20, 18]"]) {
    const [candidate] = parseLyricText(`${song}\n${evaluation}`);
    expect(candidate.scores).toEqual([0, 16, 17, 20, 18]);
    expect(candidate.automatic).toBe(true);
    expect(candidate.parts.at(-1)?.text).toBe(chorus);
  }
});

test("缺项、重复、越界、小数和未标明用途的数字均不补分", () => {
  for (const suffix of ["总分：86/100", "17 18 16 15 20", "评分: 17 18 19 20", "评分: 17 18 19 20 21",
    "Scores: -1 20 19 16 14", "自评：10,12,13.5,16,20", "自评：10,12,13,16,20,18",
    "可唱性:12\nHook:20\n韵律与字调:16\n叙事与意象:17\n风格与原创表达:18\nHook:19"]) {
    const [candidate] = parseLyricText(`${song}\n${suffix}`);
    expect(candidate).not.toHaveProperty("scores");
    expect(candidate.parts.at(-1)?.text).toBe(chorus);
  }
});

test("不同版本的标题、段落和评分互不继承，全部需预览", () => {
  const input = `### 版本一：《纸尺》\n${body}\n评分: 16 18 15 19 17\n---\n**Version B**\n${body}\n## 第三版\nTitle: Paper\n${body}`;
  const candidates = parseLyricText(input);
  expect(candidates.map(c => [c.title, c.automatic, c.parts.length])).toEqual([
    ["纸尺", false, 2], ["", false, 2], ["Paper", false, 2],
  ]);
  expect(candidates[0].scores).toEqual([16, 18, 15, 19, 17]);
  expect(candidates[1]).not.toHaveProperty("scores");
  expect(parseLyricText(`${song}\n《纸灯》\n${body}`).map(c => c.automatic)).toEqual([false, false]);
  expect(parseLyricText(`${song}\n版本二\n[主歌]`)[0].automatic).toBe(false);
});

test("短段、残稿、占位符或无法归类的段落不能自动使用", () => {
  for (const input of [song.replace(verse, "门前一寸春"), song.replace(chorus, "等小巷回声"),
    `《纸尺》\n主歌\n${verse}`, `${song}\n[副歌]\n（同上）`, `${song}\n[Rap]\n再说一遍`, `${song}\n桥段`,
    `以下是歌词片段：\n${song}`, `${song}\n评分：10 11 12 13 22`]) {
    expect(parseLyricText(input)[0].automatic).toBe(false);
  }
});

test("不将段落说明、乐器提示、普通聊天和无结构段落识别成歌词", () => {
  for (const input of ["", "请解释一下主歌和副歌的区别。", `《纸尺》\n${verse}\n\n${chorus}`,
    "主歌：负责叙事\n副歌：重复主题", "[主歌]\n主歌通常用于叙事。\n建议铺垫。\n[副歌]\n副歌主要表达情绪。",
    "Verse 1\nThe verse introduces a place.\nChorus\nThe chorus should repeat the hook.",
    "[Intro]\n(Instrumental)\n[Verse]\n（轻唱）\n[Chorus]\n同上"]) {
    expect(parseLyricText(input)).toEqual([]);
  }
});

test("拒绝混入代码、宿主控制标记或不可见控制字符的整份输入", () => {
  for (const payload of ["```js\nconst n = 7;\n```", "<script>alert(1)</script>", "globalThis.bad = true",
    "[jugglework:music:v1]", "［JUGGLEWORK：workshop:v1］", "<|system|>", "\u0000", "\u202e"]) {
    expect(parseLyricText(`${song}\n点评：\n${payload}`)).toEqual([]);
  }
});

test("长文本和过多段落整体拒绝，不截断成貌似完整的单版", () => {
  for (const text of [`《${"尺".repeat(81)}》\n${body}`, `${song}\n${"灯".repeat(513)}`,
    `${song}\n${"[副歌]\n回音\n".repeat(31)}`, `${song}\n${("窗".repeat(100) + "\n").repeat(51)}`,
    `${song}\n${"\n".repeat(33000)}`]) {
    expect(parseLyricText(text)).toEqual([]);
  }
});
