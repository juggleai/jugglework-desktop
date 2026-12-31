import {bindControls} from './windows-capabilities.mjs';
import {compilePlan} from './windows-plan.mjs';
import {compileTask} from './windows-task.mjs';

const formats={加粗:'bold',斜体:'italic',删除线:'strike'};
const names={
  bold:/^(Bold|加粗|粗体)( ?\(Ctrl\+B\))?$/,
  italic:/^(Italic|斜体)( ?\(Ctrl\+I\))?$/,
  strike:/^(Strikethrough|删除线)( ?\(Ctrl\+Shift\+X\))?$/,
  zoom:/^(Zoom( level| slider)?|缩放(级别|滑块|比例)?)$/i
};

// No trimming or substring extraction: the entire input is the preview label.
export function parseIntent(label){
  if(typeof label!=='string'||label.length>32)return null;
  const note=/^记事本(开启|关闭)((?:加粗|斜体|删除线)(?:和(?:加粗|斜体|删除线)){0,2})$/.exec(label);
  if(note){
    const kinds=note[2].split('和').map(word=>formats[word]);
    if(new Set(kinds).size!==kinds.length)return null;
    return Object.freeze({app:'Notepad',capability:'format',label,total:kinds.length,
      kinds:Object.freeze(kinds),value:note[1]==='开启'?'on':'off'});
  }
  if(label==='画图放大'||label==='画图缩小'){
    return Object.freeze({app:'Paint',capability:'zoom',label,total:1,
      kinds:Object.freeze(['zoom']),value:label==='画图放大'?'up':'down'});
  }
  const calc=/^计算器 ?(0|[1-9]\d{0,4})([+*/-])(0|[1-9]\d{0,4})$/.exec(label);
  if(!calc)return null;
  const [,left,op,right]=calc;
  if(op==='/'&&(right==='0'||Number(left)%Number(right)!==0))return null;
  // One press per digit, plus the operator and equals.
  return Object.freeze({app:'Calculator',capability:'calc',label,total:left.length+right.length+2,
    expression:left+op+right});
}

function controlId(map,kind){
  const matches=map.controls.filter(c=>(kind==='zoom'?c.role==='Slider':['Button','CheckBox'].includes(c.role))
    &&names[kind].test(c.name));
  if(matches.length!==1)throw Error('AMBIGUOUS_TARGET');
  return matches[0].id;
}

// Use the returned plan as grant.plan and its bound map as grant.map (absent for calc).
export function compileIntent(intent,map){
  const parsed=parseIntent(intent?.label);
  if(!parsed||parsed.app!==intent.app||parsed.capability!==intent.capability||parsed.total!==intent.total)
    throw Error('INVALID_INTENT');
  // Derive every action from the validated label, never from caller-supplied steps.
  const {label:task,app,expression,kinds,value}=parsed;
  if(app==='Calculator'){
    if(map!=null)throw Error('INVALID_MAP');
    return compilePlan({task,app:'calculator',steps:[`calc:${expression}`]});
  }
  if(!Array.isArray(map?.controls)||map.item?.app?.toLowerCase()!==(app==='Paint'?'mspaint':'notepad'))
    throw Error('INVALID_MAP');
  const ids=kinds.map(kind=>controlId(map,kind));
  const plan=compileTask(map,{task,ids,values:kinds.map(()=>value)});
  const refs=bindControls(map,ids).map(ref=>Object.freeze({...ref,
    capabilities:Object.freeze([...ref.capabilities]),options:ref.options&&Object.freeze([...ref.options])}));
  const bound=Object.freeze({stamp:map.stamp,stableStamp:map.stableStamp,
    item:Object.freeze({...map.item}),refs:Object.freeze(refs)});
  return Object.freeze({...plan,map:bound});
}
