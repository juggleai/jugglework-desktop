import {randomUUID} from 'node:crypto';
import {checked} from './windows-plan.mjs';
import {planNativeControl,safeControlRequest} from './windows-safe-controls.mjs';

const safeText=s=>typeof s==='string' && s.trim() && !/[\p{C}\u2028\u2029]/u.test(s);
function checkGrant(plan,map,item,view){
  checked(plan.targetApp===item.app&&plan.targetTitle===item.title&&JSON.stringify(map.item)===JSON.stringify(item),'CAPABILITY_DENIED');
  checked(map.stableStamp&&view.stableStamp===map.stableStamp,'MAP_CHANGED');
}

// Bind a visible reference once. Never use traversal numbers or coordinates
// to find it again after another observation.
export function bindControls(map,ids){
  checked(Array.isArray(ids)&&ids.length>0&&ids.length<=4&&new Set(ids).size===ids.length,'INVALID_REFERENCES');
  return ids.map(id=>{
    checked(typeof id==='string'&&/^[1-9]\d?$/.test(id),'INVALID_REFERENCES');
    const matches=map.controls.filter(c=>c.id===id);
    checked(matches.length===1&&matches[0].identity,'AMBIGUOUS_TARGET');
    const {identity,role,name,enabled,selected,capabilities,state,options}=matches[0];
    return {identity,role,name,enabled,selected,capabilities,state,options};
  });
}

export function capabilityPlan(map,{task,goal,ids},segment=1){
  checked(safeText(task)&&task.length<=160&&safeText(map.item.app)&&safeText(map.item.title),'INVALID_PLAN');
  const refs=bindControls(map,ids);
  if(/^explorer$/i.test(map.item.app))checked(goal==='inspect','CAPABILITY_DENIED');
  if(goal.startsWith('view:')){
    checked(refs.length===1&&Number.isInteger(segment)&&segment>=1&&segment<=4&&map.stableStamp,'CAPABILITY_DENIED');
    const ref=refs[0],value=goal.slice(5);
    validateView(map.item,ref,value);
    const change=({up:'向上调整一个原生刻度',down:'向下调整一个原生刻度',on:'开启或选中',off:'关闭格式'})[value]??`设为 ${value}%`;
    const label=`第 ${segment} 段：#${ids[0]} ${ref.role}「${ref.name}」当前值 ${ref.state}，${change}。仅一次，回读后停止`;
    return Object.freeze({id:randomUUID(),task,app:'capability',semantic:true,segment,targetApp:map.item.app,targetTitle:map.item.title,
      steps:Object.freeze([Object.freeze({op:'view',value,label})])});
  }
  if(goal.startsWith('act:'))return actionPlan(map,task,refs,ids,goal.slice(4).split(','));
  const select=goal==='selectTab';
  checked(goal==='inspect'||(select&&refs.length===1),'CAPABILITY_DENIED');
  const steps=refs.map((ref,i)=>{
    checked(ref.capabilities?.includes('inspect') && (!ref.name||safeText(ref.name)),'CAPABILITY_DENIED');
    const label=`#${ids[i]} ${ref.role}「${ref.name||'未命名'}」`;
    return {op:'inspect',label:`核对原控件 ${label} 的身份及状态`};
  });
  if(select){
    const ref=refs[0];
    planNativeControl(map.item,map,ref,'selectTab',true);
    steps.push({op:'selectTab',label:`仅切换一次至 #${ids[0]}「${ref.name}」选项卡`},
      {op:'inspect',label:`重新观察并确认「${ref.name}」已选中`});
  }
  return Object.freeze({id:randomUUID(),task,app:'capability',semantic:true,targetApp:map.item.app,targetTitle:map.item.title,steps:Object.freeze(steps.map(s=>Object.freeze(s)))});
}

function locate(view,ref,after=false){
  const matches=view.controls.filter(c=>c.identity===ref.identity);
  checked(matches.length===1,'TARGET_CHANGED');
  const c=matches[0];
  checked(c.name===ref.name&&c.role===ref.role&&c.enabled===ref.enabled&&
    (after?c.selected===true:c.selected===ref.selected),'TARGET_CHANGED');
  checked((ref.capabilities??[]).every(k=>c.capabilities?.includes(k)),'CAPABILITY_DENIED');
  return c;
}

