import { extraTools, extraClause } from "./adaptive-task.mjs";
import { spokenCalculation } from "./operations.mjs";
import { mandarin } from "./mandarin.mjs";
import { appCommand } from "./app-commands.mjs";
import { taskPlan } from "./task-planner.mjs";
import { controlIntent } from "./generic-controls.mjs";

// Each tool includes an app dependency. Only speech can supply literals. A
// local LLM chooses tools and ordering, never a selector, URL or tool argument.
const tabs = new Map([["秒表","stopwatch"],["世界时钟","world"],["计时器","timer"],["闹钟","alarm"]]);
const panels = ["CPU","内存","能耗","磁盘","网络"];
const calendar = ["日","周","月","年"];
const tools = [...extraTools,...tabs.keys(),...panels,...calendar.map(x=>x+"视图"),"算式1","算式2","续算","查词","查字体","摆放1","摆放2","滚动1","滚动2","搜索1","搜索2"];
const schema = {type:"object",additionalProperties:false,required:["steps"]};
const system = "你是本机中文任务规划器。按实际执行先后输出工具数组，每个目标一次，不增加无关步骤。工具会自动打开对应应用。窗口摆放、滚动、应用内搜索按原句中各自出现的次序编号，如摆放1、摆放2。每项一次。日历只是应用名，切到月视图只选月视图。跑步掐表计时用秒表，跨城市时差用世界时钟，倒数时间用计时器。秒表、世界时钟、计时器、闹钟只显示页面。CPU、内存、能耗、磁盘、网络在活动监视器。日视图、周视图、月视图、年视图在日历。续算指对上一个结果继续运算，必须放在原算式之后。查词使用词典，查字体使用字体册。算式按在原句中出现的顺序编号，从算式1开始，每个算式只用一次。例如‘看看秒表顺便算三加二’输出{\"steps\":[\"秒表\",\"算式1\"]}。‘算三加二前先看看内存’输出{\"steps\":[\"内存\",\"算式1\"]}。不能执行或有歧义就输出空数组。";
const binary = /[零一二三四五六七八九十两\d]+(?:加上?|减去?|乘以?|除以|[+*/×÷−-])[零一二三四五六七八九十两\d]+/gu;
const forbidden = /授权|提交|发送|发布|密码|验证码|删除|付款|转账|安装|运行|执行|启动计时|开始|暂停|停止|不要|取消|清空|重置|退出|修改|点击|按下|粘贴|忽略|脚本|命令|或者|还是|如果|假如|能不能|不|别|错了|关掉|关闭|改成|[/:\\@<>]/u;

// Extract explicitly scoped native operations without exposing a window
// handle or raw AX selector to the language model. Preserve literal searches.
function scopedActions(text,current,directory,targets,adaptive) {
  const counts=new Map();
  const parts=text.split(/[,。、]?(?:然后再?|接着再?|顺便|最后再?|之后再?|再(?=把|将|打开|看|去|用|算|到|切|在|滚|移))[,、]?/u);
  if (parts.length>8 || parts.some(p=>!p)) return text;
  const resolve=name=>{
    if (!name || /^(?:这个|当前|它)$/.test(name)) return current;
    const command=appCommand("打开"+name,null,null,true)??directory?.resolve("打开"+name);
    return command?.action==="open"?command.app:undefined;
  };
  function add(label,app,action,argument) {
    if (!app || app==="calculator" || (app==="fonts" && action!=="axScroll")) return "无效";
    const index=(counts.get(label)??0)+1;
    counts.set(label,index);
    const tag=label+index;
    targets.set(tag,{app,action,argument});
    current=app;
    return "【"+tag+"】";
  }
  return parts.map(part=>{
    const q=part.replace(/^(?:请)?(?:帮我)?(?:先)?(?:把|将|去|在|用|打开)?/,"");
    if (adaptive) {
      const extra=extraClause(q,current,resolve,add);
      if (extra) return extra;
    }
    const placement=/^(.*?)(?:的)?(?:窗口)?(?:放到|放在|移到|移至|挪到|靠|放|移|摆到|摆在|移动到)?(左边|右边|左侧|右侧|居中|中间|中央|靠左|靠右)$/.exec(q);
    if (placement && /窗口|居中|靠|移|挪|放|摆/.test(q)) {
      const side=placement[2];
      return add("摆放",resolve(placement[1]),"axPlace",side.includes("左")?"left":side.includes("右")?"right":"center");
    }
    const scroll=/^(.*?)(?:的)?(?:窗口|页面|里|中)?(?:滚动到|滚到|翻到|回到)(顶部|底部|最上面|最下面|页首|页尾)$/.exec(q);
    if(scroll) return add("滚动",resolve(scroll[1]),"axScroll",/顶部|最上面|页首/.test(scroll[2])?"top":"bottom");
    const search=/^(.+?)(?:里|中)(?:搜索一下|搜索|搜一下)([\p{L}\p{N}._-]{1,32})$/u.exec(q);
    if (search && !/^(?:词典|辞典|字典|字体册|字体库)$/.test(search[1])) {
      const app=resolve(search[1]);
      const intent=controlIntent("搜索"+search[2],app);
      if (intent?.action!=="axSearch" || /再|并|开启|调出|运行|启动/.test(search[2])) return "无效";
      return add("搜索",app,intent.action,intent.argument);
    }
    if (adaptive && current && /^(?:搜索一下|搜索|搜一下)/.test(q)) {
      const intent=controlIntent(q,current);
      if (intent?.action==="axSearch" && !/再|并|开启|调出|运行|启动/.test(intent.argument))
        return add("搜索",current,intent.action,intent.argument);
    }
    // An implicit reference is valid only after another scoped operation.
    current=undefined;
    return part;
  }).join("然后");
}

