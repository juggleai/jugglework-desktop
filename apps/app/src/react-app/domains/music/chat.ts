import type { Mode, Part } from "./project";

// Only labelled tempos count. A year, duration or section number is not a tempo.
function tempo(text: string) {
  const values = new Set<number>();
  for (const m of text.matchAll(/(?:bpm|tempo|速度|每分钟)\s*(?:[改调设][为到成]|[为是到:=]|to)?\s*(\d+(?:\.\d+)?)|(?<![\d.])(\d+(?:\.\d+)?)\s*(?:bpm\b|拍\s*\/\s*(?:分钟?|min))/gi)) {
    values.add(Number(m[1] ?? m[2]));
  }
  if (!values.size) return;
  const [n] = values;
  return values.size === 1 && Number.isInteger(n) ? n : NaN;
}

export function briefSettings(description: string) {
  const text = description.normalize("NFKC");
  const instrumental = /纯音乐|纯器乐|纯伴奏|(?:无|不要|不带|不含|没有|无需|不需要|去掉)(?:任何)?(?:人声|演唱|歌词)|\binstrumental\b|\b(?:no|without) (?:vocals?|singing|lyrics)\b/i;
  const vocals = /人声|男声|女声|演唱|唱歌|歌曲|首歌|填词|歌词|\b(?:singing|vocals?|lyrics|song)\b/i;
  const backing = /器乐|伴奏|配乐|背景音乐|钢琴曲|游戏音乐|环境音乐|\b(?:bgm|soundtrack|backing track|background music|game music|ambient music)\b/i;
  const song = /(?:不是|不要|不做)纯音乐|\b(?:not|no) (?:an? )?instrumental\b/i.test(text);
  const mode = !song && (instrumental.test(text) || (!vocals.test(text) && backing.test(text))) ? "instrumental" : "idea";
  const n = tempo(text);
  const bpm = n !== undefined && Number.isFinite(n) ? Math.max(70, Math.min(130, n)) : 80;
  const style = /(?:风格|style)\s*[:=]\s*([^,;。\n]{1,1024})/i.exec(text)?.[1].trim() ?? "";
  return { mode, bpm, style } as const;
}

function ordinal(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = "零一二三四五六七八九";
  const n = value.replace("两", "二");
  if (n.length === 1 && n !== "十") return digits.indexOf(n);
  if (!/^[一二三]?十[一二三四五六七八九]?$/.test(n)) return 0;
  const [tens, ones] = n.split("十");
  return digits.indexOf(tens || "一") * 10 + digits.indexOf(ones || "零");
}

// Undefined means no explicit reference; null means never fall back to a selection.
function section(text: string, parts: Part[]): Part | null | undefined {
  const numbered = [...text.matchAll(/第\s*([\d零一二两三四五六七八九十百]+)\s*段|\b(?:section|part|paragraph)\s*#?(\d+)\b|首段|末段|最后一段/gi)];
  const named = [...text.matchAll(/主歌|预副歌|副歌|桥段|前奏|尾声|尾奏|\b(?:verse|pre-?chorus|chorus|bridge|intro|outro)\b/gi)];
  const multiple = /第\s*[\d零一二两三四五六七八九十]+\s*段?\s*[,、和或到至及-]\s*第?\s*[\d零一二两三四五六七八九十]+\s*段|所有段|每一段|前两段|\b(?:sections|parts|verses|choruses)\b/i;
  const unsupported = /倒数第|第\s*(?:几|哪|[-.]\d+|\d+\.\d+)\s*段|第.{1,4}(?:个|次)(?:主歌|预?副歌|桥段|前奏|尾声|尾奏)|间奏|\b(?:verse|chorus|bridge|intro|outro)\s*#?\d/i;
  const location = text.split(/改成|改为|替换为|写成|:/, 1)[0];
  if (/第\s*[\d零一二两三四五六七八九十]+\s*[句行节]/.test(location)) return null;
  if (numbered.length > 1 || named.length > 1 || multiple.test(text) || unsupported.test(text)) return null;
  const name = named[0]?.[0].toLowerCase();
  const aliases = new Map([["副歌", "chorus"], ["主歌", "verse"], ["桥段", "bridge"], ["预副歌", "prechorus"], ["pre-chorus", "prechorus"], ["前奏", "intro"], ["尾声", "outro"], ["尾奏", "outro"]]);
  const kind = name && (aliases.get(name) ?? name);
  if (numbered.length) {
    const [label, cn, en] = numbered[0];
    const index = cn || en ? ordinal(cn || en) : label === "首段" ? 1 : parts.length;
    const part = parts[index - 1];
    return part && (!kind || part.kind === kind) ? part : null;
  }
  if (kind) {
    const matches = parts.filter(p => p.kind === kind);
    return matches.length === 1 ? matches[0] : null;
  }
}

export function editIntent(request: string, mode: Mode, parts: Part[], selected: string) {
  // Quoted replacement text is content, not a target or a tempo instruction.
  const text = request.normalize("NFKC").replace(/“[^”]*”|「[^」]*」|"[^"]*"/g, "…")
    .replace(/(?:保持)?(?:歌词|简报|速度|风格)(?:不变|不动)|(?:不要改|别改|不改)(?:歌词|简报|速度|风格)(?=\s*[,;。!]|$)/g, "").trim();
  const reference = section(text, parts);
  const bpm = tempo(text);
  const speed = bpm !== undefined || /速度|节奏|[快慢]一?[点些]|加快|减慢|提速|降速|\b(?:tempo|bpm|faster|slower|speed)\b/i.test(text);
  const style = /风格|曲风|编曲|摇滚|民谣|爵士|流行|电子|古典|嘻哈|\b(?:style|genre|rock|jazz|pop|folk|lo-?fi)\b/i.test(text);
  const blocked = /不要|别改|不改|不修改|不替换|不动|保持|不变|是否|如何|怎么|假如|如果|查看|看看|多少|建议|[?]|标题|项目名|歌名|导出|删除|\b(?:if|never|how|what|don't|do not|title|export|delete)\b/i;
  const fields: string[] = [];
  const target = reference === undefined && mode === "lyrics" ? parts.find(p => p.id === selected) : reference;
  if (!text || blocked.test(text) || reference === null || (mode === "instrumental" && reference)
      || (bpm !== undefined && !(bpm >= 70 && bpm <= 130))) return { target, bpm, fields };

  // The only per-section parameter is its text. Do not turn a request about
  // one chorus into a change to the entire page's tempo or style.
  const write = /改写|重写|写成|替换|填入|填词|\brewrite\b/i.test(text);
  const edit = write || /改|换|写|设为|更新|调整|润色|\b(?:edit|change|replace|update|write|set)\b/i.test(text);
  const brief = /简报|灵感|描述|文案|\b(?:brief|idea)\b/i.test(text);
  const lyrics = /歌词|\blyrics?\b/i.test(text);
  if ((brief && (reference || mode === "lyrics")) || (lyrics && !reference && mode !== "lyrics")) return { target, bpm, fields };
  if (!reference) {
    if (speed) fields.push("bpm");
    if (style) fields.push("style");
  }
  const replace = speed || style ? write && !!(reference || lyrics || brief)
    : (edit && !!(target || brief || /主题|故事|文本|内容|\b(?:story|text)\b/i.test(text))) || (!!reference && text.includes(":"));
  if (replace && (target || mode !== "lyrics")) fields.push("text");
  return { target, bpm, fields };
}
