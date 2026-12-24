// One bound window. No frames, voice samples or background text history.
const normalize = (text) => text.normalize("NFKC").replace(/[，。？?！!、,.\s]/gu, "");
const numeric = /^-?\d+(?:\.\d+)?$/;
const current =
  /^(?:(?:请|请问|告诉我|帮我看看|看一下|那|现在|当前|这个|计算器|屏幕|窗口|显示屏|上|里|的|所|显示|是|读一下|读出|数字|数值|结果|内容|答案|读数|为|有|在|大屏|能看到|看到)*(?:多少|什么|几|数字|读数|结果)(?:呀|呢|啊|了|吗|数字)?)$/;
export function createMemory() {
  let history = [],
    values = [],
    previousSignature,
    lastTopic;
  function reset() {
    history = [];
    values = [];
    lastTopic = previousSignature = undefined;
  }
  function observe(state) {
    const value = state.display ?? state.card;
    if (value != null) {
      if (value === values.at(-1)) return;
      const old = values.at(-1);
      values = [...values.slice(-3), value];
      if (old != null) return (state.card ? "橙色卡片" : "显示值") + "  " + old + " → " + value;
    } else if (state.signature) {
      const old = previousSignature;
      previousSignature = state.signature;
      if (old && old !== previousSignature) return "窗口文字或控件有变化，可问「现在呢？」";
    }
  }
  function query(text, state) {
    const q = normalize(text);
    const now = state?.display ?? state?.card;
    const past = values.at(-2);
    const last = history.at(-1);
    const reply = (answer, source = "记忆") => ({ step: { kind: "answer", text: answer }, source });
    if (/^(刚才|之前|上次|上一轮)(我)?问(的|了|过)?什么$/.test(q))
      return reply(last?.question ?? "还没有上一轮问题。");
    if (/^(你)?(刚才|上次|之前)(你)?(怎么说的|的回答|回答了什么|说了什么|说的是什么)$/.test(q))
      return reply(last?.answer ?? "还没有上一轮回答。");
    if (
      /^(刚才|之前|上次|原来|前面|上一个)(显示|计算器|的|数字|结果|是|数值|读数|为|卡片|项目)*(多少|几|什么|呢)$/.test(
        q,
      )
    ) {
      return reply(past != null ? "刚才是 " + past : last ? "上次回答 · " + last.answer : "还没有更早的读数。");
    }
    if (
      /^(和刚才|比刚才|跟刚才|现在|数字|画面|结果|有|哪|什么|发生了|显示|的)*(变了吗|变化吗|变化了|改变了吗|变化|有什么不同|变没变|变化了吗|变了什么|哪里变了)$/.test(
        q,
      ) &&
      now != null
    ) {
      return reply(past == null ? "目前只观察到 " + now : "从 " + past + " 变成了 " + now);
    }
    if (
      /^(和刚才|比刚才|跟之前|跟刚才|两个数)?(差|相差|增加了|多了|少了)多少$/.test(q) &&
      state?.display &&
      numeric.test(now) &&
      numeric.test(past) &&
      [now, past].every((n) => Math.abs(Number(n)) < 1e12)
    ) {
      const diff = Number((Number(now) - Number(past)).toPrecision(12));
      return reply((diff < 0 ? "减少了 " : "增加了 ") + Math.abs(diff));
    }
    const again = /^(那|那么)?(现在呢|现在呐|再看一下|再看一眼|再读一遍|再说一遍|现在怎么样)$/.test(q);
    if (state?.display && (current.test(q) || again))
      return reply(state.display, state.corroborated ? "控件与画面" : "计算器控件");
    if (again && lastTopic) return { goal: lastTopic };
    return { goal: text };
  }
  function remember(question, answer, topic) {
    if (topic) lastTopic = topic;
    history = [...history.slice(-3), { question, answer }];
    return history.length;
  }
  function context(text) {
    if (!/那|刚才|之前|刚刚|上次|它|这个|那个|也|再|换成|另一个|前面|上面|呢/.test(text)) return [];
    return history.slice(-2).flatMap(({ question, answer }) => [
      { role: "user", content: question.slice(0, 100) },
      { role: "assistant", content: answer.slice(0, 120) },
    ]);
  }
  return { reset, observe, query, remember, context };
}
