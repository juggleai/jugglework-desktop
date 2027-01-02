// Pure, whole-clause grammar. No arbitrary AX selector, shortcut or selector from a model.
const navigation = /^(全部|汉语词典|同义词词典|成语词典|apple|世界时钟|闹钟|秒表|计时器|首页|概览|摘要|列表|图标|分栏|画廊|日|周|月|年|日历|资料库|浏览|搜索|最近使用|收藏|全部项目|all|home|overview|list|icons|columns|gallery|day|week|month|year|library|browse|search|recents|favorites)$/iu;
const unsafe = /发送|发布|删除|移除|确认|授权|登录|保存|安装|关闭|付款|支付|转账|提交|密码|验证码|密钥|回车|换行|执行|打开|切换|点击|然后|接着|并且|并发|退出|取消|粘贴|充值|同意|允许|拒绝|https?:|www\.|pass(word|code)|token|secret|submit|delete|send|purchase|install/iu;

export function controlIntent(text, app) {
  if (!app || unsafe.test(text.replace(/^点击/,""))) return null;
  const intent = (action,argument="") => ({app,activate:false,action,argument});
  if (/^(?:列出|显示|有哪些|这里有哪些|现在有哪些)(?:可用的?)?(?:按钮|控件)$/.test(text)) return intent("axList");
  const point=/^(?:指一下|标记|定位|帮我找|找到)([\p{L}\p{N}._-]{1,32}?)(?:按钮|控件|标签)?$/u.exec(text);
  if(point) return intent("axPoint",point[1]);
  const where=/^([\p{L}\p{N}._-]{1,32}?)(?:按钮|控件|标签)?在哪里?$/u.exec(text);
  if(where) return intent("axPoint",where[1]);
  if (app==="calculator") return null;
  const click=/^(?:点击|点一下|点|选择)([\p{L}\p{N}]{1,24}?)(?:按钮|标签|选项卡)?$/u.exec(text);
  if (click) {
    if (/^搜索(?:框|栏|输入框)$/.test(click[1])) return intent("axFocus","搜索框");
    return navigation.test(click[1]) ? intent("axClick",click[1]) : null;
  }
  const scroll=/^(?:向|往)?(上|下)(?:滚动|翻)(?:一点|一页)?$/.exec(text);
  if(scroll) return intent("axScroll",scroll[1]==="下"?"down":"up");
  if (app==="fonts") return null;
  if (/^(?:清空|清除)搜索(?:框|栏|内容)?$/.test(text)) return intent("axClear");
  if (/^搜索(一下|框|栏|输入框)$/.test(text)) return null;
  const input=/^(搜索一下|搜索|搜一下|在搜索框输入|在搜索栏输入|输入)([\p{L}\p{N}，。！？、,.!?_-]{1,80})$/u.exec(text);
  if (input && !/^[,，]|^(?:搜索框|搜索栏)$|再(?:点|切|搜|输入)|清空|滚动/.test(input[2]))
    return intent(input[1]==="输入"?"axType":"axSearch", input[2]);
  return null;
}

export function controlHint() {
  return "试说「有哪些控件」「定位搜索框」「向下滚动」";
}

export async function performControl({intent, token, probe, active, previous, selection = undefined}) {
  const {action,argument}=intent;
  const blocked=message=>({ok:false,message});
  if (action==="axList" || action==="axPoint") {
    const scan=await probe.scan(token,true);
    if (!active()) return;
    const items=scan.elements.filter(e=>e.label && !/[\p{Cc}\p{Cf}]/u.test(e.label));
    if (!items.length) return blocked("没有读到可用控件，请检查当前窗口。");
    if (action==="axList")
      return {ok:true,message:"可见控件包括 "+[...new Set(items.map(e=>e.label))].slice(0,10).join("、")};
    const key=s=>s.normalize("NFKC").replace(/\s+/gu,"").toLowerCase();
    const found=items.filter(e=>key(e.label)===key(argument));
    if (found.length!==1) return blocked("没有找到唯一的同名控件，未定位。");
    const {shown}=await probe.mark(token,scan.snapshot,found[0].ref);
    if (!active()) return;
    return shown ? {ok:true,message:"已标记「"+argument+"」"} : blocked("无法显示定位标记。");
  }
  if(action==="axClear" && previous?.token!==token) return blocked("没有本轮在此窗口填写的搜索内容。");
  const arg=action==="axClear"?previous.value:argument;
  let pending;
  try { pending=await probe.prepare(token,action,arg,...(selection ? [undefined,undefined,undefined,selection] : [])); }
  catch (error) {
    if(!active()) return;
    if (error.message==="initial") return blocked("输入框已有内容或已变化，未覆盖。");
    if (error.message==="unsupported" || error.message==="ambiguous")
      return blocked("未找到唯一可操作的目标。试说「有哪些控件」。");
    throw error;
  }
  if (!active()) return;
  if (!pending?.ticket) throw Error("unbound");
  let result;
  try { result=await probe.commit(token,pending.ticket); }
  catch(error) {
    if (action==="axScroll" && error.message==="initial") return blocked("已到滚动边界，未继续。");
    throw error;
  }
  if (!active()) return;
  if(!result?.verified || !result.receipt) throw Error("unknown");
  const reply={axView:"访达已切到"+arg+"视图",axDraft:"结果已写入空白文稿，未保存",axPlace:arg==="center"?"窗口已居中":arg==="left"?"窗口已靠左":"窗口已靠右",axPanel:"已切到「"+arg+"」视图",axClick:"已选中「"+arg+"」",axFocus:"已聚焦搜索框",axSearch:"已填写搜索框",axType:"已输入文字",
    axClear:"已清空本轮搜索",axScroll:arg==="top"?"已到顶部":arg==="bottom"?"已到底部":arg==="down"?"已向下滚动":"已向上滚动"};
  return {ok:true,message:reply[action]+" · 已核对控件"};
}
