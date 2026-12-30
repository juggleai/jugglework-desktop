import {randomUUID} from 'node:crypto';
import {bindControls,capabilityPlan,revalidateMap} from './windows-capabilities.mjs';

function requireThat(ok,code='CAPABILITY_DENIED'){if(!ok)throw Error(code);}
const switches=['on','off'];
const number=s=>typeof s==='string'&&/^-?\d{1,6}(?:\.\d{1,17})?$/.test(s);
const fields=view=>view.controls.filter(c=>typeof c.state==='string');
function key(c,note){
  if(note){
    if(!['Button','CheckBox'].includes(c.role))return;
    if(/^(Bold|加粗|粗体)( ?\(Ctrl\+B\))?$/.test(c.name))return 'bold';
    if(/^(Italic|斜体)( ?\(Ctrl\+I\))?$/.test(c.name))return 'italic';
    if(/^(Strikethrough|删除线)( ?\(Ctrl\+Shift\+X\))?$/.test(c.name))return 'strike';
  }else{
    if(c.role==='Slider'&&/^(Zoom( level| slider)?|缩放(级别|滑块|比例)?)$/i.test(c.name))return 'zoom';
    if(['Button','RadioButton','CheckBox','ListItem'].includes(c.role)&&/^(Pencil|Eraser|Color picker|Magnifier|Brush|Fill with color|铅笔|橡皮擦|取色器|放大镜|画笔|用颜色填充)$/.test(c.name))return 'tool';
  }
}
export function compileTask(map,packet){
  const {task,ids,values}=packet;
  requireThat(Object.keys(packet).every(k=>['task','ids','values','op','mapId'].includes(k)));
  requireThat(Array.isArray(values)&&Array.isArray(ids)&&values.length===ids.length&&map.stableStamp);
  const refs=bindControls(map,ids),note=/^notepad$/i.test(map.item.app);
  requireThat(note||/^mspaint$/i.test(map.item.app));
  const used=new Set();
  const steps=refs.map((c,i)=>{
    const kind=key(c,note),value=values[i],skip=value===c.state;
    requireThat(kind&&!used.has(kind)&&c.enabled&&c.capabilities.includes('inspect'));
    requireThat(map.controls.filter(x=>x.identity===c.identity||x.name===c.name&&x.role===c.role).length===1);
    if(kind==='zoom')requireThat(['up','down'].includes(value)&&number(c.state));
    else requireThat(switches.includes(c.state)&&switches.includes(value)&&(note||value==='on'));
    // Reuse single-view policy for every change; never promote a frozen assertion.
    capabilityPlan(map,{task,ids:[ids[i]],goal:skip?'inspect':`view:${value}`});
    used.add(kind);
    const goal={on:'开启或选中',off:'关闭',up:'上调一个原生刻度',down:'下调一个原生刻度'}[value];
    return Object.freeze({op:skip?'inspect':'view',kind,value,skip,label:`#${ids[i]}「${c.name}」当前 ${c.state}：${skip?'仅核验，已满足':goal}`});
  });
  if(note)for(const k of ['bold','italic','strike'])requireThat(fields(map).filter(c=>key(c,true)===k&&switches.includes(c.state)).length===1);
  return Object.freeze({id:randomUUID(),app:'capability',semantic:true,composite:true,task,targetApp:map.item.app,targetTitle:map.item.title,
    steps:Object.freeze(steps),maxWrites:steps.filter(s=>!s.skip).length});
}