export function revalidateMap(map,view){
  checked(view.stamp && (view.stamp===map.stamp || (map.stableStamp && view.stableStamp===map.stableStamp)),'MAP_CHANGED');
  for(const ref of map.refs)locate(view,ref);
  return view.stamp!==map.stamp;
}

export async function runCapability({plan,map,item,image,check,call,progress,begin,initial}){
  if(plan.segment)return runView({plan,map,item,image,check,call,progress,begin,initial});
  if(plan.dynamic)return runActions({plan,map,item,image,check,call,progress,begin,initial});
  const report=[];
  let state=initial,phase='before',attempted=false,tab,ack;
  try{
    for(const [i,{op}] of plan.steps.entries()){
      await check();begin(op);
      const ref=map.refs[i]??map.refs[0];
      if(op==='selectTab'){
        checkGrant(plan,map,item,state);
        checked(!attempted&&map.refs.length===1&&i===1&&plan.steps.length===3&&plan.steps[2].op==='inspect','CAPABILITY_DENIED');
        tab=planNativeControl(item,state,ref,op,true);
        phase='dispatch';attempted=true;
        ack=await call('selectTab',{target:item,identity:tab.identity,stamp:tab.stamp});
        checked(ack.ok===true,'UNKNOWN_EFFECT');phase='verify';
        continue; // No verified progress until the independent observation.
      }else{
        if(i>0 || (image&&plan.steps.length===1))state=await call('visualMap',{target:item,image:image&&i===plan.steps.length-1});
        if(!attempted)revalidateMap(map,state);
        locate(state,ref,attempted);
        if(attempted){
          tab.verify(state,ack);
          report.push({step:i,op:'selectTab',verified:true});progress();
        }
      }
      report.push({step:i+1,op,verified:true});progress();
    }
    await check();checked(!image||state.png,'FINAL_IMAGE_UNAVAILABLE');
    return {ok:true,report,...(image?{png:state.png,width:state.width,height:state.height}:{})};
  }catch(e){
    const reason=['MAP_CHANGED','TARGET_CHANGED','CAPABILITY_DENIED','FINAL_IMAGE_UNAVAILABLE'].includes(e.message)?e.message:
      attempted?'SELECTION_UNVERIFIED':'OBSERVE_FAILED';
    return {ok:false,report,reason,phase,failedStep:report.length<plan.steps.length?report.length+1:undefined,mayHaveExecuted:attempted,reobserve:true,retry:false};
  }
}

const numeric=s=>typeof s==='string'&&/^-?\d{1,6}(?:\.\d{1,17})?$/.test(s);
function validateView(item,c,value){
  const paint=/^mspaint$/i.test(item.app),note=/^notepad$/i.test(item.app);
  checked(c.enabled===true&&c.capabilities?.includes('view')&&Array.isArray(c.options)&&c.options.includes(value)&&value!==c.state,'CAPABILITY_DENIED');
  if(c.role==='Slider'){
    checked(paint&&/^(Zoom( level| slider)?|缩放(级别|滑块|比例)?)$/i.test(c.name)&&numeric(c.state)&&/^(up|down|50|75|100|125|150|200)$/.test(value),'CAPABILITY_DENIED');
  }else{
    const tool=/^(Pencil|Eraser|Color picker|Magnifier|Brush|Fill with color|铅笔|橡皮擦|取色器|放大镜|画笔|用颜色填充|Black|White|Red|Blue|Green|Yellow|Orange|Purple|Gray|黑色|白色|红色|蓝色|绿色|黄色|橙色|紫色|灰色)$/;
    const format=/^(?:(?:Bold|加粗|粗体)(?: ?\(Ctrl\+B\))?|(?:Italic|斜体)(?: ?\(Ctrl\+I\))?|(?:Strikethrough|删除线)(?: ?\(Ctrl\+Shift\+X\))?)$/;
    checked(['on','off'].includes(c.state)&&['on','off'].includes(value)&&(
      paint&&tool.test(c.name)&&value==='on'&&['Button','RadioButton','ListItem','CheckBox'].includes(c.role)||
      note&&format.test(c.name)&&['Button','CheckBox'].includes(c.role)),'CAPABILITY_DENIED');
  }
}

