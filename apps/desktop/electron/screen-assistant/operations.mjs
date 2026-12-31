// A strict local grammar. No model response, coordinates, key codes or arbitrary tool calls.
const digits = "零一二三四五六七八九";
function integer(s) {
  if (/^(?:0|[1-9]\d{0,2})$/.test(s)) return s;
  const match = /^([1-9]?)十([1-9]?)$/.exec(s);
  return match ? (match[1] || "1") + (match[2] || "0") : null;
}

export function parseOperation(app, text) {
  if (typeof text !== "string" || text.length > 100 || /[\r\n\p{Cc}\p{Cf}]/u.test(text)) return null;
  const normalized = text.normalize("NFKC").trim().replace(/[。！!？?]$/u, "");
  if (/不|别|取消|等等|改成|算了|撤销|停止|删除|提交|发送|支付|登录|确认|回车/.test(normalized)) return null;
  if (app === "fonts") {
    const fill = /^(?:请)?(?:在搜索框中?|搜索框)输入\s*([\p{L}\p{N} ._-]{1,48})$/u.exec(normalized);
    if (fill && fill[1].trim()) return { kind: "fill", steps: [fill[1].trim()], title: "填写空搜索框，不按回车" };
    const scroll = /^(?:请)?(?:向|往)?(上|下)(?:滚动|翻)(?:一点)?$/.exec(normalized);
    return scroll ? { kind: "scroll", steps: [scroll[1] === "上" ? "up" : "down"], title: "向" + scroll[1] + "滚动 10%" } : null;
  }
  if (app !== "calculator") return null;
  const input = normalized.replace(/\s/g, "").replace(/^(?:请)?(?:帮我)?(?:计算一下|计算|算一下|算一算|输入|点击|按下|点|按)?/, "")
    .replace(/按钮$/, "").replace(/[零一二三四五六七八九]/g, c => String(digits.indexOf(c)))
    .replace(/加(?:上)?/g, "+").replace(/减(?:去)?|−/g, "-").replace(/乘(?:以)?|×/g, "*").replace(/除以|÷/g, "/")
    .replace(/等于(?:多少)?$|是多少$/, "=");
  let expression = integer(input);
  if (/^[+\-*/=]$/.test(input)) expression = input;
  const pair = /^([\d十]+)([+\-*/])([\d十]+)=?$/.exec(input);
  if (pair) {
    const a = integer(pair[1]), b = integer(pair[3]);
    if (a === null || b === null || (pair[2] === "/" && b === "0")) return null;
    expression = a + pair[2] + b + "=";
  }
  if (!expression) return null;
  return { kind: "press", steps: [...expression], title: "计算器按键 " + expression.replace("*", "×").replace("/", "÷") };
}

// P6 accepts only complete, bounded binary calculations from final local speech.
// Prefix the second operand request with a dummy left value for the same grammar,
// then discard it. The real base must match a verified result in the same session.
export function spokenCalculation(text) {
  if (typeof text !== "string" || text.length > 100 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const q = text.normalize("NFKC").replace(/\s/g, "").replace(/[。!?]$/, "")
    .replace(/两/g, "二").replace(/等于几$|是几$/, "=")
    .replace(/^(?:请)?(?:帮我)?(?:用计算器)?(?:算一下|算一算|算算|计算一下|计算)?/, "");
  const follow = /^(?:再|接着|继续)(?=加|减|乘|除以|[+*/-])/.exec(q);
  const formula = follow ? "1" + q.slice(follow[0].length) : q;
  if (!/^[零一二三四五六七八九十\d]+(?:加上?|减去?|乘以?|除以|[+*/×÷−-])[零一二三四五六七八九十\d]+(?:=|等于(?:多少)?|是多少)?$/.test(formula)) return null;
  const parsed = parseOperation("calculator", formula);
  if (!parsed || parsed.steps.at(-1) !== "=") return null;
  return { follow: Boolean(follow), steps: parsed.steps.slice(follow ? 1 : 0) };
}

export function calculationPlan(intent, initial, previous) {
  const { display, result } = initial;
  if (typeof result !== "boolean" || !/^-?\d+(?:\.\d+)?$/.test(display) ||
      (!result && display !== "0")) throw Error("initial");
  if (intent.follow && (!result || display !== previous)) return null;
  const formula = (intent.follow ? display : "") + intent.steps.join("");
  // Pressing 0 on an already cleared display cannot produce a new frame.
  const steps = !result && intent.steps[0] === "0" ? intent.steps.slice(1) : intent.steps;
  return { kind: "press", steps, title: formula.replace("*", "×").replace("/", "÷") };
}
