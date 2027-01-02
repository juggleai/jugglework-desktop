// @ts-ignore -- Colocated tests execute in Bun.
import { expect, test } from "bun:test";
import { skills, skillPlan, musicAdvice } from "./skills";
import { chatProject } from "./project";

test("11 independent instruction packs are reachable and only selected bodies are included", () => {
  const cases = [
    ["毕业季，写一首民谣歌曲", "music-producer"], ["只写歌词", "lyrics-writer"],
    ["设计歌曲结构", "song-structure"], ["民谣风格", "music-style"],
    ["给出音乐提示词", "music-prompt"], ["只做编曲", "music-arranger"],
    ["Explain chord harmony", "music-theory"], ["游戏背景音乐", "instrumental-composer"],
    ["演唱设计", "vocal-director"], ["点评副歌", "music-reviewer"], ["改写歌词", "music-revision"],
  ];
  expect(Object.keys(skills)).toHaveLength(11);
  expect(new Set(Object.values(skills).map(s => s.id)).size).toBe(11);
  for (const [request, id] of cases) {
    const result = chatProject.creationInstruction(request);
    expect(result).toContain(`【${id}】`);
    expect(result.length).toBeLessThan(5000);
    for (const item of Object.values(skills)) {
      expect(item.body.length).toBeGreaterThan(150);
      expect(result.includes(item.body)).toBe(result.includes(`【${item.id}】`));
    }
  }
});

test("song, instrumental and specialist-only requests use different workflows", () => {
  expect(skillPlan("写一首关于毕业季的中文歌", "create").keys).toEqual(["producer", "style", "structure", "arranger", "writer", "vocal"]);
  for (const brief of ["给游戏写一段可循环的配乐，不要人声", "钢琴曲", "ambient music without vocals", "instrumental soundtrack"]) {
    const { keys, instruction } = skillPlan(brief, "create");
    expect(keys).toContain("instrumental");
    expect(keys).not.toContain("writer");
    expect(keys).not.toContain("vocal");
    expect(instruction).not.toContain("原创歌词和演唱建议");
  }
  expect(skillPlan("只写一段押韵的副歌", "create").keys).toEqual(["writer"]);
  expect(skillPlan("把速度改到 106 BPM", "edit", "lyrics", ["bpm"]).keys).toEqual(["theory", "revision"]);
  expect(skillPlan("把第二段改成：晚风", "edit", "lyrics", ["text"]).keys).toContain("writer");
  expect(skillPlan("把副歌改成“评审音乐提示词”", "edit").keys).not.toContain("reviewer");
});

test("advice requires musical subject and does not capture ordinary or explicit editing turns", () => {
  for (const text of ["分析这首歌的和声", "怎样设计歌曲结构？", "请点评这段歌词并给出修改建议", "副歌再有记忆点一点，不要那么伤感", "给我一份音乐提示词", "Review the chorus", "Suggest vocal phrasing for this song"]) {
    expect(musicAdvice(text)).toBe(true);
  }
  for (const text of ["改写第二段", "帮我写副歌", "把速度调到 102 BPM", "修改歌词风格", "翻译‘点评副歌’", "帮我检查文件", "今天有什么安排", "解释网页提示词", "[jugglework:workshop:v1]\n分析歌曲"]) {
    expect(musicAdvice(text)).toBe(false);
  }
});
