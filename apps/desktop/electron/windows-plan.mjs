import {randomUUID} from 'node:crypto';

class PlanError extends Error {}
function requirePlan(ok,reason='INVALID_PLAN') { if(!ok)throw new PlanError(reason); }

function expandCalculation(raw){
  const match=/^calc:(0|[1-9][0-9]{0,4})([+*/-])(0|[1-9][0-9]{0,4})$/.exec(raw);
  requirePlan(match);
  const [,left,op,right]=match;
  const a=Number(left),b=Number(right);
  requirePlan(op!=='/' || (b!==0 && a%b===0));
  const result=op==='+'?a+b:op==='-'?a-b:op==='*'?a*b:a/b;
  const digits=value=>[...value].map((key,i)=>`press:${key}:${value.slice(0,i+1)}`);
  return [...digits(left),`press:${op}:${left}`,...digits(right),`press:=:${result}`];
}

// Closed grammar: no executable script, raw coordinates, selectors, or loops.
export function compilePlan({task,app,steps}) {
  requirePlan(typeof task==='string' && task.trim() && task.length<=160 && !/[\p{C}\u2028\u2029]/u.test(task));
  requirePlan(['notepad','calculator','checklist','request'].includes(app) && Array.isArray(steps) && steps.length>0 && steps.length<=12);
  if(app==='request')return requestPlan(task,steps);
  if(app==='checklist')return checklistPlan(task,steps);
  if(app==='calculator' && steps.length===1 && typeof steps[0]==='string' && steps[0].startsWith('calc:')){
    steps=expandCalculation(steps[0]);
    requirePlan(steps.length<=12);
  }
  let typed=false;
  const compiled=steps.map(raw=>{
    requirePlan(typeof raw==='string' && raw.length<=512 && !/[\p{C}\u2028\u2029]/u.test(raw));
    if(raw==='focus')return {op:raw,label:'激活所选窗口；若未自动切换，请在 12 秒内手动切到该窗口'};
    if(app==='calculator'){
      const press=/^press:([0-9+*/=-]):(-?\d{1,12})$/.exec(raw);
      requirePlan(press);
      const [,key,expected]=press;
      const button={'+':'plus','-':'minus','*':'multiply','/':'divide','=':'equal'}[key]??'num'+key;
      return {op:'invoke',button:button+'Button',key,expected,label:`按 ${key}，核对显示 ${expected}`};
    }
    if(raw==='click')return {op:raw,label:'单击正文编辑区中心，核对焦点'};
    if(raw==='assert_empty')return {op:raw,label:'确认正文为空'};
    if(raw==='assert_focused')return {op:raw,label:'确认正文编辑区已聚焦'};
    if(/^key:(Home|End|Left|Right)$/.test(raw))return {op:'keypress',key:raw.slice(4),label:`按 ${raw.slice(4)}，核对光标移动`};
    if(/^scroll:-?[1-3]$/.test(raw))return {op:'scroll',amount:Number(raw.slice(7)),label:`滚动${raw.includes('-')?'向下':'向上'} ${raw.at(-1)} 格，核对方向`};
    requirePlan(!typed && /^type:[\u3400-\u4dbf\u4e00-\u9fff、。，！？：； ]+$/u.test(raw) && /[\u3400-\u4dbf\u4e00-\u9fff]/u.test(raw));
    typed=true;
    return {op:'type',text:raw.slice(5),label:`在空白编辑区输入并核对：「${raw.slice(5)}」`};
  });
  return Object.freeze({id:randomUUID(),app,task,steps:Object.freeze(compiled.map(s=>Object.freeze(s)))});
}

function one(elements,predicate){
  const matches=elements.filter(predicate);
  requirePlan(matches.length===1 && matches[0].identity,'TARGET_NOT_UNIQUE');
  return matches[0];
}

/** @typedef {{item: unknown, position:number, length:number, identity:string, stamp:string, remaining:Array<{op:string}>, sent:boolean}} NavigationCheckpoint */
/** @type {(op:string) => void} */
const ignoreBegin = () => {};
/** @type {(checkpoint:NavigationCheckpoint) => void} */
const ignorePause = () => {};

