import { execFile, spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { existsSync } from 'node:fs';
import {compilePlan,executePlan,checked,resumePlan} from './windows-plan.mjs';
import {semanticPlan,visualFailure} from './windows-semantic.mjs';
import {compileTask,runTask} from './windows-task.mjs';
import {createWindowsChat} from './windows-chat.mjs';
import {targetAllowed} from './windows-use-policy.mjs';
import {bindControls,capabilityPlan,revalidateMap,runCapability} from './windows-capabilities.mjs';

class Failure extends Error {}
export function createWindowsBroker(root, localWorkspace, runtime='node', now=Date.now, shortcuts, execute=undefined,chatOptions) {
  const stopKey='Ctrl+Alt+F12';
  let expiry,armed=false;
  const host = path.join(root, 'native/Windows/JuggleWork.ComputerUse.Windows.exe');
  const entry = path.join(root, 'bin/jugglework-handsfree-computer-use.mjs');
  const windows = new Map();
  let listVersion=0;
  let lease, generation = 0, running;
  let lastPlan,paused,pauseTimer;
  let visual,visualTimer;
  function clearVisual(){clearTimeout(visualTimer);visual=undefined;}
  function forgetPause(){
    clearTimeout(pauseTimer);paused=undefined;
    if(lastPlan?.result.paused)lastPlan.result.paused=false;
  }
  // The native server accepts one client at a time. Only its disconnect
  // boundary defines an instance; neither a PID nor /mcp status is unique.
  let instance, listening=false;
  async function chatConnection(...args){
    const owner=instance;
    // In-memory native fixtures have no relay. A listening broker always requires one.
    if(!owner && (listening || !execute)&&!chatOptions.desktopScope)throw new Failure('MCP_DISCONNECTED');
    const key=await chatOptions.connection(...args);
    if(owner!==instance || !key || typeof key!=='string')throw new Failure('SESSION_CHANGED');
    return JSON.stringify([key,owner?.id]);
  }
  function guardLegacy(item,image){
    if(!chatOptions?.access)return;
    const policy=chatOptions.access();
    if(!policy.legacy||!policy.enabled||(item&&!targetAllowed(policy,item,image))){
      if(lease||visual||paused||!policy.enabled)revoke('POLICY_DISABLED');
      throw new Failure('POLICY_DISABLED');
    }
  }
  const chat=chatOptions&&createWindowsChat({...chatOptions,native:dispatch,workspace:chatOptions.desktopScope??current,now,connection:chatConnection,
    busy:()=>!!(lease||running||paused||visual),interrupt:()=>running?.kill(),
    arm:stop=>{armed=shortcuts?.register(stopKey,stop)===true;return armed;},
    disarm:()=>{if(armed)shortcuts.unregister(stopKey);armed=false;}});
  const audit=[];
  function record(code){
    audit.push({at:now(),code});
    if(audit.length>20)audit.shift();
  }
  async function native(command,input,budget){
    const target=command.startsWith('notepad-')?{app:'Notepad'}:input?.target??input;
    const image=command==='notepad-roundtrip'||input?.image===true;
    guardLegacy(target,image);
    const result=await dispatch(command,input,budget);
    guardLegacy(target,image);
    return result;
  }
  function dispatch(command, input, budget=26000) {
    if(execute)return execute(command,input);
    return new Promise((resolve, reject) => {
      const test=input?.awaitView===true||command==='viewControl'||command==='actControl'||command==='selectTab'||command==='requestForm'||command==='checklist'||command==='notepad-roundtrip'||command==='notepad-text'||command==='control'||input?.control===true;
      const fail = () => reject(new Failure('HOST_IO_FAILED'));
      const child = execFile(host, [command], {windowsHide:true, timeout:test?Math.min(26000,budget):12000, maxBuffer:8*1024*1024}, (error, stdout, stderr) => {
        if(running===child)running=undefined;
        if (error) {
          const stage=/^P2:([A-Z0-9_]{1,48})$/.exec(stderr?.trim());
          return reject(new Failure(stage?.[1] ?? (error.killed?'NATIVE_TIMEOUT':typeof error.code==='string'?'HOST_START_FAILED':'HOST_FAILED')));
        }
        try { resolve(JSON.parse(stdout)); } catch { fail(); }
      });
      if(test||command==='desktopActivate')running=child;
      child.stdin.on('error', fail);
      child.stdin.end(input ? JSON.stringify(input)+'\n' : undefined);
    });
  }
  function revoke(reason='REVOKED') {
    if(typeof reason!=='string'||reason.startsWith('POLICY_')||['WORKSPACE_CHANGED','REVOKED'].includes(reason)){
      windows.clear();listVersion++;lastPlan=undefined;
    }
    chat?.stop();
    clearVisual();
    if(reason!=='PLAN_STOPPED')forgetPause();
    clearTimeout(expiry);
    if(armed){shortcuts.unregister(stopKey);armed=false;}
    if(typeof reason!=='string')reason='REVOKED';
    if(lease){lease.socket.reason=reason;record(reason);}
    running?.kill();generation++; lease = undefined;
  }
  async function current() {
    const workspace = await localWorkspace();
    if(visual && (visual.workspace!==workspace || visual.expires<=now()))clearVisual();
    if(paused && (paused.workspace!==workspace || paused.until<=now()))forgetPause();
    if(lastPlan?.workspace!==workspace)lastPlan=undefined;
    if (lease && lease.workspace !== workspace) revoke('WORKSPACE_CHANGED');
    if (lease && lease.expires <= now()) revoke(lease.item?'APPROVAL_EXPIRED':'PAIR_EXPIRED');
    if (!workspace) throw new Failure('LOCAL_WORKSPACE_REQUIRED');
    return workspace;
  }
  async function settings(request) {
    if(request.action?.startsWith('chat-'))return chat?chat.handle(request):{available:false};
    if (request.action === 'revoke') { revoke(); return {paired:false}; }
    // Only standalone, isolated fixture brokers exercise the diagnostic host.
    if(request.action==='notepad-test'&&chatOptions?.access)throw new Failure('DIAGNOSTIC_DISABLED');
    if(chatOptions?.access&&!chatOptions.access().legacy&&request.action==='status')return {paired:false,disabled:true};
    guardLegacy();
    const workspace = await current();
    guardLegacy();
    if(['approve-plan','approve-control','grant','approve-text','notepad-test'].includes(request.action)){
      const note=['approve-text','notepad-test'].includes(request.action);
      guardLegacy(note?{app:'Notepad'}:windows.get(request.id)?.item,request.image===true||request.action==='notepad-test');
    }
    if(chat?.active())return {paired:false,audit:[...audit]};
    if(lease?.plan && !['status','list','approve-plan'].includes(request.action))throw Error('需要独立计划授权');
    if(request.action==='approve-plan'){
      const choice=windows.get(request.id);
      const plan=lease?.plan;
      if(!plan || lease.item || lease.code!==request.code || request.planId!==plan.id || choice?.workspace!==workspace)throw Error('计划或窗口已变化');
      if(lease.checkpoint && JSON.stringify(lease.checkpoint.item)!==JSON.stringify(choice.item))throw Error('必须选择原窗口');
      if(lease.map && JSON.stringify(lease.map.item)!==JSON.stringify(choice.item))throw Error('必须选择观察时的原窗口');
      const allowed=plan.app==='request'?/^JWRequest$/i:plan.app==='checklist'?/^JWChecklist$/i:plan.app==='calculator'?/^(CalculatorApp|Calculator)$/i:/^Notepad$/i;
      const fixture=process.env.JW_CUA_FIXTURE_PATH && choice.item.app==='JWControlFixture' && plan.app==='notepad';
      if(plan.app==='capability' ? !lease.map||choice.item.app!==plan.targetApp||choice.item.title!==plan.targetTitle : !allowed.test(choice.item.app)&&!fixture)throw Error('计划与应用不匹配');
      armed=shortcuts?.register(stopKey,()=>revoke('EMERGENCY_STOP'))===true;
      if(!armed)throw Error('无法注册紧急停止键，计划未获授权');
      Object.assign(lease,{item:choice.item,windowId:request.id,image:request.image===true,remaining:plan.steps.length,expires:now()+180000});
      expiry=setTimeout(()=>revoke('APPROVAL_EXPIRED'),180000);
      record('PLAN_APPROVED');
    }
    if(lease?.control && ['grant','notepad-test','approve-text'].includes(request.action))throw Error('需要单独批准限时控制');
    if(request.action==='approve-control'){
      const choice=windows.get(request.id);
      if(!lease?.control || lease.item || lease.code!==request.code || choice?.workspace!==workspace ||
        !/^(Notepad|CalculatorApp|Calculator|JWControlFixture)$/i.test(choice.item.app) ||
        request.task!==lease.control.task || request.text!==lease.control.text || ![60,120,180].includes(request.seconds))throw Error('控制申请或目标已变化');
      armed=shortcuts?.register(stopKey,()=>revoke('EMERGENCY_STOP'))===true;
      if(!armed)throw Error('无法注册 Ctrl+Alt+F12，控制未开启');
      Object.assign(lease,{item:choice.item,windowId:request.id,image:request.image===true,remaining:12,expires:now()+request.seconds*1000});
      expiry=setTimeout(()=>revoke('APPROVAL_EXPIRED'),request.seconds*1000);
      record('CONTROL_GRANTED');
    }
    if (request.action === 'list') {
      const version=++listVersion;
      const list = await native('windows');
      guardLegacy();
      if(workspace!==await current() || version!==listVersion)throw Error('窗口列表已变化');
      // Reuse opaque IDs only across consecutive identical observations in this workspace.
      const previous=new Map();
      for(const [id,entry] of windows)if(entry.workspace===workspace)previous.set(JSON.stringify(entry.item),id);
      windows.clear();
      for (const item of list) {
        if (item.pid === process.pid || /^(?:jugglework|electron|lockapp|credentialuibroker|consent)$/i.test(item.app)) continue;
        windows.set(previous.get(JSON.stringify(item))??randomUUID(), {item,workspace});
      }
      return {paired:!!lease, windows:Array.from(windows, ([id,{item}]) => ({id,title:item.title,app:item.app}))};
    }
    if(lease?.preview && ['grant','notepad-test'].includes(request.action))throw Error('请核对输入预览');
    if(request.action==='approve-text'){
      if(!lease?.preview || lease.item || request.code!==lease.code || request.preview!==lease.preview)throw Error('预览已失效');
      const choice=windows.get(request.id);
      if(request.id!=='new' && (choice?.workspace!==workspace || !/^notepad$/i.test(choice.item.app)))throw Error('仅允许空白记事本');
      Object.assign(lease,{item:request.id==='new'?{title:'新建记事本文档'}:choice.item,image:request.image===true,expires:now()+180000});
      record('TEXT_GRANTED');
    }
    if(request.action==='notepad-test') {
      if(!lease || lease.item || lease.code!==request.code) throw Error('配对失效');
      Object.assign(lease,{test:true,item:{title:'记事本 · 新建临时测试文档'},image:true,expires:now()+180000});
      record('TEST_GRANTED');
    }
    if (request.action === 'grant') {
      const choice = windows.get(request.id);
      if (!lease || lease.item || lease.code !== request.code || choice?.workspace !== workspace) throw Error('配对或窗口选择失效');
      Object.assign(lease,{item:choice.item,windowId:request.id,image:request.image===true,expires:now()+60000});
    }
    const totalSteps=lease?.plan?.steps.length;
    return lease?.item ? {paired:true,active:{title:lease.item.title,image:lease.image,expires:lease.expires,task:lease.plan?.task??lease.control?.task,planId:lease.plan?.id,running:lease.running,remainingActions:lease.remaining,totalSteps,verifiedSteps:totalSteps?totalSteps-lease.remaining:undefined,currentOp:lease.currentOp},audit:[...audit]}
      : {paired:false,code:lease?.code,plan:lease?.plan,control:lease?.control,preview:lease?.preview,expires:lease?.expires,lastPlan:lease?undefined:lastPlan?.result,audit:[...audit]};
  }
  async function runPlan(grant){
    grant.running=true;
    const deadline=Math.min(grant.expires,now()+45000);
    const check=async()=>{
      const workspace=await current();
      checked(lease===grant && !grant.socket.destroyed && workspace===grant.workspace,'SESSION_CHANGED');
      checked(now()<deadline,'PLAN_TIMEOUT');
    };
    const call=async(command,input)=>{
      await check();
      checked(lease===grant && deadline-now()>500,'PLAN_TIMEOUT');
      let response;
      const limit=command==='visualMap'&&input.awaitView?20000:command==='control' && input.op==='focus' && input.awaitForeground?16000:11000;
      try{response=await native(command,input,Math.min(limit,deadline-now()));}
      catch(error){checked(false,error instanceof Failure?error.message:'NATIVE_FAILED');}
      await check();return response;
    };
    try{
      /** @type {{point?: import('./windows-plan.mjs').NavigationCheckpoint}} */
      const checkpoint = {};
      let initial,relocated=false;
      if(grant.map){
        try{
          initial=await call('visualMap',{target:grant.item,image:false,...(grant.plan.composite?{awaitView:true,taskView:true}:grant.plan.segment?{awaitView:true}:{})});
          relocated=revalidateMap(grant.map,initial);
        }catch(e){
          if(lease!==grant)throw new Failure('SESSION_CHANGED');
          const reason=e.message==='VISUAL_MAP_FOCUS_TIMEOUT'?'FOCUS_TIMEOUT':['TARGET_CHANGED','CAPABILITY_DENIED'].includes(e.message)?e.message:visualFailure(e.message);
          lastPlan={workspace:grant.workspace,result:{ok:false,verified:0,total:grant.plan.steps.length,reason,phase:'before'}};
          return {ok:false,planId:grant.plan.id,report:[],reason,phase:'before',mayHaveExecuted:false,stopped:true,reobserve:true,retry:false};
        }
      }
      const execute=grant.plan.composite?runTask:grant.plan.app==='capability'?runCapability:executePlan;
      /** @type {{ok:boolean,report:unknown[],reason?:string,failedStep?:number,phase?:string,mayHaveExecuted?:boolean,dispatch?:string,relocated?:boolean,paused?:boolean,resumeWithinSeconds?:number}} */
      const result=await execute({...grant,initial,check,call,pause:p=>{checkpoint.point=p;},begin:op=>{grant.currentOp=op;},progress:()=>{grant.remaining--;record('STEP_VERIFIED');}});
      const {point}=checkpoint;
      if(grant.map)result.relocated=relocated;
      if(lease!==grant)throw new Failure('SESSION_CHANGED');
      const {ok,reason,failedStep,phase,mayHaveExecuted}=result;
      // Only a counter, never a grant or a reusable control reference.
      if(grant.plan.segment && ok){
        grant.socket.series={workspace:grant.workspace,window:JSON.stringify(grant.item),until:now()+180000,count:grant.plan.segment};
      }
      if(point && !grant.plan.resume && grant.plan.app==='notepad' &&
        (point.sent ? reason==='FOCUS_LOST' && result.dispatch==='sent' : result.dispatch==='not_sent')){
        paused={point,socket:grant.socket,workspace:grant.workspace,id:grant.plan.id,until:now()+180000};
        pauseTimer=setTimeout(forgetPause,180000);pauseTimer.unref();
        result.paused=true;result.resumeWithinSeconds=180;
      }
      lastPlan={workspace:grant.workspace,result:{ok,verified:result.report.length,total:grant.plan.steps.length,reason,failedStep,phase,mayHaveExecuted,paused:!!result.paused}};
      return {...result,stopped:true,planId:grant.plan.id};
    }finally{if(lease===grant)revoke('PLAN_STOPPED');}
  }
  async function controlStep(socket, grant, packet){
    const {op,...args}=packet;
    const {item,image,windowId}=grant;
    const previous=grant.state;
    grant.state=undefined;
    if(grant.expires-now()<5000)throw new Failure('APPROVAL_TOO_SHORT');
    const check=async()=>{
      if(await current()!==grant.workspace || lease!==grant || socket.destroyed)throw new Failure('SESSION_CHANGED');
    };
    const budget=Math.min(11000,grant.expires-now());
    if(op==='calculate'){
      if(!/^(CalculatorApp|Calculator)$/i.test(item.app)||args.windowId!==windowId||grant.control.text||
        typeof args.expression!=='string'||!/^[1-9]\d{0,4}\+[1-9]\d{0,4}=$/.test(args.expression)||
        args.expression.length>grant.remaining||Object.keys(args).length!==2)throw new Failure('BATCH_DENIED');
      if(grant.expires-now()<25000)throw new Failure('APPROVAL_TOO_SHORT');
      grant.remaining-=args.expression.length;
      try{
        await check();
        const result=await native('control',{target:item,image,op,expression:args.expression},22000);
        await check();
        if(!image)delete result.png;
        if(!result.display||result.steps?.length!==args.expression.length)throw new Failure('UNVERIFIED');
        return {...result,stopped:true};
      }finally{if(lease===grant)revoke('BATCH_STOPPED');}
    }
    if(op==='observe'){
      const {stamp,...snapshot}=await native('snapshot',{...item,image,control:true},budget);
      await check();
      if(!stamp)throw new Failure('CONTROL_UNAVAILABLE');
      if(!image)delete snapshot.png;
      const stateId=randomUUID();
      const allowed=new Map();
      for(const e of snapshot.elements){
        e.actions=(e.actions??[]).filter(a=>a!=='type'||(grant.control.text&&!grant.typed));
        allowed.set(e.id,e.actions);
      }
      grant.state={stamp,stateId,allowed,until:now()+15000};
      return {...snapshot,stateId,windowId,remainingActions:grant.remaining,frameId:snapshot.png?randomUUID():undefined};
    }
    if(!previous || previous.until<=now() || args.stateId!==previous.stateId || args.windowId!==windowId)throw new Failure('STALE_STATE');
    const fields=['windowId','stateId'];
    const input={target:item,stamp:previous.stamp,op};
    if(op!=='focus'){
      if(!previous.allowed.get(args.elementId)?.includes(op))throw new Failure('ACTION_DENIED');
      fields.push('elementId'); input.elementId=args.elementId;
    }
    if(op==='scroll'){fields.push('amount'); input.amount=args.amount;}
    if(op==='keypress'){fields.push('key'); input.key=args.key;}
    if(Object.keys(args).some(k=>!fields.includes(k)))throw new Failure('INVALID_REQUEST');
    if(op==='type'){input.text=grant.control.text;grant.typed=true;}
    grant.remaining--;
    try {
      const result=await native('control',input,budget);
      await check();
      if(!result.ok)throw new Failure('UNKNOWN_EFFECT');
      record('CONTROL_'+op.toUpperCase());
      if(!grant.remaining)revoke('LIMIT_REACHED');
      return {effect:op==='type'?'readback_verified':'dispatched',remainingActions:grant.remaining,requiresObservation:true};
    }catch(error){if(lease===grant)revoke('CONTROL_STOPPED');throw error;}
  }
  async function handle(socket, action) {
    guardLegacy();
    const workspace = await current();
    guardLegacy(lease?.item,lease?.image);
    if(chat?.active())throw new Failure('CHAT_BUSY');
    if(action==='diagnostic_allowed')return {allowed:true};
    if (socket.destroyed || (lease && lease.socket !== socket)) throw new Failure('SESSION_CHANGED');
    if(action.startsWith('control:')){
      const packet=JSON.parse(Buffer.from(action.slice(8),'base64').toString('utf8'));
      if(packet.op==='semantic'||packet.op==='prepare_task'){
        if(lease)throw new Failure('REVOKE_FIRST');
        if(!visual || visual.socket!==socket || packet.mapId!==visual.id)throw new Failure('MAP_EXPIRED');
        const map=visual;clearVisual();
        let plan,refs;
        try{
          refs=bindControls(map,packet.ids);
          if(packet.op==='prepare_task')plan=compileTask(map,packet);
          else if(packet.goal?.startsWith('view:')){
            const last=socket.series;
            const same=last&&last.workspace===workspace&&last.window===JSON.stringify(map.item)&&last.until>now();
            plan=capabilityPlan(map,packet,same?last.count+1:1);
          }else plan=['inspect','selectTab'].includes(packet.goal)||packet.goal?.startsWith('act:')?capabilityPlan(map,packet):semanticPlan(map,packet);
        }catch(e){throw new Failure(['CAPABILITY_DENIED','AMBIGUOUS_TARGET','CONTROL_CHANGED','UNSUPPORTED_GOAL','INVALID_REFERENCES'].includes(e.message)?e.message:'INVALID_PLAN');}
        lease={socket,workspace,plan,map:{stamp:map.stamp,stableStamp:map.stableStamp,item:map.item,refs},code:randomBytes(5).toString('hex'),expires:now()+120000};
        return {planId:plan.id,code:lease.code,expires:lease.expires,segment:'segment' in plan ? plan.segment : undefined,maxWrites:'maxWrites' in plan ? plan.maxWrites : undefined,steps:plan.steps.map(s=>s.label)};
      }
      if(packet.op==='resume'){
        if(lease || !paused || paused.socket!==socket || paused.id!==packet.planId || Object.keys(packet).length!==2)throw new Failure('RESUME_UNAVAILABLE');
        const checkpoint=paused.point,plan=resumePlan(checkpoint);
        forgetPause();
        lease={socket,workspace,plan,checkpoint,code:randomBytes(5).toString('hex'),expires:now()+120000};
        return {planId:plan.id,code:lease.code,expires:lease.expires,steps:plan.steps.map(s=>s.label)};
      }
      if(!lease && paused && packet.op!=='stop')forgetPause();
      if(packet.op==='plan'){
        if(lease)throw new Failure('REVOKE_FIRST');
        let plan;
        try{plan=compilePlan(packet);}catch{throw new Failure('INVALID_PLAN');}
        lease={socket,workspace,plan,code:randomBytes(5).toString('hex'),expires:now()+120000};
        return {planId:plan.id,code:lease.code,expires:lease.expires,steps:plan.steps.map(s=>s.label)};
      }
      if(lease?.plan){
        if(packet.op==='stop'){revoke();return {stopped:true};}
        if(!lease.item || lease.running || packet.op!=='run_plan'||packet.planId!==lease.plan.id||Object.keys(packet).length!==2)throw new Failure('PLAN_DENIED');
        return runPlan(lease);
      }
      if(packet.op==='prepare'){
        if(lease)throw new Failure('REVOKE_FIRST');
        const {task,text}=packet;
        if(typeof task!=='string'||!task.trim()||task.length>160||/[\p{C}\u2028\u2029]/u.test(task)||
          (text!==undefined && (typeof text!=='string'||!/^([\u3400-\u4dbf\u4e00-\u9fff、。，！？：； ]){1,1024}$/u.test(text)||!/[\u3400-\u4dbf\u4e00-\u9fff]/u.test(text))))throw new Failure('INVALID_PREVIEW');
        lease={socket,workspace,control:{task,text},code:randomBytes(5).toString('hex'),expires:now()+120000};
        return {code:lease.code,expires:lease.expires};
      }
      if(!lease?.control || !lease.item)throw new Failure('CONTROL_APPROVAL_REQUIRED');
      if(packet.op==='stop'){revoke();return {stopped:true};}
      return controlStep(socket,lease,packet);
    }
    if(action.startsWith('preview:')){
      if(lease)throw new Failure('REVOKE_FIRST');
      const preview=Buffer.from(action.slice(8),'base64').toString('utf8').replace(/\r\n?/g,'\n');
      if(!preview.trim()||preview.length>1024||preview.endsWith('\n')||/[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069\ufffd]/u.test(preview))throw new Failure('INVALID_TEXT');
      lease={socket,workspace,preview,code:randomBytes(5).toString('hex'),expires:now()+120000};
      return {code:lease.code,expires:lease.expires};
    }
    if(action==='cua_status')return {planId:lease?.plan?.id,remainingActions:lease?.remaining,mode:lease?.item&&lease.plan?'plan':lease?.item&&lease.control?'control':lease?.item&&lease.preview?'notepad-text':lease?.test?'notepad-test':lease?.item?'read-only':lease?'pending':'none',
      remainingSeconds:lease?Math.ceil((lease.expires-now())/1000):0,reason:lease?undefined:socket.reason??'NOT_PAIRED'};
    if(lease?.plan)throw new Failure('PLAN_ONLY');
    if (action === 'cua_pair') {
      if (!lease) lease={socket,workspace,code:randomBytes(5).toString('hex'),expires:now()+120000};
      return {code:lease.code,expires:lease.expires};
    }
    if (!lease?.item) throw new Failure(lease?'APPROVAL_REQUIRED':socket.reason??'NOT_PAIRED');
    if(lease.control && action!=='cua_list_windows')throw new Failure('USE_CUA_OBSERVE');
    if(!lease.test && !lease.preview && ['cua_apply_text','cua_notepad_roundtrip'].includes(action))throw new Failure('READ_ONLY_GRANT');
    if(lease.test || lease.preview){
      const {preview,item,image}=lease;
      if(action!==(preview?'cua_apply_text':'cua_notepad_roundtrip'))throw new Failure('TEST_ONLY_GRANT');
      const expires=lease.expires;
      if(expires-now()<27000)throw new Failure('APPROVAL_TOO_SHORT');
      revoke('CONSUMED');
      const epoch=generation;
      const result=await native(preview?'notepad-text':'notepad-roundtrip',preview?{text:preview,image,target:item.hwnd?item:null}:undefined,expires-now());
      if(workspace!==await current() || epoch!==generation || socket.destroyed)throw new Failure('SESSION_CHANGED');
      if(image && !result.png)throw new Failure('PNG_MISSING');
      if(!image)delete result.png;
      if(preview && result.verifiedText!==preview)throw new Failure('READBACK_FAILED');
      record('TEST_VERIFIED');
      return {...result,stateId:randomUUID(),frameId:image?randomUUID():undefined};
    }
    if (action === 'cua_list_windows') return {windows:[{windowId:lease.windowId,app:lease.item.app,title:lease.item.title}]};
    if(action==='cua_choice_state'){
      const {item,expires}=lease;
      revoke('CONSUMED');
      const epoch=generation;
      if(!/^(notepad|mspaint)$/i.test(item.app))throw new Failure('APP_DENIED');
      const view=await native('visualMap',{target:item,image:false,choiceEvidence:true});
      if(workspace!==await current()||generation!==epoch||lease||now()>=expires||socket.destroyed)throw new Failure('SESSION_CHANGED');
      if(!view.choiceStamp||!Array.isArray(view.groups)||view.groups.length>16)throw new Failure('MAP_INCOMPLETE');
      const groups=view.groups.map(({role,selected})=>{
        if(!['List','ComboBox'].includes(role)||!Array.isArray(selected)||!selected.length||selected.length>64||
           selected.some(v=>typeof v!=='boolean')||selected.filter(Boolean).length!==1)throw new Failure('MAP_INCOMPLETE');
        return {role,selected};
      });
      return {groups};
    }
    if(action==='cua_visual_map'){
      const {item,image,expires}=lease;
      revoke('CONSUMED');
      const epoch=generation;
      let view;
      try{view=await native('visualMap',{target:item,image});}catch(e){throw new Failure(visualFailure(e.message));}
      if(workspace!==await current()||generation!==epoch||lease||now()>=expires||socket.destroyed)throw new Failure('SESSION_CHANGED');
      const {controls,stamp,width,height,dpi,png}=view;
      if(!stamp||!Array.isArray(controls)||controls.length>80||(image&&!png))throw new Failure('MAP_INCOMPLETE');
      visual={item,controls,stamp,stableStamp:view.stableStamp,socket,workspace,id:randomUUID(),expires:now()+120000};
      visualTimer=setTimeout(clearVisual,120000);visualTimer.unref();
      record('VISUAL_MAP');
      return {mapId:visual.id,expires:visual.expires,app:item.app,width,height,dpi,awareness:view.awareness,coordinateSpace:'window-image-pixels',
        controls:controls.map(({id,role,name,enabled,rect,center,confidence,badge,capabilities,selected,state,options,viewReason})=>({id,role,name,enabled,confidence,capabilities,selected,state,options,viewReason,
          ...(confidence==='uncertain'?{}:{rect,center,...(image?{badge}:{})})})),...(image?{png}:{})};
    }
    if (action !== 'cua_get_window_state') throw Error();
    const {item,windowId,image,expires}=lease;
    revoke('CONSUMED'); // Consume before IO, including failed reads.
    const epoch=generation;
    const snapshot=await native('snapshot',{...item,image});
    if (workspace!==await current() || generation!==epoch || now()>=expires || socket.destroyed) throw Error();
    if (!image) delete snapshot.png;
    return {...snapshot,windowId,stateId:randomUUID(),frameId:snapshot.png?randomUUID():undefined};
  }
  let relay,closed=false,restarts=0;
  function close(){closed=true;instance=undefined;revoke();relay?.kill();}
  function listen(pipe,ready){
    listening=true;
    const suffix=pipe.split('-').at(-1);
    const launch=()=>{
      if(closed)return;
      const child=relay=spawn(host,['serve',suffix],{windowsHide:true,stdio:['pipe','pipe','ignore']});
      let socket={},started=false;
      child.stdin.on('error',()=>child.kill());
      child.stdin.write(process.pid+'\n');
      child.once('error',()=>child.kill());
      function disconnect(){
        socket.destroyed=true;instance=undefined;revoke();
      }
      child.once('close',()=>{
        disconnect();
        if(closed)return;
        if(started && ++restarts<=3)setTimeout(launch,250);
        else server.emit('error',Error('Windows 授权代理启动失败'));
      });
      createInterface({input:child.stdout}).on('line',async action=>{
        if(closed || child!==relay)return;
        if(action==='ready'){started=true;ready();return;}
        if(action==='disconnected'){disconnect();socket={};return;}
        // Transport only: no workspace lookup, pairing, approval or lease renewal.
        // Legacy clients may still use the ordinary pairing path without this frame.
        if(action==='mcp_alive'){
          instance??={id:randomUUID()};
          child.stdin.write('{"alive":true}\n');return;
        }
        try {child.stdin.write(JSON.stringify(await handle(socket,action))+'\n');}
        catch(error){
          const code=error instanceof Failure?error.message:'BROKER_FAILED';
          record(code);child.stdin.write(JSON.stringify({denied:true,code})+'\n');
        }
      });
    };
    launch();
  }
  const server=Object.assign(new EventEmitter(),{close,listen});
  return {settings,revoke,cancelChat:()=>chat?.stop(),server,start(pipe,reset){
    return new Promise((resolve,reject)=>{
      server.once('error',error=>{reset();reject(error);});
      server.listen(pipe,()=>resolve(this));
    });
  },command(pipe){
    if (!existsSync(host)||!existsSync(entry)) throw Error('缺少 Windows Computer Use 组件');
    if(runtime!=='node'&&!existsSync(runtime)) throw Error('缺少 Windows Node 运行时');
    return [runtime,entry,'mcp',pipe];
  }};
}
