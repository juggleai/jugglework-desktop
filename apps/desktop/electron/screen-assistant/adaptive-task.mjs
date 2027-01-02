import { controlIntent } from "./generic-controls.mjs";

export const extraTools = ["访达视图1","访达视图2","聚焦1","聚焦2","导航1","导航2","写入结果1"];
export const canInspect = new Set(["tab","axView","axPanel","axClick","axFocus","axSearch","axType","axDraft","axScroll","axPlace"]);

// Interpret shortcuts by their safe semantic equivalent. Never send a key event.
export function extraClause(q,current,resolve,add) {
  if (/^(?:这个|刚才的|上一步的)?(?:计算)?(?:结果|答案)(?:写入|写到|记到|填到|写在|输入到)文本编辑器?(?:里|中)?$/.test(q))
    return add("写入结果","editor","axDraft","");
  const menu=/^(访达|finder)?(?:的)?(?:显示菜单)?(?:切到|切换到|切成|换成|设置为|设为|改为|显示为|用|选择)?(图标|列表|分栏|画廊)(?:视图|模式)$/i.exec(q);
  const shortcut=/^(访达|finder)?(?:快捷键|用)?(?:command|cmd|⌘)\+?([1234一二三四])$/i.exec(q);
  if (menu || shortcut) {
    if (!menu?.[1] && !shortcut?.[1] && current!=="finder") return "无效";
    const index=shortcut ? "1234一二三四".indexOf(shortcut[2])%4 : 0;
    return add("访达视图","finder","axView",menu?.[2]??["图标","列表","分栏","画廊"][index]);
  }
  const field=/^(.*?)(?:里|中|的)?(?:聚焦搜索框|定位到搜索框|选择搜索框|(?:快捷键)?(?:command|cmd|⌘)\+?f)$/i.exec(q);
  if (field) return add("聚焦",resolve(field[1]),"axFocus","搜索框");
  const nav=/^(.*?)(?:里|中|的)?(?:选择|点一下)([\p{L}]{1,20})(?:标签|选项卡)$/u.exec(q);
  if (nav) {
    const app=resolve(nav[1]);
    const intent=controlIntent("选择"+nav[2],app);
    return intent?.action==="axClick" ? add("导航",app,intent.action,intent.argument) : "无效";
  }
}

// The decision model only sees capabilities and current observation enums.
// Selection is checked against this observation even if the model ignores the schema.
export async function decideNext({state,action,visual,remaining,generate,signal}) {
  if (!canInspect.has(action) || !["ready","satisfied","optionalOccupied"].includes(state)) return "stop";
  const choices=state!=="ready"?["跳过","停止"]:visual?["控件","视觉","停止"]:["控件","停止"];
  const schema={type:"object",additionalProperties:false,required:["method"],properties:{method:{type:"string",enum:choices}}};
  const result=await generate("你是本机任务执行器。依据本步的状态返回一个 method。状态为可操作时选控件，已完成或有条件略过时选跳过；只有明确报告危险才选停止。若本步需要图像辅助且允许视觉，可选视觉。后续列表仅供参考。",
    {状态:state==="optionalOccupied"?"有条件略过":state==="satisfied"?"已完成":"可操作",动作:action,后续:remaining,可选:choices},schema,signal);
  signal.throwIfAborted();
  if (!result || Object.keys(result).length!==1 || !choices.includes(result.method)) return "stop";
  return ({"跳过":"skip","控件":"native","视觉":"vision"})[result.method]??"stop";
}

export function interruptPhrase(text) {
  return typeof text==="string" && /^(?:请|帮我)?(?:先)?(?:停一下|停一停|停止操作|停止任务|取消任务|别做了|暂停操作|停下来)(?:吧)?$/.test(
    text.normalize("NFKC").replace(/[\s。,.、!?]/gu,""));
}