export async function executePlan({plan,item,image,check,call,progress,begin=ignoreBegin,checkpoint,pause=ignorePause}){
  if(plan.app==='request')return runRequest({plan,item,image,check,call,progress,begin});
  if(plan.app==='checklist')return runChecklist({plan,item,image,check,call,progress,begin});
  const report=[];
  let index=0,phase='before',editorIdentity=checkpoint?.identity,previousDisplay,position=checkpoint?.position;
  const textLength=checkpoint?.length??plan.steps.find(s=>s.op==='type')?.text.length;
  let typedStamp=checkpoint?.stamp,dispatch;
  function saveNavigation(state,offset,sent){
    const remaining=plan.steps.slice(index+(sent?1:0));
    if(plan.resume || plan.app!=='notepad' || !typedStamp || editor(state).documentStamp!==typedStamp ||
       !Number.isInteger(offset) || offset<0 || offset>textLength || remaining.length>10 ||
       !remaining.every(s=>s.op==='keypress'))return;
    pause({item,position:offset,length:textLength,identity:editorIdentity,stamp:typedStamp,remaining,sent});
  }
  const read=async(final=false,postType)=>{
    const state=await call('snapshot',{...item,control:true,plan:true,image:final&&image,...postType});
    requirePlan(state.stamp && Array.isArray(state.elements),'OBSERVE_FAILED');
    return state;
  };
  function editor(state){
    const e=one(state.elements,e=>e.role==='Document' && e.identity);
    editorIdentity??=e.identity;
    requirePlan(editorIdentity===e.identity,'EDITOR_CHANGED');
    return e;
  }
  try{
    let state=await read();
    if(plan.resume)requirePlan(checkpoint?.stamp && editor(state).documentStamp===checkpoint.stamp,'DOCUMENT_CHANGED');
    if(plan.app==='calculator')requirePlan(state.calculatorDisplay==='0' && !/\d/.test(state.calculatorExpression),'RESET_REQUIRED');
    for(const step of plan.steps){
      phase='before';dispatch=undefined;await check();begin(step.op);
      const {op}=step;
      let target;
      const request={target:item,stamp:state.stamp,op};
      if(op==='focus')request.awaitForeground=true;
      if(op==='invoke'){
        target=one(state.elements,e=>e.role==='Button'&&e.automationId===step.button);
      }else if(op!=='focus'){
        target=editor(state);
        if(op==='assert_position'||(op==='keypress'&&checkpoint)){
          requirePlan(target.documentStamp===typedStamp && state.foreground && target.focused && target.caret===position,'POSITION_CHANGED');
        }
        if(op==='assert_empty')requirePlan(target.empty===true,'NOT_EMPTY');
        if(op==='assert_focused')requirePlan(state.foreground && target.focused,'NOT_FOCUSED');
        if(op==='type'){
          requirePlan(target.empty===true && target.focused,'NOT_EMPTY_OR_FOCUS_LOST');request.text=step.text;
        }
        if(op==='keypress'){requirePlan(Number.isInteger(target.caret),'CARET_UNAVAILABLE');request.key=step.key;request.expectedCaret=target.caret;}
        if(op==='scroll'){requirePlan(Number.isFinite(target.scrollY),'SCROLL_UNAVAILABLE');request.amount=step.amount;}
      }
      if(!op.startsWith('assert_')){
        if(target){requirePlan(target.actions.includes(op),'ACTION_DENIED');request.elementId=target.id;}
        phase='dispatch';
        const result=await call('control',request);
        if(op==='keypress' && result.ok===false && result.dispatch==='not_sent' &&
           ['USER_INPUT','LOST_FOCUS','FOCUS_MISMATCH'].includes(result.reason)){
          dispatch='not_sent';
          saveNavigation(state,target.caret,false);
          throw new PlanError(result.reason);
        }
        requirePlan(result.ok,'UNKNOWN_EFFECT');
        if(op==='keypress')dispatch='sent';
        phase='verify';
        const before=state;
        state=await read(false,op==='type'?{typedIdentity:target.identity,typedText:step.text}:undefined);
        if(op==='focus')requirePlan(state.foreground,'FOCUS_FAILED');
        else if(op==='invoke'){
          requirePlan(state.calculatorDisplay===step.expected,'DISPLAY_MISMATCH');
          if(!/\d/.test(step.key))requirePlan(state.calculatorExpression!==before.calculatorExpression,'EXPRESSION_UNCHANGED');
          previousDisplay=state.calculatorDisplay;
        }else{
          const after=editor(state);
          if(op==='keypress' && typedStamp && after.documentStamp===typedStamp && (!after.focused||!state.foreground)){
            const next={Home:0,End:textLength,Left:target.caret-1,Right:target.caret+1}[step.key];
            if(next!==target.caret)saveNavigation(state,next,true);
          }
          requirePlan(after.focused&&state.foreground,'FOCUS_LOST');
          if(op==='type'){
            requirePlan(after.empty===false && typeof state.verifiedTitle==='string','READBACK_FAILED');
            item={...item,title:state.verifiedTitle}; // Local to this execution; never mutate the grant.
            typedStamp=after.documentStamp;
          }
          if(op==='keypress')requirePlan(Number.isInteger(after.caret) && (after.caret-target.caret)*(['Home','Left'].includes(step.key)?-1:1)>0,'CARET_UNCHANGED');
          if(op==='keypress'&&checkpoint){
            position={Home:0,End:textLength,Left:position-1,Right:position+1}[step.key];
            requirePlan(after.documentStamp===typedStamp && after.caret===position,'POSITION_CHANGED');
          }
          if(op==='scroll')requirePlan((after.scrollY-target.scrollY)*step.amount<0,'SCROLL_UNCHANGED');
        }
      }
      report.push({step:++index,op,verified:true,...(op==='invoke'?{display:previousDisplay}:{})});progress();
    }
    phase='final';
    if(image){const final=await read(true);requirePlan(final.stamp===state.stamp && final.png,'FINAL_IMAGE_UNAVAILABLE');
      if(checkpoint)requirePlan(final.foreground && editor(final).focused && editor(final).caret===position,'POSITION_CHANGED');state=final;}
    await check();
    return {ok:true,report,display:previousDisplay,...(image?{png:state.png,width:state.width,height:state.height}:{})};
  }catch(e){
    const reason=e instanceof PlanError?e.message:'EXECUTION_STOPPED';
    return {ok:false,report,failedStep:phase==='final'?undefined:index+1,phase,reason,
      dispatch:phase==='dispatch'||phase==='verify'?dispatch??'unknown':undefined,
      mayHaveExecuted:dispatch!=='not_sent' && (phase==='dispatch'||phase==='verify'),retry:false};
  }
}

