import { spokenCalculation } from "./operations.mjs";

// Only route a complete local utterance. In particular, don't open an app
// if the remainder of a compound command would be rejected.
export const appNames = { calculator: "计算器", clock: "时钟", fonts: "字体册" };
export const appHints = {
  calculator: "试说「七加八等于」「再乘以二」「现在显示多少」",
  clock: "试说「切到秒表」「显示世界时钟」「打开计时器」",
  fonts: "试说「搜索宋体」「清空搜索」「向下滚动」",
};
const aliases = { 计算器: "calculator", 时钟: "clock", 字体册: "fonts", 字体库: "fonts", 字体: "fonts" };
const tabs = new Map([
  ["世界时钟","world"], ["世界时间","world"], ["闹钟","alarm"],
  ["秒表","stopwatch"], ["计时器","timer"], ["定时器","timer"],
]);

export function appCommand(text, current, lastApp) {
  if (typeof text !== "string" || text.length > 100 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const q = text.normalize("NFKC").replace(/\s+/g, "").replace(/[。!?]$/, "")
    .replace(/^(?:请)?(?:帮我)?/, "");
  if (!q || /不要|别|取消|停止|撤销|算了|改成|不对|删除|登录|支付|发送|提交|回车|密码|口令|验证码/.test(q)) return null;
  if (lastApp && Object.hasOwn(appNames, lastApp) && /^(切回|返回|回到|切换到)(上一个|刚才的)(应用|程序|软件|窗口)?$/.test(q))
    return { app: lastApp, activate: true, action: "open" };
  if (/^(现在|当前|这)?(是|在|打开的|用的)?(哪个|什么)(应用|程序|软件|窗口)$/.test(q))
    return { app: current, action: "where" };
  const lead = /^(?:打开|开启|启动|去|进入|切换到|切换至|切换回|切换|切到|切回|切至|回到|用|在)?(?:系统)?(计算器|时钟|字体册|字体库|字体)(.*)$/.exec(q);
  const app = lead ? aliases[lead[1]] : current;
  const body = lead ? lead[2].replace(/^(?:里|中)?(?:,|。|、)?(?:然后|并且|并)?/, "") : q;
  const route = { app, activate: Boolean(lead) };
  if (lead && !lead[2]) return { ...route, action: "open" };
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
    const scroll = /^(?:向|往)?(上|下)(?:滚动|翻)(?:一点)?$/.exec(body);
    if (scroll) return { ...route, action: "scroll", argument: scroll[1] === "上" ? "up" : "down", reply: "字体册 · 已向" + scroll[1] + "滚动" };
  }
  return null;
}