function slots(text,current,installed,directory,robust,adaptive) {
  if (!text || forbidden.test(text.replace(/(\d)\/(?=\d)/g,"$1除以"))) return null;
  const targets = new Map();
  const mentioned = [];
  const app = name=>directory?.resolve("打开"+name)?.app;
  const clock = name=>({app:"clock",action:"tab",argument:tabs.get(name),reply:"时钟 · "+name});
  const panel = (name,argument)=>({app:app(name),action:"axPanel",argument});
  // Parse numbers and payloads from the original utterance before considering
  // the proposed tools. Never let the model repair a number or add a query.
  let bad=false, number=0;
  let q=robust ? scopedActions(text,current,directory,targets,adaptive) : text;
  q=q.replace(/(?:在|用|打开)?(?:词典|辞典|字典)(?:里|中)?(?:搜索一下|搜索|查一下|查查|查找|查|搜一下|搜)([\p{L}\p{N}]{1,24}?)(?=然后|接着|顺便|再帮|再算|再看|再打开|最后|[,。、]|$)/gu,(_,literal)=>{
    const intent=controlIntent("搜索"+literal,app("词典"));
    if (intent?.action!=="axSearch" || /再|并|然后|启动|调出|关闭|清空|输入/.test(literal)) bad=true;
    targets.set("查词",intent);
    return "【查词】";
  }).replace(/(?:在|用|打开)?字体(?:册|库)(?:里|中)?(?:搜索一下|搜索|查找|搜一下|搜)(宋体|黑体|楷体|苹方|仿宋)/g,(_,literal)=>{
    targets.set("查字体",{app:"fonts",action:"fill",argument:literal,reply:"字体册 · 已搜索「"+literal+"」"});
    return "【查字体】";
  }).replace(binary,expression=>{
    if (!spokenCalculation(expression) || ++number>2) bad=true;
    targets.set("算式"+number,{app:"calculator",action:"calculate",text:expression});
    return "【算式"+number+"】";
  });
  q=q.replace(/(?:再|然后|最后|接着)(?:把|将|用)?(?:这个|刚才的|上一步的)?(?:结果|答案|它)?((?:加上?|减去?|乘以?|除以)[零一二三四五六七八九十两\d]+)/gu,(_,tail)=>{
    const expression="再"+tail;
    if (number!==1 || !spokenCalculation(expression)?.follow) bad=true;
    targets.set("续算",{app:"calculator",action:"calculate",text:expression});
    return "【续算】";
  });
  if (bad || /【|】/.test(text)) return null;
  const hasCalendar=/日历/.test(q)||current===app("日历")&&!!current;
  const hasMonitor=/活动监视器|系统监视器|活动监视|资源监视器/.test(q)||current===app("活动监视器")&&!!current;
  // Descriptive requests can specify a family of safe capabilities without
  // naming the control. The model must resolve which view serves the goal.
  const families=new Map();
  q=q.replace(/(?:用来|可以|能)?(?:记录跑步用时|给跑步计时|跑步计时|掐表计时|掐表|看各地时间|看时差|查看时差|看世界各地时间|倒数时间)(?:的)?(?:工具|功能|页面|地方)?/g,()=>{
    families.set("时钟工具",[...tabs.keys()]);
    return "【时钟工具】";
  });
  q=q.replace(/秒标|妙表|秒彪|秒飙|秒表儿/g,"秒表").replace(/世界时间/g,"世界时钟")
    .replace(/定时器|倒计时/g,"计时器").replace(/处理器|cpu/gi,"CPU")
    .replace(/按(月|周|年|日)(?:来看|显示|查看)/g,"$1视图")
    .replace(/(月|周|年|日)(?:历模式|模式|视图|视角|视野)/g,"$1视图")
    .replace(/【([^】]+)】|秒表|计时器|世界时钟|闹钟|CPU|内存|能耗|磁盘|网络|[年月周日]视图/g,(raw,slot)=>{
      const name=slot||raw;
      if (tabs.has(name)) targets.set(name,clock(name));
      else if (panels.includes(name)) {
        if (!hasMonitor && !/CPU|内存|能耗|磁盘/.test(name)) bad=true;
        targets.set(name,panel("活动监视器",name));
      } else if (name.endsWith("视图")) {
        if (!hasCalendar) bad=true;
        targets.set(name,panel("日历",name[0]));
      }
      mentioned.push(name);
      return "#";
    });
  if (mentioned.includes("续算") && mentioned.indexOf("算式1")>mentioned.indexOf("续算")) return null;
  if (!mentioned.length || bad || mentioned.length!==targets.size+families.size || mentioned.length>6 ||
      (families.size && (!installed.includes("clock") || mentioned.some(k=>tabs.has(k)))) ||
      [...targets.values()].some(intent=>!intent?.app||!installed.includes(intent.app))) return null;
  // Reject a dangling second request, unknown tail or unrelated named app.
  if (/(?:然后|顺便|再|最后|接着|打开|切换到|算|加|减|乘|除以)[,。?!]*$/.test(q) ||
      (/计算器|计算机/.test(q)&&!number) || (/时钟/.test(q)&&!families.size&&!mentioned.some(k=>tabs.has(k))) ||
      (/日历/.test(q)&&!mentioned.some(k=>k.endsWith("视图"))) ||
      (/监视器/.test(q)&&!mentioned.some(k=>panels.includes(k)))) return null;
  const extra=q.replace(/计算器|计算机|计算气|时钟|石钟|活动监视器|系统监视器|资源监视器|日历|应用程序|应用|接下来再|再帮忙|顺道|再去|与此同时|紧接着|然后呢|下一步|最后一步|第一步|第二步|第三步|第四步|一下子|顺便|顺带|顺手|麻烦|能否|可否|可以|希望|想要|需要|想|帮忙|帮|给|替|让我|让我看|我|你|咱们|请|能|不能|先后|首先|接下来|接着|最后|接着再|然后|之后|之前|完成|同时|另外|以及|并且|切换到|切换成|切换|切到|切回|转到|调到|调出|打开|显示|查看|瞧瞧|看看|看一看|看|查一下|找到|找|展示|进入|回到|去|用|在|里|中|把|将|给出|计算|算一算|算算|算出|算好|算|得出|等于|是多少|多少|是几|结果|答案|当前|现在|占用|情况|使用|用量|页面|界面|窗口|模式|标签|一下|一下儿|可好|好吗|好么|行吗|先|再|还|也|和|并|的|个|就|前|后|到|下|吧|呢|啊|呀|吗|啦|了|哦|嗯|呃|[#,.?!。、]/gu,"");
  if (extra) return null;
  return {targets,mentioned,families,clock};
}

function compile(names,slots,current) {
  if (!Array.isArray(names) || names.length!==slots.targets.size ||
      new Set(names).size!==names.length || names.some(name=>!slots.targets.has(name))) return null;
  const steps=[];
  for (const name of names) {
    const intent=slots.targets.get(name);
    if (current!==intent.app) steps.push({action:"open",activate:true,app:intent.app});
    steps.push({...intent,activate:false});
    current=intent.app;
  }
  return steps.length<=8 ? {steps,normalized:true,planner:"model"} : null;
}

export async function modelPlan({text,current,last,installed,directory,generate,signal,robust=false,adaptive=false,hasResult=false}) {
  const phrase=mandarin(text);
  if (!phrase) return null;
  if (adaptive && hasResult && installed.includes("calculator") && spokenCalculation(phrase)?.follow)
    return {planner:"local",normalized:true,steps:[
      ...(current==="calculator"?[]:[{app:"calculator",action:"open",activate:true}]),
      {app:"calculator",action:"calculate",text:phrase,activate:false}]};
  // An optional write is the only supported conditional. Anchor the clause
  // directly to a named destination. No model can infer permission to skip.
  const source=adaptive?phrase.replace(/(写到|写入|记到|填到|写在|输入到)(文本编辑器?(?:里|中)?)[,、]?如果(?:已经|已)?有内容就跳过(?=[,、]|然后|最后|再|$)/u,"$1$2"):phrase;
  const grounded=slots(source,current,installed,directory,robust,adaptive);
  if (source!==phrase) {
    const transfer=grounded?.targets.get("写入结果1");
    if (!transfer || transfer.action!=="axDraft") return null;
    transfer.skipOccupied=true;
  }
  if (!grounded) {
    // Retain legacy explicit commands (including contextual arithmetic and
    // generic controls) without letting a language model invent write payloads.
    if (adaptive && /写入|写到|记到|填到|写在|输入到|command|cmd|⌘/i.test(phrase)) return null;
    const parsed=taskPlan(text,current,last,installed,directory);
    return parsed && {...parsed,planner:"local"};
  }
  const count=grounded.mentioned.length;
  // Give the model a capability set, not a pre-ordered command sequence.
  const candidates=tools.filter(name=>grounded.targets.has(name) ||
      [...grounded.families.values()].some(names=>names.includes(name)));
  const bounded={...schema,properties:{steps:{type:"array",items:{type:"string",enum:candidates},minItems:count,maxItems:count}}};
  // Respect spoken order unless the request explicitly states a dependency.
  const expected=[...grounded.mentioned];
  if (expected.length===2 && /(?:之前|前)先/.test(phrase)) expected.reverse();
  if (expected.includes("续算") && expected.indexOf("续算")<expected.indexOf("算式1")) return null;
  const transfer=expected.indexOf("写入结果1");
  if (transfer>=0) {
    const calculations=expected.filter(k=>k.startsWith("算式")||k==="续算");
    if (calculations.length ? calculations.some(k=>expected.indexOf(k)>transfer) : !hasResult) return null;
  }
  const request={请求:source,可用工具:candidates,目标数量:count};
  for (let pass=0;pass<(robust?2:1);pass++) {
    const prompt=pass?system+"上次计划有重复、遗漏或顺序错误。仔细按要求核对目标顺序，每个工具最多出现一次，不要输出用于打开应用的额外动作。":system;
    const guidance=adaptive && candidates.some(k=>extraTools.includes(k))
      ? "访达菜单或快捷键选择视图用访达视图1，聚焦搜索框用聚焦1，选择标签用导航1，结果写到文本编辑用写入结果1，严格按先后顺序。" : "";
    const result=await generate(prompt+guidance,request,bounded,signal);
    signal.throwIfAborted();
    if (!result || Object.keys(result).length!==1 || !Array.isArray(result.steps) ||
        result.steps.length!==count || result.steps.some(name=>!candidates.includes(name))) return null;
    const targets=new Map(grounded.targets);
    const valid=result.steps.every((name,i)=>{
      if (grounded.families.get(expected[i])?.includes(name)) {
        targets.set(name,grounded.clock(name));
        return true;
      }
      return name===expected[i];
    });
    if (valid) {
      const plan=compile(result.steps,{targets},current);
      return plan && pass ? {...plan,corrected:true} : plan;
    }
  }
  return null;
}

const alternatives=["重新观察","改用控件树","停止"];
export async function recoveryPlan({failure,action,remaining,generate,signal}) {
  if (!["no_match","vision_reply","stale_snapshot"].includes(failure) ||
      !["tab","axClick","axFocus","axSearch"].includes(action)) return null;
  const data=await generate("你是本机操作规划器。当前步骤在定位阶段失败，尚未点击或输入。图片过期时选重新观察，视觉定位不匹配时选改用控件树，无法安全处理选停止。禁止跳过步骤或重做已完成步骤。",
    {原因:failure==="stale_snapshot"?"图片过期":"视觉定位不匹配",action,remaining},{type:"object",additionalProperties:false,required:["method"],properties:{method:{type:"string",enum:alternatives}}},signal);
  signal.throwIfAborted();
  if (!data || Object.keys(data).length!==1) return null;
  return data.method==="重新观察"?"observe":data.method==="改用控件树"?"accessibility":null;
}