export function checked(condition,reason){requirePlan(condition,reason);}

export function resumePlan(point){
  requirePlan(point.remaining.every(s=>s.op==='keypress')&&point.remaining.length<=10);
  const steps=[Object.freeze({op:'focus',label:'激活原窗口，请手动切回并保持原光标位置'}),
    Object.freeze({op:'assert_position',label:`核对原正文、编辑器及光标偏移 ${point.position}。${point.sent?'上次按键已派发，只核验效果':'上次按键未派发，核对通过后从该键继续'}`}),...point.remaining];
  return Object.freeze({id:randomUUID(),app:'notepad',task:'续接记事本导航，不重复输入',resume:true,steps:Object.freeze(steps)});
}

function requestPlan(task,steps){
  requirePlan(steps.length===1 && typeof steps[0]==='string');
  const match=/^draft:(设备|软件):(普通|紧急)$/.exec(steps[0]);requirePlan(match);
  const [,category,urgency]=match;
  const actions=[{op:'category',value:category,label:`在编辑页按需选择类别「${category}」`},
    {op:'urgency',value:urgency,label:`按需选择优先级「${urgency}」`},
    {op:'tab',value:'摘要',label:'按需切换到摘要页，不保存或提交'},
    {op:'assert_summary',label:`核对「${category} · ${urgency}」`}];
  return Object.freeze({id:randomUUID(),app:'request',task,dynamic:true,steps:Object.freeze(actions.map(s=>Object.freeze(s)))});
}

async function runRequest({plan,item,image,check,call,progress,begin}){
  const report=[],ids=new Map();let phase='before';
  const [category,urgency]=plan.steps.map(s=>s.value);
  const observe=async(capture=false)=>{
    const s=await call('requestForm',{op:'observe',target:item,image:capture});
    requirePlan(s.stamp && ['设备','软件'].includes(s.category)&&['普通','紧急'].includes(s.urgency)&&['编辑','摘要'].includes(s.tab),'OBSERVE_FAILED');
    const roles={'编辑':'TabItem','摘要':'TabItem'};
    if(s.tab==='编辑')Object.assign(roles,{category:'ComboBox','普通':'RadioButton','紧急':'RadioButton'});
    requirePlan(s.fields.length===Object.keys(roles).length,'CONTROL_CHANGED');
    for(const [key,role] of Object.entries(roles)){
      const field=one(s.fields,f=>f.key===key&&f.role===role&&f.enabled);
      requirePlan(!ids.has(key)||ids.get(key)===field.identity,'CONTROL_CHANGED');ids.set(key,field.identity);
    }
    requirePlan(new Set(ids.values()).size===ids.size,'CONTROL_CHANGED');return s;
  };
  try{
    let s=await observe();
    for(const {op,value} of plan.steps){
      phase='before';await check();begin(op);
      const skip=op!=='assert_summary' && s[op]===value;
      if(op==='assert_summary'){
        const final=await observe(image);
        requirePlan(final.stamp===s.stamp && final.tab==='摘要' && final.category===category && final.urgency===urgency && final.summary===`${category} · ${urgency}`,'SUMMARY_MISMATCH');
        requirePlan(!image||final.png,'FINAL_IMAGE_UNAVAILABLE');s=final;
      }else if(!skip){
        requirePlan(s.tab==='编辑','EDIT_TAB_REQUIRED');
        const expected={...s,[op]:value};phase='dispatch';
        requirePlan((await call('requestForm',{target:item,stamp:s.stamp,op,value})).ok,'UNKNOWN_EFFECT');
        phase='verify';s=await observe();
        requirePlan(['category','urgency','tab'].every(k=>s[k]===expected[k]),'UNEXPECTED_CONTROL_STATE');
      }
      report.push({step:report.length+1,op,verified:true,skipped:skip});progress();
    }
    phase='final';await check();return {ok:true,report,summary:s.summary,...(image?{png:s.png,width:s.width,height:s.height}:{})};
  }catch(e){return {ok:false,report,phase,failedStep:phase==='final'?undefined:report.length+1,reason:e instanceof PlanError?e.message:'EXECUTION_STOPPED',mayHaveExecuted:['dispatch','verify'].includes(phase),retry:false};}
}

