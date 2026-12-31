import {randomUUID} from 'node:crypto';
import {parseIntent,compileIntent} from './windows-intent.mjs';
import {runTask} from './windows-task.mjs';
import {executePlan} from './windows-plan.mjs';
import {revalidateMap} from './windows-capabilities.mjs';

const patterns={Notepad:/^notepad$/i,Paint:/^mspaint$/i,Calculator:/^calculator(app)?$/i};
const active=j=>j && ['pending','running','paused','finding'].includes(j.phase);
function ensure(condition){if(!condition)throw Error('CHAT_DENIED');}

// Private local renderer path. No MCP message can issue a chat approval.
export function createWindowsChat({native,workspace,context,bar,trust,arm,disarm,interrupt,busy,connection,paneActive=()=>true,now=Date.now}){
  let job,generation=0,policyView;
  const enabled=(ctx,intent)=>!ctx.disabled?.includes(intent.capability);
  async function verifyConnection(j){
    const key=await connection(j.workspaceId,j.sessionId);
    ensure(typeof key==='string'&&key&&(!j.connection||key===j.connection));
    j.connection=key;
  }
  function finish(j,phase,reason){
    if(j!==job||!active(j))return;
    j.phase=phase;j.reason=reason;j.version++;generation++;
    j.choice=undefined;j.connection=undefined;
    clearTimeout(j.timer);clearTimeout(j.heartbeat);
    j.bar?.close();disarm();interrupt();j.windows=[];
  }
  function incomplete(j,stopped=false){
    if(j.inFlight)return finish(j,'unknown',`第 ${j.verified+1} 步可能已生效，请核对目标窗口，不自动重试`);
    if(j.verified===j.intent.total)return finish(j,'unknown','各步已核验，但未能确认最终结果，请检查目标窗口');
    if(j.verified)return finish(j,'partial',`第 ${j.verified+1} 步起未执行，已完成的操作不会回滚`);
    finish(j,stopped?'stopped':'failed',stopped?'任务已停止':'未能确认窗口、前台、授权或控件状态，未写入');
  }
  function stop(j=job){if(j&&active(j))incomplete(j,true);}
  function pause(j){
    if(j!==job||j.phase!=='running')return;
    // Never resume after a possible dispatch. A new observation is not proof
    // that a lost write can safely be repeated.
    if(j.sent||j.activationStarted){stop(j);return;}
    j.phase='paused';j.version++;j.bar?.close();interrupt();
  }
  function snapshot(j){
    const {requestId,phase,verified,reason}=j;
    const {app,label,total}=j.intent;
    return {available:true,requestId,phase,verified,reason,app,label,total,steps:[...j.steps],
      outcome:phase==='verified'&&j.steps.every(s=>s==='skipped')?'already_satisfied':phase,
      windows:phase==='pending'?j.windows.map(w=>({id:w.id,title:w.item.title,canRemember:w.canRemember,trusted:true})):[]};
  }
  function live(j,v){ensure(j===job&&j.phase==='running'&&v===j.version&&j.expires>now()&&paneActive(j.pane));}
  function heartbeat(j){
    clearTimeout(j.heartbeat);
    if(active(j))j.heartbeat=setTimeout(()=>stop(j),6000).unref();
  }
  async function run(j,w,save){
    const version=++j.version;
    j.phase='running';heartbeat(j);
    const check=async()=>{
      live(j,version);
      ensure(j.workspaceId===await workspace(j));
      const ctx=context();
      ensure(ctx.available&&ctx.principal===j.principal&&enabled(ctx,j.intent));
      if(j.savedRun)ensure(ctx.persistence&&trust.allowed(j.scope,j.intent.app,w.identity,j.intent.capability));
      live(j,version);
    };
    let epoch;
    const call=async(cmd,input)=>{
      if(['desktopIdentity','desktopActivate','control','viewControl'].includes(cmd))await verifyConnection(j);
      await check();live(j,version);
      if(cmd==='control')input={...input,inputEpoch:epoch};
      if(cmd==='desktopActivate')j.activationStarted=true;
      if(cmd==='control'||cmd==='viewControl'){j.sent=true;j.inFlight=true;}
      const out=await native(cmd,input,Math.min(11000,j.expires-now()));
      await check();live(j,version);
      if(cmd==='snapshot')ensure(out.foreground===true&&out.inputEpoch===epoch);
      return out;
    };
    try{
      const {item,identity,documentKey}=w;
      const binding=documentKey?{documentKey}:{};
      const validate=r=>ensure(r.ok===true&&r.app===j.intent.app&&r.identity===identity&&
        (!documentKey||r.documentKey===documentKey)&&(!(save||j.savedRun)||r.persistent===true));
      const info=await call('desktopIdentity',{target:item});live(j,version);validate(info);
      epoch=info.inputEpoch;
      ensure(typeof epoch==='string'&&/^(0|[1-9]\d{0,9})$/.test(epoch)&&Number(epoch)<=4294967295);
      j.bar=bar({onStop:()=>{if(j.version===version)stop(j);},onPause:()=>{if(j.version===version)pause(j);}});
      await j.bar.show(j.intent.app,j.intent.total);live(j,version);
      const activated=await call('desktopActivate',{target:item,identity,inputEpoch:epoch,...binding});live(j,version);
      validate(activated);ensure(activated.inputEpoch===epoch);
      const calc=j.intent.app==='Calculator';
      const observe=()=>call('visualMap',{target:item,image:false,awaitView:true,taskView:true,...binding});
      const view=calc?undefined:await observe();live(j,version);
      const plan=compileIntent(j.intent,calc?undefined:{...view,item});
      ensure(plan.steps.length===j.intent.total);
      const initial=calc?undefined:await observe();live(j,version);
      if(!calc){
        ensure(view.inputEpoch===epoch&&epoch===initial.inputEpoch&&view.taskStamp===initial.taskStamp);
        revalidateMap(plan.map,initial);
      }
      const execute=calc?executePlan:runTask;
      const result=await execute({plan,item,map:plan.map,initial,check,call,image:false,begin:()=>live(j,version),
        progress:()=>{
          live(j,version);
          j.steps.push(j.inFlight?'verified':'skipped');j.inFlight=false;
          j.bar.progress(++j.verified);
        }});
      await verifyConnection(j);await check();live(j,version);
      if(result.ok && (calc||result.finalVerified) && j.verified===j.intent.total){
        let message=calc?`结果：${result.display}`:result.outcome==='already_satisfied'?'已满足，未执行写入':`写入 ${result.writes} 项，跳过 ${j.verified-result.writes} 项`;
        if(save){
          try{ensure(context().persistence);trust.remember(j.scope,j.intent.app,identity,j.intent.capability);}
          catch{message='本次操作完成，未能保存长期批准';}
        }
        finish(j,'verified',message);
      }else incomplete(j);
    }catch{
      if(j.version===version)incomplete(j);
    }
  }
  function start(j,w,save){
    ensure(w&&(!save||w.canRemember));
    if(j.phase==='pending'){
      ensure(arm(()=>stop(j)));j.choice=w;j.save=save;j.expires=now()+45000;
      clearTimeout(j.timer);j.timer=setTimeout(()=>stop(j),45000).unref();
    }
    void run(j,w,save);
    return snapshot(j);
  }
  async function handle(r){
    // Cancellation must not wait behind workspace I/O or a delayed native reply.
    if(job&&['chat-close','chat-stop','chat-pause'].includes(r.action)){
      ensure(job.requestId===r.requestId&&job.sessionId===r.sessionId&&job.workspaceId===r.workspaceId);
      if(r.action==='chat-pause')pause(job);else stop(job);
      return snapshot(job);
    }
    if(r.action==='chat-revoke'){generation++;stop();}
    const ticket=generation;
    const ctx=context();
    const managing=['chat-policy','chat-revoke'].includes(r.action);
    if(!ctx.available&&!(managing&&ctx.principal&&trust)){stop();return {available:false};}
    const id=await workspace(r);
    if(!id&&r.action==='chat-available')return {available:false};
    ensure(id);
    const fresh=context();
    ensure(fresh.available===ctx.available&&fresh.principal===ctx.principal&&fresh.persistence===ctx.persistence);
    const scope=JSON.stringify([ctx.principal,id]);
    const persistence=!!(ctx.available&&ctx.principal&&ctx.persistence&&trust);
    if(managing){
      if(r.action==='chat-revoke'){
        stop();ensure(ctx.principal&&policyView?.scope===scope&&policyView.id===r.policyId);
        policyView=undefined;trust.revoke(scope,r.app);
      }
      const grants=ctx.principal&&trust?(trust.listStrict??trust.list)(scope):[];
      policyView={scope,id:randomUUID()};
      return {available:true,persistence,grants,policyId:policyView.id};
    }
    ensure(id===r.workspaceId&&typeof r.sessionId==='string'&&r.sessionId.trim()&&r.sessionId.length<=256);
    if(r.action==='chat-available')return {available:true};
    if(r.action==='chat-open'){
      ensure(ticket===generation&&paneActive(r.pane));
      const intent=parseIntent(r.text);
      if(intent&&!enabled(fresh,intent))return {available:true,phase:'failed',reason:'此操作已停用'};
      if(!intent||busy()||active(job))return {available:true,phase:'failed',reason:intent?'已有任务，请先停止':'不支持该指令，请使用列出的任务格式'};
      const j=job={pane:r.pane,workspaceId:id,sessionId:r.sessionId,principal:ctx.principal,scope,intent,requestId:randomUUID(),phase:'finding',windows:[],steps:[],version:0,verified:0,expires:now()+120000};
      j.timer=setTimeout(()=>stop(j),120000).unref();
      try{
        await verifyConnection(j);ensure(j===job&&j.phase==='finding'&&ticket===generation);
        const items=(await native('windows')).filter(x=>patterns[intent.app].test(x.app));
        ensure(items.length>0&&items.length<=16);
        for(const item of items){
          ensure(j===job&&j.phase==='finding');
          const info=await native('desktopIdentity',{target:item});
          ensure(j===job&&j.phase==='finding'&&info.ok===true&&info.app===intent.app&&/^[a-f0-9]{64}$/i.test(info.identity));
          const documentKey=intent.app==='Notepad'?info.documentKey:undefined;
          if(intent.app==='Notepad')ensure(typeof documentKey==='string'&&/^[a-f0-9]{64}$/.test(documentKey));
          j.windows.push({item,id:randomUUID(),identity:info.identity,documentKey,canRemember:persistence&&info.persistent===true&&intent.app!=='Calculator'});
        }
        await verifyConnection(j);
        ensure(id===await workspace(j)&&j===job&&j.phase==='finding'&&j.expires>now()&&!busy()&&context().available&&context().principal===ctx.principal);
        ensure(paneActive(j.pane));j.phase='pending';heartbeat(j);
        const w=j.windows[0];
        // A second trusted-UI round trip confirms the card is still mounted
        // before any remembered request may act.
        j.saved=j.windows.length===1&&w.canRemember&&trust.allowed(scope,intent.app,w.identity,intent.capability);
        return {...snapshot(j),saved:j.saved};
      }catch{finish(j,'failed','未找到唯一可信的受支持应用，请检查窗口');return snapshot(j);}
    }
    const j=job;
    ensure(j&&j.requestId===r.requestId&&j.scope===scope&&j.sessionId===r.sessionId&&j.workspaceId===r.workspaceId);
    if(j.pane!==r.pane||!paneActive(j.pane)){stop(j);throw Error('CHAT_PANE_CHANGED');}
    if(j.expires<=now()||!enabled(fresh,j.intent))stop(j);
    switch(r.action){
      case 'chat-resume':{
        ensure(j.phase==='paused'&&!j.sent&&!j.activationStarted);
        if((j.save||j.savedRun)&&!persistence){stop(j);return snapshot(j);}
        return start(j,j.choice,j.save);
      }
      case 'chat-approve':{
        ensure(j.phase==='pending'&&!busy()&&context().principal===ctx.principal);
        const w=j.windows.find(x=>x.id===r.windowId);
        if(r.saved)ensure(j.saved&&persistence&&w&&trust.allowed(scope,j.intent.app,w.identity,j.intent.capability));
        j.savedRun=!!r.saved;
        return start(j,w,r.remember===true&&persistence&&!r.saved);
      }
      case 'chat-status':heartbeat(j);break;
      default:throw Error('CHAT_DENIED');
    }
    return snapshot(j);
  }
  return {handle,stop:()=>{generation++;policyView=undefined;stop();},active:()=>!!active(job)};
}
