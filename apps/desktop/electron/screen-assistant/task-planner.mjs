import { appPlan } from "./app-commands.mjs";
import { mandarin } from "./mandarin.mjs";
import { spokenCalculation } from "./operations.mjs";

// Expand complete spoken goals into the existing command language. No screen
// content, model output or guessed operands ever become executable instructions.
function expand(q) {
  const tab = /^(?:打开|切到|切换到|显示|查看|找到|进入|调出)(秒表|闹钟|世界时钟|计时器|定时器)(?:页面|界面)?$/.exec(q);
  if (tab) return ["打开时钟切到" + tab[1]];
  const lookup = /^(?:(?:打开|用|在|去)?[词辞]典(?:里|中)?[,、]?(?:查一下|查找|查|搜索一下|搜索|搜一下|搜)|查一下|查词|查)([\p{L}\p{N}._-]{1,32})$/u.exec(q);
  if (lookup && !/并|再|接着|然后|打开|执行|点击|切换|输入|搜索|清空|滚动/.test(lookup[1]))
    return ["打开词典", "搜索" + lookup[1]];
  const find = /^(?:在|打开)(.+?)(?:里|中)?(?:找到|定位|帮我找|找出)([\p{L}\p{N}._-]{1,32})$/u.exec(q);
  if (find) return ["打开" + find[1], "找到" + find[2]];
  const expression = q.replace(/^(?:(?:打开|在|用|切回|切到)?计算器(?:里|中)?[,、]?)?(?:帮我)?(?:计算一下|计算|算一下|算一算|算算|算)?/u, "");
  const formula = spokenCalculation(expression);
  if (formula && !formula.follow) return ["打开计算器" + expression];
  return [q];
}

export function taskPlan(text, current, last, installed, directory) {
  if (typeof text !== "string" || !text || text.length > 120 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const compact = text.normalize("NFKC").replace(/\s+/gu,"").replace(/^(?:请)?(?:帮我)?先/,"");
  const clauses = compact.split(/[,。、]?(?:(?:然后|接下来|接着|之后|随后|并且)再?|[再在](?=打开|切到|切换到|切回|算|计算一下|用计算器|查一下|显示))[,、]?/u);
  const commands = [];
  for (const part of clauses) {
    const q = mandarin(part);
    if (!q || /并(?:打开|点击|切换|执行|输入|关闭|启动|清空)|再(?:点|搜|输入|启动|清空)/.test(q)) return null;
    commands.push(...expand(q));
  }
  const source = commands.join("然后");
  const parsed = appPlan(source,current,last,installed,directory,true,8);
  if (!parsed) return null;
  const steps = [];
  for (const intent of parsed.steps) {
    if (intent.activate && intent.action !== "open" && current !== intent.app)
      steps.push({action:"open",app:intent.app,activate:true});
    steps.push(intent.action === "open" ? intent : {...intent,activate:false});
    current = intent.app ?? current;
  }
  if (steps.length > 8 || steps.slice(0,-1).some(s=>s.action === "axPoint")) return null;
  return {steps, normalized:parsed.normalized || source !== text};
}