function checklistPlan(task,steps){
  const [start,fill,...tail]=steps;
  requirePlan(start==='assert_blank' && typeof fill==='string' && /^fill:[一-龥]{1,32}$/u.test(fill));
  requirePlan(tail.pop()==='assert_preview' && tail.pop()==='preview');
  const text=fill.slice(5);
  /** @type {Array<{op:string,label:string,text?:string,priority?:string}>} */
  const actions=[{op:start,label:'核对空标题、未勾选、普通优先级和空预览'},
    {op:'fill',text,label:`在空标题框填写「${text}」`}];
  for(const raw of tail){
    requirePlan(raw==='toggle'||raw==='select:重要');
    const op=raw==='toggle'?'toggle':'select';
    requirePlan(!actions.some(s=>s.op===op));
    actions.push(op==='toggle'?{op,label:'勾选标记'}:{op,priority:'重要',label:'选择优先级「重要」'});
  }
  const expected=`${text} · ${tail.includes('select:重要')?'重要':'普通'} · ${tail.includes('toggle')?'已标记':'未标记'}`;
  actions.push({op:'preview',label:'生成本地预览并锁定表单，不保存、不提交'},
    {op:'assert_preview',label:`核对预览「${expected}」`});
  return Object.freeze({id:randomUUID(),app:'checklist',task,steps:Object.freeze(actions.map(s=>Object.freeze(s)))});
}

const roles={title:'Edit',star:'CheckBox','普通':'ListItem','重要':'ListItem',preview:'Button'};
async function runChecklist({plan,item,image,check,call,progress,begin}){
  const report=[], expected={title:'',priority:'普通',star:false,preview:''};
  let phase='before',identities;
  async function observe(capture=false){
    const s=await call('checklist',{target:item,op:'observe',image:capture});
    requirePlan(s.stamp && Array.isArray(s.fields)&&s.fields.length===5,'OBSERVE_FAILED');
    const ids=Object.entries(roles).map(([key,role])=>{
      const field=one(s.fields,e=>e.key===key&&e.role===role);
      requirePlan(field.enabled===!expected.preview,'UNEXPECTED_CONTROL_STATE');
      return field.identity;
    });
    identities??=ids;
    requirePlan(new Set(ids).size===5 && ids.every((v,i)=>v===identities[i]),'CONTROL_CHANGED');
    requirePlan(Object.keys(expected).every(k=>expected[k]===s[k]),'CHECKLIST_MISMATCH');
    return s;
  }
  try{
    let state;
    for(const {op,text,priority} of plan.steps){
      phase='before';await check();begin(op);
      if(op.startsWith('assert_')){
        state=await observe(op==='assert_preview'&&image);
      }else{
        const request={op,target:item,stamp:state.stamp};
        if(op==='fill')expected.title=request.text=text;
        if(op==='toggle')expected.star=true;
        if(op==='select')expected.priority=request.priority=priority;
        if(op==='preview')expected.preview=`${expected.title} · ${expected.priority} · ${expected.star?'已标记':'未标记'}`;
        phase='dispatch';requirePlan((await call('checklist',request)).ok,'UNKNOWN_EFFECT');
        phase='verify';state=await observe();
      }
      report.push({step:report.length+1,op,verified:true});progress();
    }
    phase='final';await check();requirePlan(!image||state.png,'FINAL_IMAGE_UNAVAILABLE');
    return {ok:true,report,...(image?{png:state.png,width:state.width,height:state.height}:{})};
  }catch(e){
    return {ok:false,report,failedStep:phase==='final'?undefined:report.length+1,phase,reason:e instanceof PlanError?e.message:'EXECUTION_STOPPED',mayHaveExecuted:['dispatch','verify'].includes(phase),retry:false};
  }
}
