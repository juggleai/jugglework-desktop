import {compilePlan,checked} from './windows-plan.mjs';

// Numbered regions are references, never click coordinates. The renderer and
// model cannot supply process identities, labels, native ops or screen points.
export function semanticPlan(map,packet){
  const {task,goal,ids}=packet;
  checked(Array.isArray(ids)&&ids.length>0&&ids.length<=12&&ids.every(id=>typeof id==='string'&&/^[1-9]\d?$/.test(id)),'INVALID_REFERENCES');
  checked(typeof goal==='string'&&goal.length<=100,'INVALID_GOAL');
  let app,steps,selectors;
  const draft=/^draft:(设备|软件):(普通|紧急)$/.exec(goal);
  const list=/^check:([一-龥]{1,32})$/.exec(goal);
  const note=/^note:([一-龥]{1,32})$/.exec(goal);
  if(map.item.app==='JWRequest'&&draft){
    app='request';steps=[goal];selectors=[['ComboBox'],['RadioButton',draft[2]],['TabItem','摘要']];
  }else if(map.item.app==='JWChecklist'&&list){
    app='checklist';steps=['assert_blank',`fill:${list[1]}`,'toggle','select:重要','preview','assert_preview'];
    selectors=[['Edit'],['CheckBox','标记'],['ListItem','重要'],['Button','生成预览']];
  }else if(/^notepad$/i.test(map.item.app)&&note){
    app='notepad';steps=['focus','assert_empty','click','assert_focused',`type:${note[1]}`];selectors=[['Document']];
  }else checked(false,'UNSUPPORTED_GOAL');
  checked(ids.length===selectors.length,'INVALID_REFERENCES');
  const refs=selectors.map(([role,name],i)=>{
    const matches=map.controls.filter(c=>c.role===role&&(!name||name===c.name));
    checked(matches.length===1,'AMBIGUOUS_TARGET');
    const c=matches[0];checked(c.id===ids[i]&&c.enabled===true&&c.identity,'CONTROL_CHANGED');
    return '#'+c.id+' '+role+(name?' '+name:'');
  });
  const base=compilePlan({task,app,steps});
  return Object.freeze({...base,semantic:true,targetTitle:map.item.title,
    steps:Object.freeze(base.steps.map((s,i)=>i?s:Object.freeze({...s,label:`定位 ${refs.join('、')}；${s.label}`})))});
}

export function visualFailure(code){
  if(/^VISUAL_MAP_TREE_(ROOT|OWNER|PROCESS|ROLE|SECRET|NAME|ID|LABEL|TYPENAME|CHILD|SIBLING)_(STALE|ACCESS|COM|INVALID|NULL|ARG|UNSUPPORTED|OTHER)$/.test(code))return code;
  if(/^VISUAL_MAP_APP_DENIED_(PROCESS|TITLE|CLASS|HOST)$/.test(code))return code;
  if(/SENSITIVE|UNSAFE_TREE|PATH_DENIED|FOREIGN_ELEMENT/.test(code))return 'SENSITIVE_TARGET';
  if(/STALE_TARGET/.test(code))return 'WINDOW_CHANGED';
  if(/AMBIGUOUS/.test(code))return 'AMBIGUOUS_TARGET';
  if(/MAPPING/.test(code))return 'MAPPING_UNCERTAIN';
  if(code==='MAP_CHANGED'||code==='VISUAL_MAP_CHANGED')return 'MAP_CHANGED';
  if(/^(?:HOST_IO_FAILED|HOST_START_FAILED|HOST_FAILED|NATIVE_TIMEOUT|VISUAL_MAP_(?:TREE_FAILED|NO_IDENTITY|APP_DENIED|WINDOW_DENIED|INVALID_TARGET|CAPTURE|IMAGE_LIMIT|ANNOTATION|LABEL_CHANGED|CAPTURE_CHANGED))$/.test(code))return code;
  return 'OBSERVE_FAILED';
}
