import { controlIntent } from "./generic-controls.mjs";
import { mandarin } from "./mandarin.mjs";
import { spokenCalculation } from "./operations.mjs";

// Only route a complete local utterance. In particular, don't open an app
// if the remainder of a compound command would be rejected.
export const appNames = { calculator: "计算器", clock: "时钟", fonts: "字体册", finder:"访达", editor:"文本编辑", safari:"Safari", chrome:"Chrome" };
export const appHints = {
  calculator: "试说「七加八等于」「再乘以二」「现在显示多少」",
  clock: "试说「切到秒表」「显示世界时钟」「打开计时器」",
  editor: "试说「向下滚动」或「切回上一个应用」",
  finder:"仅切换 · 可说「切回上一个应用」", safari:"仅切换 · 可说「切回上一个应用」", chrome:"仅切换 · 可说「切回上一个应用」",
  fonts: "试说「搜索宋体」「清空搜索」「向下滚动」",
};
const aliases = { 访达:"finder", finder:"finder", 文本编辑:"editor", 文本编辑器:"editor", textedit:"editor", safari:"safari", 苹果浏览器:"safari", 谷歌浏览器:"chrome", chrome:"chrome", 计算器: "calculator", 时钟: "clock", 字体册: "fonts", 字体库: "fonts", 字体: "fonts" };
const tabs = new Map([
  ["世界时钟","world"], ["世界时间","world"], ["闹钟","alarm"],
  ["秒表","stopwatch"], ["计时器","timer"], ["定时器","timer"],
]);

