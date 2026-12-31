import {tmpdir} from 'node:os';
const {app,nativeImage,globalShortcut}=process.versions.electron?await import('electron'):{app:{whenReady:async()=>{},getPath:tmpdir,exit:code=>process.exit(code)}};
import {createWindowsBroker} from '../electron/windows-computer-use.mjs';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {join,resolve,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';

async function run(){
  console.log('electron',process.arch);
  await app.whenReady();
  const candidate=process.env.JW_CUA_CANDIDATE_DIR;
  assert(candidate&&isAbsolute(candidate),'请用 JW_CUA_CANDIDATE_DIR 指定本轮解包目录的绝对路径');
  const root=resolve(candidate,'resources/handsfree');
  console.log('候选资源目录',root);
  const runtime=join(root,'node.exe');
  let offset=0;
  const clock=()=>Date.now()+offset;
  let broker=createWindowsBroker(root,async()=> 'fixture',runtime,clock);
  const pipe=`\\\\.\\pipe\\jugglework-cua-${process.pid}`;
  await new Promise(done=>broker.server.listen(pipe,done));
  const [node,...args]=broker.command(pipe);
  const child=spawn(node,args,{stdio:['pipe','pipe','inherit'],timeout:125000});
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id=0;
  async function rpc(method,params={},notify=false){
    console.log(method,params.name??'');
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:notify?undefined:++id,method,params})+'\n');
    if(!notify)return JSON.parse((await lines.next()).value).result;
  }
  const call=name=>rpc('tools/call',{name,arguments:{}});
  const json=r=>JSON.parse(r.content[0].text);
  try {
    await rpc('initialize',{protocolVersion:'2025-06-18'});
    await rpc('notifications/initialized',{},true);
    assert.ok((await rpc('tools/list')).tools.some(t=>t.name==='cua_pair'));
    assert.ok((await call('cua_get_window_state')).isError);
    const initial=json(await call('cua_pair')).code;
    assert.ok(initial);
    broker.server.close();
    broker=createWindowsBroker(root,async()=> 'fixture',runtime,clock,globalShortcut);
    await new Promise((done,fail)=>{broker.server.once('error',fail);broker.server.listen(pipe,done);});
    const actions=process.argv.includes('--actions');
    const capability=!actions&&process.argv.includes('--capability');
    if(process.argv.includes('--visual')||capability||actions){
      for(const [app,goal,selectors] of actions?[
        ['JWChecklist','act:fill=验收清单,toggle=on,select,invoke',['Edit','CheckBox:标记','ListItem:重要','Button:生成预览']],
        ['JWRequest','act:choose=软件,select',['ComboBox','RadioButton:紧急']]
      ]:[
        ['JWRequest','draft:软件:紧急',['ComboBox','RadioButton:紧急','TabItem:摘要']],
        ['JWChecklist','check:验收清单',['Edit','CheckBox:标记','ListItem:重要','Button:生成预览']]
      ]){
        const list=async()=> (await broker.settings({action:'list'})).windows.filter(w=>w.app===app);
        const prior=new Set((await list()).map(w=>w.id));
        const fixture=spawn(join(root,'native/Windows/'+app+'.exe'));
        try{
          const added=async()=> (await list()).filter(w=>!prior.has(w.id));
          for(let i=0;i<15&&!(await added()).length;i++)await delay(150);
          const wins=await added();assert.equal(wins.length,1);assert.equal(fixture.exitCode,null);
          const id=wins[0].id;
          const checkOwner=()=>{
            const own=JSON.parse(execFileSync(join(root,'native/Windows/JuggleWork.ComputerUse.Windows.exe'),['windows'],{encoding:'utf8'})).filter(w=>w.pid===fixture.pid);
            assert.equal(own.length,1);assert.equal(own[0].pid,fixture.pid);assert.equal(fixture.exitCode,null);
            assert.equal(own[0].title,wins[0].title);assert.equal(own[0].app,app);
          };
          const {code}=json(await call('cua_pair'));
          checkOwner();
          await broker.settings({action:'grant',id,code,image:true});
          const r=await call('cua_visual_map');assert.ok(!r.isError,r.content[0].text);
          const view=json(r);assert.equal(r.content[1].mimeType,'image/png');assert.ok(!view.stamp);
          assert.ok(view.awareness);
          const calibrated=view.controls.filter(c=>['TabItem','ListItem'].includes(c.role));
          assert.equal(calibrated.length,2);
          for(const c of calibrated)assert.ok(['verified','corrected'].includes(c.confidence)&&c.badge);
          assert.equal(json(await call('cua_status')).mode,'none');
          const ids=selectors.map(s=>{
            const [role,name]=s.split(':');
            const matches=view.controls.filter(c=>c.role===role&&(!name||c.name===name));
            assert.equal(matches.length,1,s);
            if(actions&&role==='Edit'){
              const edit=matches[0];
              assert.equal(edit.state,'empty');
              if('empty' in edit)assert.equal(edit.empty,true);
              if('value' in edit)assert.equal(edit.value,'');
            }
            return matches[0].id;
          });
          const intent=capability?(app==='JWRequest'?{goal:'selectTab',ids:[ids[2]]}:{goal:'inspect',ids}):{goal,ids};
          const prepare=target=>rpc('tools/call',{name:'cua_prepare_semantic',arguments:{mapId:view.mapId,task:'控件图联测',...target}});
          if(actions){
            assert.ok((await prepare({goal,ids:ids.slice(1)})).isError,'action count mismatch');
            assert.ok((await prepare({goal,ids:[...ids].reverse()})).isError,'wrong control roles');
            assert.ok((await prepare({goal:'act:click',ids:[ids[0]]})).isError,'unsupported action');
          }
          const prep=await prepare(intent);
          assert.ok(!prep.isError,prep.content[0].text);const p=json(prep);
          const run=()=>rpc('tools/call',{name:'cua_run_plan',arguments:{planId:p.planId}});
          assert.ok((await run()).isError);
          if(actions)checkOwner();
          const approved=await broker.settings({action:'approve-plan',id,code:p.code,planId:p.planId,image:false});
          if(actions){
            assert.equal(approved.active.totalSteps,ids.length);
            checkOwner();
          }
          const result=await run();assert.ok(!result.isError,result.content[0].text);
          assert.equal(result.content.length,1);
          const {report}=json(result);
          if(actions){
            assert.equal(report.length,ids.length);
            for(const step of report)assert.equal(step.verified,true);
          }else assert.equal(report.length,capability?(app==='JWRequest'?3:4):(app==='JWRequest'?4:6));
          if(capability)assert.deepEqual(json(result).report.map(s=>s.op),app==='JWRequest'?['inspect','selectTab','inspect']:Array(4).fill('inspect'));
          assert.equal(json(await call('cua_status')).reason,'PLAN_STOPPED');assert.ok((await run()).isError);
          console.log('PASS visual + semantic',app,view.controls.length,view.width,view.height);
        }finally{fixture.kill();}
      }
      return;
    }
    if(process.argv.includes('--request')){
      const list=async()=> (await broker.settings({action:'list'})).windows.filter(w=>w.app==='JWRequest');
      assert.equal((await list()).length,0,'close existing request fixture first');
      const fixture=spawn(join(root,'native/Windows/JWRequest.exe'));
      try{
        for(let i=0;i<15 && !(await list()).length;i++)await delay(150);
        for(const repeat of [false,true]){
          const prep=await rpc('tools/call',{name:'cua_prepare_plan',arguments:{app:'request',task:'核对工单',steps:['draft:软件:紧急']}});
          assert.ok(!prep.isError,prep.content[0].text);
          const {planId,code}=json(prep),wins=await list();assert.equal(wins.length,1);assert.equal(fixture.exitCode,null);
          await broker.settings({action:'approve-plan',id:wins[0].id,planId,code,image:true});
          const result=await rpc('tools/call',{name:'cua_run_plan',arguments:{planId}});
          assert.ok(!result.isError,result.content[0].text);
          const out=json(result);assert.equal(out.summary,'软件 · 紧急');assert.equal(out.report.length,4);
          assert.equal(out.report.filter(s=>s.skipped).length,repeat?3:0);
          assert.equal(result.content[1].mimeType,'image/png');assert.equal(json(await call('cua_status')).reason,'PLAN_STOPPED');
          console.log('PASS request',out.summary,'skipped',repeat?3:0,out.width,out.height);
        }
      }finally{fixture.kill();}
      return;
    }
    if(process.argv.includes('--checklist')){
      const before=(await broker.settings({action:'list'})).windows;
      assert.ok(!before.some(w=>w.app==='JWChecklist'),'close any other checklist before isolated test');
      const fixture=spawn(join(root,'native/Windows/JWChecklist.exe'));
      try{
        const prepare=await rpc('tools/call',{name:'cua_prepare_plan',arguments:{app:'checklist',task:'本地清单测试',steps:['assert_blank','fill:验收清单','toggle','select:重要','preview','assert_preview']}});
        assert.ok(!prepare.isError,prepare.content[0].text);
        const {planId,code}=json(prepare);
        let win;
        for(let n=0;n<10&&!win;n++){
          await delay(150);
          const matches=(await broker.settings({action:'list'})).windows.filter(w=>w.app==='JWChecklist');
          if(matches.length===1)win=matches[0];
        }
        assert.ok(win&&fixture.exitCode===null);
        const approved=await broker.settings({action:'approve-plan',id:win.id,planId,code,image:true});
        assert.equal(approved.active.totalSteps,6);
        const execute=()=>rpc('tools/call',{name:'cua_run_plan',arguments:{planId}});
        const result=await execute();assert.ok(!result.isError,result.content[0].text);
        const summary=json(result);assert.equal(summary.report.length,6);assert.ok(summary.report.every(s=>s.verified));
        assert.equal(result.content[1].mimeType,'image/png');assert.ok(summary.width>0&&summary.height>0);
        assert.equal(json(await call('cua_status')).reason,'PLAN_STOPPED');
        const {lastPlan}=await broker.settings({action:'status'});
        assert.equal(lastPlan.verified,6);assert.ok(!JSON.stringify(lastPlan).includes('验收清单'));
        assert.ok((await execute()).isError);
        console.log('PASS reconnect, 6 verified, private summary, stopped, replay denied, PNG',summary.width,summary.height);
      }finally{fixture.kill();}
      return;
    }
    const renewed=json(await call('cua_pair')).code;
    assert.ok(renewed && renewed!==initial);
    console.log('PASS reconnect with new pairing');
    const status=async()=>json(await call('cua_status'));
    if(process.argv.includes('--control')||process.argv.includes('--plan')){
      await broker.settings({action:'revoke'});
      const title='JW-P23-'+randomUUID();
      process.env.JW_CUA_FIXTURE_PATH=resolve(import.meta.dirname,'../.dev-helpers/JWControlFixture.exe');
      const fixture=spawn(process.env.JW_CUA_FIXTURE_PATH,process.argv.includes('--plan')?[title,'single']:[title]);
      const events=[];
      createInterface({input:fixture.stdout}).on('line',v=>events.push(v));
      const tool=async(name,args={})=>{
        const r=await rpc('tools/call',{name:'cua_'+name,arguments:args});
        assert.ok(r && !r.isError,r?.content?.[0]?.text??'invalid RPC');return json(r);
      };
      try{
        for(let i=0;i<40&&!events.includes('ready');i++)await delay(100);
        const {windows}=await broker.settings({action:'list'});
        const win=windows.find(w=>w.title===title);assert.ok(win,'no test fixture');
        if(process.argv.includes('--plan')){
          const prepare=()=>tool('prepare_plan',{app:'notepad',task:'测试多步骤输入',steps:['focus','assert_empty','click','assert_focused','type:通用自动化验收成功','key:Home','key:Right','key:Right','key:End']});
          const {code,planId}=await prepare();
          const grant={action:'approve-plan',planId,id:win.id,code,image:false};
          await assert.rejects(broker.settings({...grant,planId:'wrong'}));
          await broker.settings(grant);
          assert.equal((await status()).mode,'plan');
          assert.ok((await call('cua_observe')).isError);
          const result=await tool('run_plan',{planId});
          assert.equal(result.report.length,9);
          assert.ok(result.ok&&result.stopped&&events.includes('home'));
          assert.equal((await status()).reason,'PLAN_STOPPED');
          assert.ok((await rpc('tools/call',{name:'cua_run_plan',arguments:{planId}})).isError);
          console.log('PASS 9 steps, single use');
          const next=await prepare();
          const renamed=(await broker.settings({action:'list'})).windows.find(w=>w.title==='*'+title);
          assert.ok(renamed,'fixture title should change after typing');
          await broker.settings({...grant,id:renamed.id,planId:next.planId,code:next.code});
          const refused=await rpc('tools/call',{name:'cua_run_plan',arguments:{planId:next.planId}});
          assert.ok(refused.isError);assert.equal(json(refused).reason,'NOT_EMPTY');
          assert.equal(json(refused).failedStep,2);
          console.log('PASS nonempty, stopped at step 2');return;
        }
        const task='测试窗口控件',text='你好，世界！';
        const {code}=await tool('request_control',{task,text});
        const grant={action:'approve-control',task,text,code,id:win.id,seconds:120,image:false};
        await assert.rejects(broker.settings({...grant,text:'换文'}));
        await broker.settings(grant);
        assert.equal((await status()).mode,'control');
        assert.ok(globalShortcut.isRegistered('Ctrl+Alt+F12'));
        const step=async(op,name,extra={})=>{
          const {elements,stateId,windowId}=await tool('observe');
          const args={stateId,windowId,...extra};
          if(name){const e=elements.find(e=>e.name===name);assert.ok(e?.actions?.includes(op),JSON.stringify(elements.filter(e=>e.actions?.length).map(e=>[e.role,e.name,e.actions])));args.elementId=e.id;}
          await tool(op,args);await delay(150);return args;
        };
        const old=await step('focus');
        assert.ok((await rpc('tools/call',{name:'cua_focus',arguments:old})).isError);
        await step('click','Input');await step('type','Input');await step('keypress','Input',{key:'Home'});
        await step('double_click','Input');await step('click','Long');await step('scroll','Long',{amount:-2});await step('invoke','Verify');
        console.log(events);
        for(const event of ['down','home','double','wheel','verify'])assert.ok(events.includes(event),event);
        assert.equal((await status()).remainingActions,4);
        await tool('stop');assert.ok(!globalShortcut.isRegistered('Ctrl+Alt+F12'));
        assert.ok((await call('cua_observe')).isError);
        async function again(){
          const next=await tool('request_control',{task});
          await broker.settings({...grant,code:next.code,text:undefined});
        }
        await again();offset+=121000;
        assert.equal((await status()).reason,'APPROVAL_EXPIRED');
        assert.ok(!globalShortcut.isRegistered('Ctrl+Alt+F12'));
        console.log('PASS expiry');
        console.log('PASS control');
      }finally{fixture.kill();}return;
    }
    if(process.argv.includes('--custom')){
      await broker.settings({action:'revoke'});
      const prepare=text=>rpc('tools/call',{name:'cua_prepare_text',arguments:{text}});
      const apply=()=>call('cua_apply_text');
      const text='记事本输入核验 '+randomUUID().slice(0,8)+'\n第二行：你好，世界！😀';
      assert.ok((await prepare('bad\ttext')).isError);
      const {code}=json(await prepare(text));
      assert.ok(code && (await broker.settings({action:'status'})).preview===text);
      assert.ok((await apply()).isError);
      const grant={action:'approve-text',id:'new',image:true,code,preview:text};
      await assert.rejects(broker.settings({...grant,preview:'changed'}));
      await broker.settings(grant);
      assert.ok((await prepare('changed')).isError);
      assert.equal((await status()).mode,'notepad-text');
      const result=await apply();
      assert.ok(!result.isError,result.isError?result.content[0].text:'');
      const data=json(result);
      assert.ok(data.verifiedText===text && data.changedEditorPixels>0);
      const png=nativeImage.createFromBuffer(Buffer.from(result.content[1].data,'base64'));
      assert.ok(!png.isEmpty());
      console.log('PASS custom',data.events,data.changedEditorPixels,png.getSize());
      assert.ok((await apply()).isError);
      const choice=(await broker.settings({action:'list'})).windows.find(w=>/^notepad$/i.test(w.app)&&/JW-P0-[a-f0-9]{32}/.test(w.title));
      assert.ok(choice);
      const next=json(await prepare(text));
      await broker.settings({...grant,id:choice.id,code:next.code,image:false});
      const blocked=await apply();
      assert.ok(blocked.isError && blocked.content[0].text.includes('DOCUMENT_NOT_EMPTY'),blocked.isError?blocked.content[0].text:'not blocked');
      console.log('PASS nonempty rejected');return;
    }
    if(process.argv.includes('--expiry')){
      assert.equal((await status()).mode,'pending');
      await broker.settings({action:'notepad-test',code:renewed});
      offset=130000;
      assert.equal((await status()).mode,'notepad-test');
      offset=181000;
      assert.equal((await status()).reason,'APPROVAL_EXPIRED');
      assert.match((await call('cua_notepad_roundtrip')).content[0].text,/APPROVAL_EXPIRED/);
      const log=(await broker.settings({action:'status'})).audit;
      assert.ok(log.every(row=>Object.keys(row).length===2 && /^[A-Z_]+$/.test(row.code)));
      console.log('PASS expiry and redaction');return;
    }
    if(process.argv.includes('--roundtrip')){
      const tool='cua_notepad_roundtrip';
      assert.ok((await call(tool)).isError);
      await assert.rejects(broker.settings({action:'notepad-test',code:'wrong'}));
      await broker.settings({action:'notepad-test',code:renewed});
      const grant=await status();
      assert.ok(grant.mode==='notepad-test' && grant.remainingSeconds>170 && grant.remainingSeconds<=180);
      assert.ok((await call('cua_list_windows')).isError);
      const result=await call(tool);
      assert.ok(!result.isError,result.isError?result.content[0].text:'');
      const data=json(result);
      assert.equal(data.verifiedText,'JuggleWork ARM64 中文输入验证：你好，世界！😀');
      const image=nativeImage.createFromBuffer(Buffer.from(result.content[1].data,'base64'));
      assert.ok(!image.isEmpty() && data.changedEditorPixels>100);
      assert.deepEqual(image.getSize(),{width:data.width,height:data.height});
      console.log('PASS',data.verifiedText,data.changedEditorPixels,image.getSize());
      assert.equal((await status()).reason,'CONSUMED');
      assert.ok((await call(tool)).isError);
      console.log('PASS no replay');return;
    }
    if(process.argv.includes('--read-only-boundary')){
      const docs=(await broker.settings({action:'list'})).windows;
      const test=docs.find(w=>/^notepad$/i.test(w.app)&&/JW-P0-[a-f0-9]{32}/.test(w.title));
      assert.ok(test,'Missing Notepad test tab');
      await broker.settings({action:'grant',code:renewed,id:test.id,image:false});
      assert.ok((await call('cua_notepad_roundtrip')).isError);
      assert.equal(json(await call('cua_list_windows')).windows[0].windowId,test.id);
      await broker.settings({action:'revoke'});
      console.log('PASS read-only permission cannot trigger write');return;
    }
    const reuse=process.argv.includes('--reuse');
    const marker=reuse?(await broker.settings({action:'list'})).windows.find(w=>/^notepad$/i.test(w.app)&&w.title.includes('JW-P1-'))?.title.match(/JW-P1-[a-f0-9-]{36}/)?.[0]:'JW-P1-'+randomUUID();
    assert.ok(marker,'No fixture');
    const sample='只读核验：你好，世界！😀 '+marker;
    const file=join(app.getPath('temp'),marker+'.txt');
    if(!reuse){
      writeFileSync(file,sample,{flag:'wx'});
      spawn(join(process.env.SystemRoot,'System32','notepad.exe'),[file],{stdio:'ignore',detached:true}).unref();
    }
    let selected;
    for(let i=0;!selected && i<12;i++){
      await delay(400);
      selected=(await broker.settings({action:'list'})).windows.find(w=>/^notepad$/i.test(w.app)&&w.title.includes(marker));
    }
    assert.ok(selected,'Notepad not found');
    for(const mode of ['revoke','text','image']){
      const {code}=json(await call('cua_pair'));
      assert.ok(code && code===(await broker.settings({action:'status'})).code);
      const grant={action:'grant',id:selected.id,code,image:mode==='image'};
      await assert.rejects(broker.settings({...grant,code:'bad'}));
      await broker.settings(grant);
      assert.ok((await call('cua_notepad_roundtrip')).isError);
      assert.equal(json(await call('cua_list_windows')).windows.length,1);
      if(mode==='revoke')await broker.settings({action:'revoke'});
      const result=await call('cua_get_window_state');
      if(mode==='revoke'){assert.ok(result.isError);continue;}
      assert.ok(!result.isError,'snapshot denied');
      const state=json(result);
      console.log(mode,'elements',state.elements.length,'documents',state.elements.filter(e=>e.role==='Document').length);
      assert.ok(state.stateId && state.windowId===selected.id);
      assert.ok(state.elements.some(e=>e.role==='Document'&&e.text?.trim()===sample),'text mismatch');
      if(mode==='image'){
        assert.ok(state.frameId && result.content[1]?.mimeType==='image/png','missing PNG');
        const bytes=Buffer.from(result.content[1].data,'base64');
        assert.equal(bytes.readUInt32BE(0),0x89504e47);
        const size=nativeImage?nativeImage.createFromBuffer(bytes).getSize():{width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
        assert.ok(size.width>0 && size.width===state.width && size.height===state.height);
        console.log('decoded PNG',size);
      }else assert.equal(result.content.length,1);
      assert.ok((await call('cua_get_window_state')).isError);
    }
    console.log('PASS Electron broker / MCP / Notepad');
  } finally {child.stdin.end(); broker.server.close();}
}
setTimeout(()=>app.exit(2),120000).unref();
run().then(()=>app.exit(0),e=>{console.error(e.message);app.exit(1);});
