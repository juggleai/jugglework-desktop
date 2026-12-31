import test from 'node:test';
import assert from 'node:assert/strict';
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';
import {installChatGesture} from '../electron/windows-chat-gesture.mjs';
import {chatRuntime,localChatScope} from '../electron/windows-chat-runtime.mjs';
import {randomUUID} from 'node:crypto';

test('无项目桌面卡独立运行；远程、沙箱、文件助手及伪造上下文拒绝',async()=>{
  const request={workspaceId:'@desktop',sessionId:`local:${randomUUID()}`};
  const state={activeId:null,workspaces:[]};
  assert.equal(localChatScope(state,request),'@desktop');
  assert.equal(localChatScope(state,{...request,sessionId:'ses_other'}),null);
  for(const flags of [{workspaceType:'remote'},{sandboxRunId:'run'},{fileAssistantManaged:true},{automationManaged:true}]){
    const restricted={activeId:'x',workspaces:[{id:'x',workspaceType:'local',hidden:true,...flags}]};
    assert.equal(localChatScope(restricted,request),null);
  }
  const broker=createWindowsBroker('.',async()=>{throw Error('no workspace');},'node',Date.now,null,async cmd=>
    cmd==='windows'?[{app:'Notepad',title:'无标题'}]:{ok:true,identity:'a'.repeat(64),documentKey:'b'.repeat(64),app:'Notepad'},
    {desktopScope:r=>localChatScope(state,r),connection:async()=>request.sessionId,context:()=>({available:true,principal:'local'})});
  const card=await broker.settings({...request,action:'chat-open',text:'记事本开启加粗'});
  assert.equal(card.phase,'pending');assert.equal(card.windows[0].canRemember,false);
  await assert.rejects(broker.settings({...request,sessionId:`local:${randomUUID()}`,action:'chat-approve',requestId:card.requestId,windowId:card.windows[0].id}));
  broker.cancelChat();assert.equal((await broker.settings({...request,action:'chat-status',requestId:card.requestId})).phase,'stopped');
});
test('全局开关需要可信点击，不能复用或反转点击意图',async()=>{
  let click;const guard=installChatGesture({document:{hasFocus:()=>true},addEventListener:(_,fn)=>click=fn,setTimeout});
  const toggle=enabled=>guard({action:'desktop-toggle',enabled},()=>true);
  const gesture=()=>click({isTrusted:true,eventPhase:1,target:{closest:()=>({isConnected:true,dataset:{cuaAction:'["desktop-toggle",true]'}})}});
  await assert.rejects(toggle(true));gesture();await assert.rejects(toggle(false));gesture();assert.ok(await toggle(true));await assert.rejects(toggle(true));
});