export function appCommand(text, current, lastApp, extended = false) {
  if (typeof text !== "string" || text.length > 100 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const q = text.normalize("NFKC").replace(/\s+/g, "").replace(/[。!?]$/, "")
    .replace(/^(?:请)?(?:帮我)?/, "");
  if (!q || /不要|别|取消|停止|撤销|算了|改成|不对|删除|登录|支付|发送|提交|回车|密码|口令|验证码/.test(q)) return null;
  if (lastApp && Object.hasOwn(appNames, lastApp) && /^(切回|返回|回到|切换到)(上一个|刚才的)(应用|程序|软件|窗口)?$/.test(q))
    return { app: lastApp, activate: true, action: "open" };
  if (/^(现在|当前|这)?(是|在|打开的|用的)?(哪个|什么)(应用|程序|软件|窗口)$/.test(q))
    return { app: current, action: "where" };
  const extra = extended && /^(?:打开|开启|启动|去|进入|切换到|切换至|切换回|切换|切到|切回|切至|回到|用|在)(访达|finder|文本编辑器?|textedit|safari|苹果浏览器|谷歌浏览器|chrome)(.*)$/i.exec(q);
  const lead = extra || /^(?:打开|开启|启动|去|进入|切换到|切换至|切换回|切换|切到|切回|切至|回到|用|在)?(?:系统)?(计算器|时钟|字体册|字体库|字体)(.*)$/.exec(q);
  const app = lead ? aliases[lead[1].toLowerCase()] : current;
  const body = lead ? lead[2].replace(/^(?:里|中)?(?:,|。|、)?(?:然后|并且|并)?/, "") : q;
  const route = { app, activate: Boolean(lead) };
  if (lead && !lead[2]) return { ...route, action: "open" };
  if (extended && ["calculator","clock","fonts"].includes(app)) {
    const point = /^(?:指一下|标记|定位|帮我找)([\p{L}\p{N}]{1,18})(?:按钮|控件)$/u.exec(body);
    if (point) return { ...route, action:"point", text:"定位"+point[1]+"按钮" };
  }
  if (app === "calculator") {
    if (spokenCalculation(body)) return { ...route, action: "calculate", text: body };
    if (body && /多少|显示|结果|读数|现在呢|刚才|上次|几个|是几|之前|变了|再读一遍/.test(body) &&
        !/再加|再减|加|减|乘|除|输入|点击|然后|打开|切换|[+*/=-]/.test(body))
      return { ...route, action: "read", text: body };
  }
  if (app === "clock") {
    const tab = body.replace(/^(?:切换到|切换至|切换|切到|切回|查看|显示|打开|进入|看一下|选择)/, "").replace(/(?:页面|界面|视图)$/, "");
    if (tabs.has(tab)) return { ...route, action: "tab", argument: tabs.get(tab), reply: "时钟 · " + tab };
  }
  if (app === "fonts") {
    const fill = /^(?:搜索一下|搜索|查找|搜一下|搜|在搜索框输入)([\p{L}\p{N}._-]{1,32})$/u.exec(body);
    if (fill && !/打开|然后|再|并|清空|安装|切换|关闭|搜索|执行/.test(fill[1])) {
      // Exact, font-only aliases observed with the bundled Mandarin recognizer.
      const query = /^(送体|宋品|宋提|送提|宋体字)$/.test(fill[1]) ? "宋体" : fill[1];
      return { ...route, action: "fill", argument: query, reply: "字体册 · 已搜索「" + query + "」" };
    }
    if (/^(?:清空|清除)(?:搜索|搜索框|搜索内容|搜索栏|搜索词|搜索记录|搜索文字)$/.test(body))
      return { ...route, action: "clearSearch", reply: "已清空本轮填写的搜索内容" };
  }
  if (app === "fonts" || (extended && app === "editor")) {
    const scroll = /^(?:向|往)?(上|下)(?:滚动|翻)(?:一点)?$/.exec(body);
    if (scroll) return { ...route, action: "scroll", argument: scroll[1] === "上" ? "up" : "down", reply: appNames[app] + " · 已向" + scroll[1] + "滚动" };
  }
  return null;
}

// Validate the entire plan before activating any app. Only explicit connectors
// can produce another step. Unknown fragments and unsafe suffixes veto the plan.
export function appPlan(text, current, last, installed, directory = undefined, controls = false, limit = 5) {
  if (typeof text !== "string" || !text || text.length > 120 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const parts = text.normalize("NFKC").replace(/\s+/gu,"").split(/[,。、]?(?:然后|接下来|接着再|之后再|随后)[,、]?/u);
  if (parts.length > limit) return null;
  const steps = [];
  let normalized = false;
  for (let i=0; i<parts.length; i++) {
    let q = mandarin(parts[i]);
    if (!q) return null;
    if (i && /^(?:加|减|乘|除以)/.test(q)) q = "再"+q;
    if (i && /^(?:再打开|再切)/.test(q)) q = q.slice(1);
    // Normalize the second clause as well, without altering a font query.
    q = q.replace(/^((?:打开|切回|切换到|用|在)?计算器[,、]?)(.+)$/u,(_,prefix,body)=>prefix+(mandarin(body) || body));
    if (controls) q = q.replace(/^(打开|切到|切回|启动|进入|切换到)辞典$/,"$1词典")
      .replace(/^(点击|定位|点一下)(?:搜素|收索|搜索)(?:框|筐|匡)$/,"$1搜索框");
    const intent = (controls && current === "fonts" && /^(向|往)?[上下](滚动|翻)(一点)?$/.test(q)
      ? controlIntent(q,current) : appCommand(q,current,last,true)) ??
      (directory?.names.has(last) && /^(切回|返回|回到|切换到)(上一个|刚才的)(应用|程序|软件|窗口)?$/.test(q)
        ? {app:last, activate:true, action:"open"} : directory?.resolve(q)) ?? (controls ? controlIntent(q,current) : null);
    if (!intent || (intent.app && !installed.includes(intent.app))) return null;
    if (parts.length > 1 && ["read","where","point","axList"].includes(intent.action) && i !== parts.length-1) return null;
    normalized ||= q !== parts[i];
    if (intent.app && current !== intent.app) {
      last = current;
      current = intent.app;
    }
    steps.push(intent);
  }
  return {steps, normalized};
}