function zoomShape(list,count){
  const roles=['Pane','Window','ToolTip','Text','Group','Custom','Slider','ScrollBar','Button','Edit','Image','ListItem','StatusBar','ComboBox','Other'];
  if(!Array.isArray(list)||list.length!==Math.min(count,12))return;
  const out=[];
  for(const n of list){
    if(!roles.includes(n?.role)||!roles.includes(n.owner)||!Number.isInteger(n.parent)||n.parent< -1||n.parent>=out.length)return;
    const entry={role:n.role,parent:n.parent,owner:n.owner};
    for(const k of ['passive','tip','enabled','status','leaf','focusable','focused','partial','unavailable'])if(typeof n[k]==='boolean')entry[k]=n[k];
    if(Array.isArray(n.patterns)&&n.patterns.length<=12&&n.patterns.every(m=>Number.isInteger(m)&&(m===0||m>=10000&&m<=10034)))entry.patterns=n.patterns;
    out.push(entry);
  }
  return out;
}
function nodeCounts(value){
  if(!Number.isInteger(value?.count)||value.count<0||value.count>4096||!value.roles||typeof value.roles!=='object')return;
  const roles={};let sum=0;
  for(const [role,n] of Object.entries(value.roles)){
    if(!['Decoration','Text','Group','Custom','Pane','Button','Slider','ListItem','RadioButton','Other'].includes(role)||!Number.isInteger(n)||n<1)return;
    roles[role]=n;sum+=n;
  }
  if(sum===value.count)return {count:sum,roles};
}
// Fold only approved effects into the expected state. Never replace it with the latest observation.
export async function runTask({plan,map,item,image,initial,check,begin,progress,call}){
  const report=[],expected=new Map(),note=/^notepad$/i.test(item.app);
  const {inputEpoch}=initial;
  let taskStamp=initial.taskStamp;
  /** @type {{field:string,sample:number,ms:number,nodes?:{added:ReturnType<typeof nodeCounts>,removed:ReturnType<typeof nodeCounts>,zoom?:string,barChanges?:number,plus?:ReturnType<typeof zoomShape>,minus?:ReturnType<typeof zoomShape>,pencil?:string,shape?:Array<{role:string,parent:number,inert:boolean,gate?:string}>}} | undefined} */
  let readback;
  let view=initial,phase='before',writes=0,uncertain=false;
  function verify(next,stamp){
    requireThat(next.inputEpoch===inputEpoch,'TAKEOVER');
    requireThat(next.taskStamp===taskStamp&&next.stamp&&stamp&&next.stableStamp===stamp,'MAP_CHANGED');
    const actual=fields(next);
    requireThat(actual.length===expected.size,'TARGET_CHANGED');
    for(const [id,ref] of expected){
      const matches=actual.filter(c=>c.identity===id),c=matches[0];
      requireThat(matches.length===1&&c.role===ref.role&&c.name===ref.name&&c.enabled===ref.enabled,'TARGET_CHANGED');
      requireThat(c.state===ref.state,'STATE_MISMATCH');
    }
  }
  try{
    revalidateMap(map,initial);
    requireThat(typeof inputEpoch==='string'&&/^\d+$/.test(inputEpoch)&&taskStamp&&initial.stableStamp===map.stableStamp,'MAP_CHANGED');
    for(const c of fields(initial))expected.set(c.identity,{...c});
    verify(initial,map.stableStamp);
    for(const [i,s] of plan.steps.entries()){
      await check();begin(s.op);
      const ref=map.refs[i],c=fields(view).find(x=>x.identity===ref.identity);
      requireThat(c?.enabled&&c.name===ref.name&&c.role===ref.role&&c.state===ref.state,'TARGET_CHANGED');
      let stamp=view.stableStamp;
      if(!s.skip){
        requireThat(writes<plan.maxWrites&&c.capabilities.includes('view')&&c.options.includes(s.value));
        phase='dispatch';uncertain=true;writes++;
        const ack=await call('viewControl',{target:item,identity:c.identity,value:s.value,stamp:view.stamp,inputEpoch,taskStamp});
        if(ack.phase==='verify')phase='verify';
        if(note&&ack.ok===false&&ack.phase==='verify'&&ack.reason==='READ_CONTEXT'&&ack.readback){
          const {field,sample,ms}=ack.readback;
          if(['COUNT','TAB','DOCUMENT','CAPTION','EDITOR_PARENT','EDITOR_STATE','STATUS_PANE','PANE_STATE','UNRELATED','APP','ADDED','REMOVED','PARENT','STATUS_MATCH','ORDER','IDENTITY','ROLE','NAME','AID','ENABLED','HIDDEN','AREA','VISIBLE','BINDING','TOGGLE','SELECTION','EXPAND','RANGE','STAMP','STATUS_ID','STATUS_DIRECTION'].includes(field)&&Number.isInteger(sample)&&sample>=1&&sample<=8&&Number.isInteger(ms)&&ms>=0&&ms<=60000)readback={field,sample,ms};
        }
        const zoomStep=!note&&s.kind==='zoom'&&c.name==='缩放'&&c.state==='100'&&s.value==='up';
        if((zoomStep||(!note&&s.kind==='tool'&&c.name==='铅笔'))&&ack.ok===false&&ack.phase==='verify'&&ack.readback){
          const {field,sample,ms}=ack.readback;
          const added=nodeCounts(ack.readback.nodes?.added),removed=nodeCounts(ack.readback.nodes?.removed);
          if(typeof field==='string'&&/^(ADDED|COUNT|IDENTITY|BINDING|ACCESS|VISIBILITY|TOGGLE|SELECTION|TEXT|NAME|RANGE|DUPLICATE|UNRELATED|PENDING|READY|SAMPLE)$/.test(field)&&Number.isInteger(sample)&&sample>=1&&sample<=8&&Number.isInteger(ms)&&ms>=0&&ms<=60000)readback={field,sample,ms};
          if(readback&&added&&removed){
            const {pencil,shape}=ack.readback.nodes;
            /** @type {NonNullable<NonNullable<typeof readback>['nodes']>} */
            const nodes={added,removed};
            readback.nodes=nodes;
            if(zoomStep){
              const {zoom,barChanges,plus,minus}=ack.readback.nodes;
              if(['100','101','other','unknown'].includes(zoom))nodes.zoom=zoom;
              if(Number.isInteger(barChanges)&&barChanges>=0&&barChanges<=4096)nodes.barChanges=barChanges;
              const a=zoomShape(plus,added.count),b=zoomShape(minus,removed.count);
              if(a)nodes.plus=a;if(b)nodes.minus=b;
            }
            if(['on','off','unknown'].includes(pencil))nodes.pencil=pencil;
            if(Array.isArray(shape)&&shape.length===added.count&&shape.length<=8&&shape.every((n,i)=>
              ['Pane','Group','ToolTip','Text','Window','Image','Custom','Button','Edit','Menu','Other'].includes(n?.role)&&
              Number.isInteger(n.parent)&&n.parent>=-1&&n.parent<i&&typeof n.inert==='boolean'))
              nodes.shape=shape.map(({role,parent,inert,gate})=>({role,parent,inert,...(['WAIT','OWNER','FOCUS','MODAL','PATTERN'].includes(gate)?{gate}:{})}));
          }
        }
        requireThat(ack.ok===true&&ack.verified===true&&ack.stableStamp&&ack.stableStamp!==stamp,typeof ack.reason==='string'?ack.reason:'UNKNOWN_EFFECT');
        phase='verify';
        requireThat(s.kind==='zoom'?number(ack.state)&&(s.value==='up'?+ack.state>+c.state:+ack.state<+c.state):ack.state===s.value,'STATE_MISMATCH');
        stamp=ack.stableStamp;
        if(ack.noteStamp!==undefined){
          requireThat(note&&writes===1&&s.kind==='bold'&&c.state==='off'&&ack.state==='on'&&typeof ack.noteStamp==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(ack.noteStamp)&&ack.noteStamp!==taskStamp,'MAP_CHANGED');
          taskStamp=ack.noteStamp;
        }
        if(ack.zoomStamp!==undefined){
          requireThat(zoomStep&&ack.state==='101'&&typeof ack.zoomStamp==='string'&&/^[A-Za-z0-9+/]{43}=$/.test(ack.zoomStamp)&&[...expected.values()].some(x=>x.name==='铅笔'&&x.state==='on'),'MAP_CHANGED');
          taskStamp=ack.zoomStamp;
        }
        if(ack.pencilStamp!==undefined){
          requireThat(!note&&s.kind==='tool'&&c.name==='铅笔'&&c.state==='off'&&ack.state==='on'&&typeof ack.pencilStamp==='string'&&ack.pencilStamp.length===44,'MAP_CHANGED');
          taskStamp=ack.pencilStamp;
        }
        if(s.kind==='tool')for(const x of expected.values())if(key(x,note)==='tool'&&x.state==='on')x.state='off';
        expected.get(c.identity).state=ack.state;
      }
      phase='verify';
      view=await call('visualMap',{target:item,taskView:true,image:false});
      verify(view,stamp);uncertain=false;
      report.push({step:i+1,op:s.op,skipped:s.skip,before:c.state,after:expected.get(c.identity).state,verified:true});
      progress();phase='before';
    }
    phase='final';const last=await call('visualMap',{target:item,taskView:true,image});
    verify(last,view.stableStamp);await check();requireThat(!image||last.png,'FINAL_IMAGE_UNAVAILABLE');
    return {ok:true,outcome:writes?'verified':'already_satisfied',finalVerified:true,report,writes,...(image?{png:last.png,width:last.width,height:last.height}:{})};
  }catch(e){
    const reason=/^(READ_(CONTEXT|DOCUMENT|IDENTITY|FAILED|TIMEOUT|MISMATCH|UNSTABLE|NODE|STALE)|CONTROL_DENIED|VERIFY_FAILED|DISPATCH_UNCERTAIN|LABEL_CHANGED|UNSAFE_TREE|TAKEOVER|TARGET_CHANGED|MAP_CHANGED|STATE_MISMATCH|FINAL_IMAGE_UNAVAILABLE|CAPABILITY_DENIED|PLAN_TIMEOUT|NATIVE_TIMEOUT|VISUAL_MAP_TAKEOVER|VIEW_CONTROL_TAKEOVER)$/.test(e.message)?e.message:uncertain?'UNKNOWN_EFFECT':'OBSERVE_FAILED';
    const outcome=uncertain?'unknown':phase==='final'?'final_unverified':report.length?'partial':'rejected';
    return {ok:false,outcome,finalVerified:false,report,writes,reason,phase,failedStep:phase==='final'?undefined:report.length+1,mayHaveExecuted:writes>0,reobserve:true,retry:false,...(readback?{readback}:{})};
  }
}