async function runView({plan,map,item,image,check,call,progress,begin,initial}){
  const report=[],segment=plan.segment;
  let phase='before';
  try{
    await check();begin('view');revalidateMap(map,initial);
    const ref=map.refs[0],c=locate(initial,ref),{value}=plan.steps[0];
    checked(c.state===ref.state&&initial.stableStamp===map.stableStamp,'MAP_CHANGED');
    validateView(item,c,value);
    phase='dispatch';
    const ack=await call('viewControl',{target:item,identity:c.identity,stamp:initial.stamp,value});
    if(ack.ok===false){
      if(ack.phase==='verify')phase='verify';
      const reason=/^(?:DISPATCH_UNCERTAIN|READ_(?:TIMEOUT|MISMATCH|UNSTABLE|CONTEXT|DOCUMENT|IDENTITY|FAILED)|TAKEOVER|CONTROL_DENIED|STALE_TARGET|LABEL_CHANGED|UNSAFE_TREE|VERIFY_FAILED)$/.test(ack.reason)?ack.reason:'UNKNOWN_EFFECT';
      return {ok:false,segment,report,phase,reason,mayHaveExecuted:true,retry:false,reobserve:true};
    }
    phase='verify';
    checked(ack.ok===true&&ack.verified===true&&ack.stableStamp&&ack.stableStamp!==initial.stableStamp,'UNKNOWN_EFFECT');
    const after=await call('visualMap',{target:item,image});
    checked(after.stableStamp===ack.stableStamp,'MAP_CHANGED');
    const hits=after.controls.filter(x=>x.identity===c.identity);
    const next=hits[0];
    checked(hits.length===1&&next.enabled&&next.role===c.role&&next.name===c.name&&next.state===ack.state,'TARGET_CHANGED');
    checked(['up','down'].includes(value)?numeric(next.state)&&(value==='up'?+next.state>+c.state:+next.state<+c.state):next.state===value,'UNKNOWN_EFFECT');
    await check();
    report.push({step:1,op:'view',verified:true,before:c.state,after:next.state});progress();
    checked(!image||after.png,'FINAL_IMAGE_UNAVAILABLE');
    return {ok:true,report,segment,requiresNewApproval:true,...(image?{png:after.png,width:after.width,height:after.height}:{})};
  }catch(e){
    const reason=['CAPABILITY_DENIED','MAP_CHANGED','TARGET_CHANGED','FINAL_IMAGE_UNAVAILABLE','VIEW_CONTROL_TAKEOVER','VIEW_CONTROL_CHANGED','VIEW_CONTROL_FOCUS_TIMEOUT','NATIVE_TIMEOUT','PLAN_TIMEOUT'].includes(e.message)?e.message:phase==='before'?'OBSERVE_FAILED':'UNKNOWN_EFFECT';
    return {ok:false,segment,report,phase,reason,mayHaveExecuted:phase!=='before',retry:false,reobserve:true};
  }
}

