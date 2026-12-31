// Only exact commands. No prefix matching, splitting sentences or arbitrary text insertion.
export function commandFor(transcript) {
  const text = transcript.trim().replace(/[。！？，!?.,]+$/u, "");
  if (/^(停|停止|停下|取消|别动|算了)$/u.test(text)) return "stop";
  if (/^(?:请)?(?:向|往)?下(?:翻|滚动|滚)(?:一页|一点)?$/u.test(text)) return "down";
  if (/^(?:请)?(?:向|往)?上(?:翻|滚动|滚)(?:一页|一点)?$/u.test(text)) return "up";
  if (/^(?:请问)?导出(?:报表)?(?:按钮)?在哪(?:里|儿)?$/u.test(text)) return "point";
  return "ignore";
}

export function quantiles(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = q => Number(sorted[Math.ceil(times.length * q) - 1].toFixed(2));
  return times.length ? { n: times.length, p50: at(.5), p95: at(.95) } : { n: 0 };
}