test('独立预加载层要求真实、同聊天、同任务的一次点击，记住目标的回执只能消费一次',async()=>{
  let click;
  const guard=installChatGesture({document:{hasFocus:()=>true},addEventListener:(_,fn)=>click=fn,setTimeout});
  const scope={workspaceId:'local',sessionId:'s'};
  const open={...scope,action:'chat-open',text:'画图放大'};
  const approve={...scope,action:'chat-approve',remember:false,saved:true,requestId:'r',windowId:'w'};
  const gesture=isTrusted=>click({isTrusted,eventPhase:1,target:{closest:()=>({isConnected:true,dataset:{cuaAction:JSON.stringify(['chat-open','local','s','画图放大'])}})}});
  const send=()=>({phase:'pending',saved:true,requestId:'r',windows:[{id:'w'}]});
  await assert.rejects(guard(approve,send));gesture(false);await assert.rejects(guard(open,send));
  gesture(true);await assert.rejects(guard({...open,sessionId:'another'},send));
  gesture(true);await guard(open,send);await guard(approve,send);await assert.rejects(guard(approve,send));
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('切换分屏后，即使同聊天重新挂载也不能消费旧卡',async()=>{
  let click,change,node;
  const lost=[];
  const win={document:{hasFocus:()=>true,querySelectorAll:()=>[node],addEventListener(){}},
    addEventListener:(name,fn)=>{if(name==='click')click=fn;},setTimeout,
    MutationObserver:class{constructor(fn){change=fn;}observe(){}disconnect(){}}};
  const guard=installChatGesture(win,{id:()=> 'pane1',lost:id=>lost.push(id)});
  node={dataset:{cuaPane:'["w","s"]'},getClientRects:()=>[{}],isConnected:true,closest:()=>null,contains:()=>true};
  const button={isConnected:true,dataset:{cuaAction:'["chat-open","w","s","画图放大"]'}};
  click({eventPhase:1,isTrusted:true,target:{closest:()=>button}});
  const scope={sessionId:'s',workspaceId:'w'};
  await guard({...scope,action:'chat-open',text:'画图放大'},id=>{assert.equal(id,'pane1');return {saved:true,phase:'pending',requestId:'r',windows:[{id:'x'}]};});
  node={...node};change([]);assert.deepEqual(lost,['pane1']);
  await assert.rejects(guard({...scope,action:'chat-approve',saved:true,remember:false,requestId:'r',windowId:'x'},()=>{}),/PANE_CHANGED/);
});
async function fixture(options={}){
  const ctx={available:true,principal:'user',persistence:true};
  const calls=[],saved=[],keys=new Map();
  let state=options.initial??'off',clock=100,id='a'.repeat(64),ws='local',bar;
  const item={app:'Notepad',title:'无标题'};
  const native=async(cmd,input)=>{
    calls.push(cmd);
    if(cmd==='windows')return options.multiple?[item,{...item}]:[item];
    const documentKey='e'.repeat(64);
    if(cmd==='desktopActivate'||(cmd==='visualMap'&&input.awaitView))assert.equal(input.documentKey,documentKey);
    if(cmd==='desktopIdentity'||cmd==='desktopActivate')return {ok:true,app:'Notepad',identity:id,persistent:true,
      documentKey:options.switchAt===calls.length?'f'.repeat(64):documentKey,inputEpoch:cmd==='desktopIdentity'?'1':options.activationEpoch??input.inputEpoch};
    const stamp=()=>Buffer.alloc(32,state==='on'?1:0).toString('base64');
    const taskStamp=Buffer.alloc(32,2).toString('base64');
    if(cmd==='visualMap')return {stamp:stamp(),stableStamp:stamp(),taskStamp,inputEpoch:'1',controls:['加粗','斜体','删除线'].map((name,i)=>({name,role:'Button',id:String(i+1),identity:'node'+i,enabled:true,capabilities:['inspect','view'],options:[!i&&state==='on'?'off':'on'],state:i?'off':state}))};
    if(cmd==='viewControl'){
      assert.equal(input.stamp,stamp());assert.equal(input.taskStamp,taskStamp);
      state=input.value;
      await options.write?.();
      return {ok:true,verified:true,state,stableStamp:stamp()};
    }
    throw Error(cmd);
  };
  const broker=createWindowsBroker('.',async()=>ws,'node',()=>clock,{
    register(k,v){keys.set(k,v);return true;},unregister(k){keys.delete(k);}
  },native,{connection:options.connection??(async()=>'local-engine'),context:()=>ctx,bar:handlers=>{bar=handlers;return {show:async()=>options.show?.(),progress(){},close(){}};},
    trust:{allowed:()=>!!options.saved,remember:(...args)=>saved.push(args),list:()=>[],revoke:()=>saved.splice(0)}});
  const send=(action,args={})=>broker.settings({workspaceId:'local',sessionId:'s',action:'chat-'+action,...args});
  const open=()=>send('open',{text:'记事本开启加粗'});
  const card=await open();
  const request=(action,args)=>send(action,{requestId:card.requestId,...args});
  const approve=args=>request('approve',{windowId:card.windows[0].id,remember:true,...args});
  return {ctx,card,saved,calls,keys,open,approve,request,broker,bar:()=>bar,replace:()=>id='b'.repeat(64),expire:()=>clock+=120001,move:()=>ws='other'};
}

test('批准前只看窗口和身份，单次写入并最终核验，旧卡不可重放',async()=>{
  const f=await fixture();assert.deepEqual(f.calls,['windows','desktopIdentity']);
  assert.equal((await f.open()).phase,'failed');
  await f.approve();await tick();
  assert.equal((await f.request('status')).phase,'verified');
  assert.equal(f.keys.size,0);assert.equal(f.saved.length,1);
  await assert.rejects(f.approve());assert.equal(f.calls.filter(c=>c==='viewControl').length,1);
  const {policyId}=await f.request('policy');
  await f.request('revoke',{policyId});assert.equal(f.saved.length,0);
  await assert.rejects(f.request('revoke',{policyId}));
});
test('旧账户授权列表不能撤销新账户授权，聊天关闭仍可管理',async()=>{
  const f=await fixture();const {policyId}=await f.request('policy');
  f.ctx.principal='other';await assert.rejects(f.request('revoke',{policyId}));
  f.ctx.available=false;const current=await f.request('policy');assert.equal(current.persistence,false);
  await f.request('revoke',{policyId:current.policyId});
});
test('能力单独停用后旧卡无法派发',async()=>{
  const f=await fixture();f.ctx.disabled=['format'];await assert.rejects(f.approve());
  assert.equal((await f.open()).phase,'failed');assert.equal(f.calls.length,2);
});
test('已满足的步骤回报跳过，不计为一次写入',async()=>{
  const f=await fixture({initial:'on'});await f.approve();await tick();
  const r=await f.request('status');assert.equal(r.outcome,'already_satisfied');assert.deepEqual(r.steps,['skipped']);
  assert.ok(!f.calls.includes('viewControl'));
});
test('主进程检查工作区、会话、运行时和插件启动命令；拒绝非回环请求',async()=>{
  const engine={running:true,pid:42,port:11000,baseUrl:'http://127.0.0.1:11000'};
  const directory='D:\\test',sessionId='ses_test',command=['node','local','mcp'];
  const routes={'/session/ses_test':{id:sessionId,directory},'/mcp':{'computer-use':{status:'connected'}},'/config':{mcp:{'computer-use':{type:'local',command}}}};
  let calls=0;
  const run=()=>chatRuntime({engine,directory,sessionId,command,request:async(url,opts)=>{
    calls++;assert.equal(opts.redirect,'error');assert.equal(url.searchParams.get('directory'),directory);
    return {ok:true,json:()=>routes[url.pathname]};
  }});
  assert.ok(await run());
  for(const [obj,key,value] of [[routes['/mcp']['computer-use'],'status','disabled'],[routes['/config'].mcp['computer-use'],'command',['other']],[routes['/session/ses_test'],'directory','D:\\other'],[routes['/session/ses_test'],'id','ses_other']]){
    const old=obj[key];obj[key]=value;await assert.rejects(run());obj[key]=old;
  }
  const before=calls;engine.baseUrl='https://example.invalid';await assert.rejects(run());assert.equal(calls,before);
});
test('激活期间接管或审批后引擎替换均拒绝派发',async()=>{
  for(const replace of [true,false]){
    let key='first';const f=await fixture({connection:async()=>key,activationEpoch:'2'});
    if(replace)key='second';await f.approve();await tick();
    assert.equal((await f.request('status')).phase,'failed');assert.equal(f.calls.includes('desktopActivate'),!replace);
    assert.ok(!f.calls.includes('visualMap'));assert.equal(f.keys.size,0);
  }
});
test('计算器每键绑定输入标记，失焦或接管时不再执行后续键',async()=>{
  for(const change of ['none','input','focus','disconnect']){
    const sent=[];
    const elements=['num7Button','num2Button','divideButton','num8Button','equalButton'].map(id=>({id,name:id,identity:id,automationId:id,role:'Button',actions:['invoke']}));
    const broker=createWindowsBroker('.',async()=>'w','node',Date.now,{register:()=>true,unregister(){}},async(cmd,input)=>{
      if(cmd==='windows')return [{app:'CalculatorApp',title:'计算器'}];
      if(cmd==='desktopIdentity'||cmd==='desktopActivate')return {ok:true,identity:'a'.repeat(64),app:'Calculator',inputEpoch:'19',persistent:false};
      if(cmd==='control'){sent.push(input.inputEpoch);return {ok:true};}
      const i=sent.length;
      return {stamp:'s'+i,elements,foreground:!i||change!=='focus',inputEpoch:i&&change==='input'?'20':'19',
        calculatorDisplay:['0','7','72','72','8','9'][i],calculatorExpression:['','','','72/','72/','72/8='][i]};
    },{connection:async()=>change==='disconnect'&&sent.length?'new':'engine',context:()=>({available:true}),bar:()=>({show(){},progress(){},close(){}})});
    const send=(action,args)=>broker.settings({action,workspaceId:'w',sessionId:'s',...args});
    const card=await send('chat-open',{text:'计算器 72/8'});
    await send('chat-approve',{requestId:card.requestId,windowId:card.windows[0].id});await tick();
    const result=await send('chat-status',{requestId:card.requestId});
    assert.deepEqual(sent,Array(change==='none'?5:1).fill('19'));
    assert.equal(result.phase,change==='none'?'verified':change==='disconnect'?'partial':'unknown');
    if(change==='disconnect')assert.deepEqual(result.steps,['verified']);
  }
});
test('同名文档在审批后或激活中被替换，禁止观察和写入',async()=>{
  for(const switchAt of [3,4]){
    const f=await fixture({switchAt});assert.ok(!JSON.stringify(f.card).includes('documentKey'));
    await f.approve();await tick();assert.equal((await f.request('status')).phase,'failed');
    assert.equal(f.calls.length,switchAt);assert.equal(f.saved.length,0);
  }
});
test('同名多窗不自动执行，拒绝伪造目标、跨聊天和伪造已记住',async()=>{
  const f=await fixture({multiple:true,saved:true});assert.equal(f.card.saved,false);
  for(const args of [{windowId:'other'},{sessionId:'other'},{saved:true}])await assert.rejects(f.approve(args));
  await f.request('close');assert.ok(!f.calls.includes('desktopActivate'));
});
test('已记住的请求仍需卡片回执，关闭后不可执行',async()=>{
  const f=await fixture({saved:true});assert.equal(f.card.saved,true);await f.request('close');
  await assert.rejects(f.approve({saved:true}));assert.equal(f.calls.length,2);
});
test('更换应用身份、过期、切换工作区均不能激活',async()=>{
  for(const change of ['replace','expire','move']){
    const f=await fixture();f[change]();
    if(change==='replace')await f.approve();else await assert.rejects(f.approve());
    await tick();assert.ok(!f.calls.includes('desktopActivate'));f.broker.revoke();
  }
});
test('激活前暂停，须显式继续，旧控制条失效',async()=>{
  let release;const gate=new Promise(r=>release=r);
  const f=await fixture({show:()=>gate});await f.approve();await tick();
  const old=f.bar();old.onPause();release();await tick();
  assert.equal((await f.request('status')).phase,'paused');assert.ok(!f.calls.includes('desktopActivate'));
  await f.request('resume');old.onStop();await tick();assert.equal((await f.request('status')).phase,'verified');
  assert.equal(f.saved.length,1);
});
test('暂停期间停用持久批准，继续不能降级为单次执行',async()=>{
  const gate=Promise.withResolvers();const f=await fixture({show:()=>gate.promise});
  await f.approve();await tick();f.bar().onPause();f.ctx.persistence=false;gate.resolve();
  assert.equal((await f.request('resume')).phase,'stopped');await tick();
  assert.ok(!f.calls.includes('desktopActivate'));assert.equal(f.saved.length,0);assert.equal(f.keys.size,0);
});
for(const event of ['pause','revoke','disconnect','emergency','lost','policy'])test(`派发后 ${event} 不重放、不保存、不误报成功`,async()=>{
  let release;const gate=new Promise(r=>release=r);
  const f=await fixture({write:async()=>{await gate;if(event==='lost')throw Error('PIPE_UNAVAILABLE');}});
  await f.approve();await tick();assert.ok(f.calls.includes('viewControl'));
  if(event==='pause')f.bar().onPause();
  if(event==='revoke')await f.request('revoke',{policyId:(await f.request('policy')).policyId});
  if(event==='disconnect')f.broker.revoke();
  if(event==='emergency')[...f.keys.values()][0]();
  if(event==='policy')f.ctx.available=false;
  release();await tick();f.ctx.available=true;
  assert.equal((await f.request('status')).phase,'unknown');await assert.rejects(f.request('resume'));
  assert.equal(f.saved.length,0);assert.equal(f.keys.size,0);assert.equal(f.calls.filter(c=>c==='viewControl').length,1);
});