// Action policy is deliberately narrower than UIA pattern availability.
function actionPlan(map,task,refs,ids,tokens){
  const deny=ok=>checked(ok,'CAPABILITY_DENIED');
  const list=map.item.app==='JWChecklist';
  deny((list||map.item.app==='JWRequest')&&tokens.length===refs.length&&map.stableStamp);
  const used=new Set();
  const steps=refs.map((r,i)=>{
    const token=tokens[i];
    const {op,value=op==='select'?'on':''}=safeControlRequest({ids:[ids[i]],goal:`act:${token}`});
    deny(!used.has(op)&&r.enabled&&r.capabilities?.includes(op)&&safeText(r.name));
    deny(map.controls.filter(c=>c.identity===r.identity||(c.role===r.role&&c.name===r.name)).length===1);
    let text;
    switch(op){
      case 'fill':
        deny(list&&r.role==='Edit'&&r.name==='清单标题'&&r.state==='empty'&&!/密码|口令|密钥|令牌|验证码/.test(value));
        text=`仅在空白时填写「${value}」并核对`;break;
      case 'toggle':
        deny(list&&r.role==='CheckBox'&&r.name==='标记'&&['on','off'].includes(r.state));
        text=value==='on'?'设为勾选':'取消勾选';break;
      case 'select':
        deny((list?r.role==='ListItem'&&['普通','重要'].includes(r.name):r.role==='RadioButton'&&['普通','紧急'].includes(r.name))&&['on','off'].includes(r.state));
        text='设为选中';break;
      case 'choose':
        deny(!list&&r.role==='ComboBox'&&r.name==='类别'&&r.options?.includes(value)&&r.options.includes(r.state));
        text=`选择「${value}」`;break;
      case 'invoke':
        deny(list&&r.role==='Button'&&r.name==='生成预览'&&i===refs.length-1&&(r.state==='ready'||(r.state==='needsFill'&&used.has('fill'))));
        text='标题有效后生成一次本地预览并锁定表单，不保存、不提交';break;
    }
    // A pending preview must first become ready in the native fill readback.
    if(op!=='invoke'||r.state==='ready')planNativeControl(map.item,map,r,op,value);
    used.add(op);
    return Object.freeze({op,value,label:`#${ids[i]} ${r.role}「${r.name}」：${text}`});
  });
  return Object.freeze({id:randomUUID(),task,app:'capability',semantic:true,dynamic:true,targetApp:map.item.app,targetTitle:map.item.title,steps:Object.freeze(steps)});
}

async function runActions({plan,map,item,image,check,call,progress,begin,initial}){
  const report=[];
  let view=initial,attempted=false,phase='before';
  try{
    checkGrant(plan,map,item,initial);
    checked(['JWChecklist','JWRequest'].includes(item.app)&&map.refs.length===plan.steps.length,'CAPABILITY_DENIED');
    revalidateMap(map,view);
    for(const [i,{op,value}] of plan.steps.entries()){
      await check();begin(op);
      const ref=map.refs[i],c=locate(view,ref);
      checked(c.enabled&&c.capabilities.includes(op)&&view.stamp&&view.stableStamp,'CAPABILITY_DENIED');
      checked(op==='invoke'?c.state==='ready':c.state===ref.state,'MAP_CHANGED');
      if(op==='choose')checked(c.options?.includes(value),'CAPABILITY_DENIED');
      const control=planNativeControl(item,view,ref,op,value),{skipped}=control;
      let expected=view.stableStamp,ack;
      if(!skipped){
        phase='dispatch';attempted=true;
        ack=await call('actControl',{target:item,identity:control.identity,stamp:control.stamp,action:op,value});
        checked(ack.ok===true&&ack.verified===true&&ack.stableStamp,'UNKNOWN_EFFECT');
        expected=ack.stableStamp;
      }
      phase='verify';
      view=await call('visualMap',{target:item,image:image&&i===plan.steps.length-1});
      checked(view.stableStamp===expected,'MAP_CHANGED');
      control.verify(view,ack);
      report.push({step:i+1,op,skipped,verified:true});progress();phase='before';
    }
    await check();checked(!image||view.png,'FINAL_IMAGE_UNAVAILABLE');
    return {ok:true,report,...(image?{png:view.png,width:view.width,height:view.height}:{})};
  }catch(e){
    const reason=['MAP_CHANGED','TARGET_CHANGED','CAPABILITY_DENIED','FINAL_IMAGE_UNAVAILABLE'].includes(e.message)?e.message:attempted?'UNKNOWN_EFFECT':'OBSERVE_FAILED';
    return {ok:false,report,reason,phase,failedStep:report.length<plan.steps.length?report.length+1:undefined,mayHaveExecuted:attempted,reobserve:true,retry:false};
  }
}
