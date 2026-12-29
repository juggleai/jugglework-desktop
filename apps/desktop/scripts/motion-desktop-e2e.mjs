// node apps/desktop/scripts/motion-desktop-e2e.mjs (macOS, built server and sidecars)
// Local reference flow: node apps/desktop/scripts/motion-desktop-e2e.mjs --reference
// Public HTTPS flow: set MOTION_TEST_REFERENCE_URL and use --reference.
// Existing local sample: set MOTION_TEST_REFERENCE_FILE to its absolute path and use --reference.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const promptText='将首镜标题改成 After';
const editName='jugglework_motion_edit_scene';
const sourceName = 'reference-fixture.mp4';
const autoCut = 15, totalFrames = 30;
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

function probeStreams(file) {
  return JSON.parse(execFileSync('ffprobe', ['-v','error','-count_frames','-show_entries',
    'stream=codec_type,codec_name,width,height,avg_frame_rate,nb_read_frames','-of','json',file], {timeout:15000})).streams;
}

function makeReferenceFixture(root, env) {
  const file = join(root,sourceName);
  execFileSync('ffmpeg', ['-nostdin','-v','error',
    '-f','lavfi','-i','color=red:s=160x90:r=30:d=0.5',
    '-f','lavfi','-i','color=blue:s=160x90:r=30:d=0.5',
    '-f','lavfi','-i','sine=frequency=997:sample_rate=48000:duration=1',
    '-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map','[v]','-map','2:a:0',
    '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart',file], {env,timeout:15000});
  const streams = probeStreams(file);
  assert.deepEqual(streams.map(s=>s.codec_type), ['video','audio']);
  assert.equal(streams[0].avg_frame_rate, '30/1');
  assert.equal(Number(streams[0].nb_read_frames), totalFrames);
  log(`fixture ready: ${sourceName}, ${totalFrames} frames at 30 fps, ${streams[1].codec_name} audio, hard cut at ${autoCut}`);
}

async function completion(req,res,root) {
  let body='';
  for await(const chunk of req) body+=chunk;
  const {model,messages,tools,stream}=JSON.parse(body);
  if(model!=='motion-test') return res.writeHead(400).end();
  const hasTool=tools?.some(t=>t.function?.name===editName);
  const requested=messages.some(m=>m.role==='user'&&JSON.stringify(m.content).includes(promptText));
  const done=messages.some(m=>m.role==='tool'&&m.tool_call_id==='call_motion');
  let delta={content:done?'Motion test complete':'Motion test'};
  if(hasTool&&requested&&!done){
    const p=JSON.parse(readFileSync(join(root,'VideoTest','motion.json'),'utf8'));
    const args={projectId:p.id,revision:p.revision,sceneId:p.scenes[0].id,title:'After'};
    delta={tool_calls:[{index:0,id:'call_motion',type:'function',function:{name:editName,arguments:JSON.stringify(args)}}]};
  }
  console.log('Local model',{requested,hasTool,done});
  const finish=delta.tool_calls?'tool_calls':'stop';
  const packet=choice=>JSON.stringify({id:'chatcmpl-motion',model,created:1700000000,object:stream?'chat.completion.chunk':'chat.completion',choices:[{index:0,...choice}]});
  if(!stream)return res.end(packet({message:{role:'assistant',...delta},finish_reason:finish}));
  res.setHeader('Content-Type','text/event-stream');
  res.write(`data: ${packet({delta:{role:'assistant',...delta},finish_reason:null})}\n\n`);
  res.end(`data: ${packet({delta:{},finish_reason:finish})}\n\ndata: [DONE]\n\n`);
}

async function launch(reference) {
  const {default: electron} = await import('electron');
  const appRoot = resolve(import.meta.dirname, '../../app');
  const req = createRequire(join(appRoot, 'package.json'));
  const {createServer} = await import(req.resolve('vite'));
  const {default: react} = await import(req.resolve('@vitejs/plugin-react'));
  const {default: tailwind} = await import(req.resolve('@tailwindcss/vite'));
  // Chromium's macOS singleton socket has a short Unix path limit.
  const root = mkdtempSync(join(realpathSync(process.platform==='darwin'?'/tmp':tmpdir()), 'jw-'));
  let vite, child, timeout;
  function stop() {
    if (child?.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch (e) { if (e.code !== 'ESRCH') throw e; }
  }
  try {
    const profile = join(root, 'profile');
    for (const dir of [profile, join(root,'VideoTest'),join(root,'Documents')]) mkdirSync(dir);
    const seed = {id:'seed',name:'Seed',path:join(root,'Seed'),workspaceType:'local'};
    mkdirSync(seed.path);
    const clientToken=randomUUID();
    const workspaces=Object.fromEntries([seed.path,join(root,'VideoTest')].map(path=>[path.toLowerCase(),{clientToken,hostToken:randomUUID(),updatedAt:Date.now()}]));
    writeFileSync(join(profile,'jugglework-server-tokens.json'),JSON.stringify({version:1,workspaces}),{mode:0o600});
    writeFileSync(join(profile,'jugglework-workspaces.json'),JSON.stringify({activeId:seed.id,selectedId:seed.id,workspaces:[seed]}));
    vite = await createServer({ root:appRoot, configFile:false, envFile:false, envPrefix:'MOTION_TEST_PUBLIC_',
      cacheDir:join(root,'cache'), resolve:{alias:{'@':join(appRoot,'src')}}, plugins:[tailwind(),react(),{
        name:'local-den-fixture',
        transformIndexHtml(){return [{tag:'script',injectTo:'head-prepend',children:`localStorage.setItem('jugglework.den.authToken','isolated-fixture-only')`}];},
        configureServer(server){server.middlewares.use((req,res,next)=>{
          if(!req.url.includes('/v1/'))return next();
          res.setHeader('Content-Type','application/json');
          if(req.url==='/v1/chat/completions'&&req.method==='POST')return completion(req,res,root).catch(()=>res.destroy());
          if(req.url.endsWith('/v1/me'))return res.end(JSON.stringify({user:{id:'fixture',name:'Test',email:'fixture@example.invalid'}}));
          res.statusCode=404;res.end('{}');
        });},
      }],
      server:{host:'127.0.0.1',port:0,hmr:false}, logLevel:'error' });
    await vite.listen();
    const env = { HOME:root, CFFIXED_USER_HOME:root, TMPDIR:root, PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
      XDG_CONFIG_HOME:join(root,'config'), XDG_DATA_HOME:join(root,'data'), XDG_CACHE_HOME:join(root,'cache'),
      JUGGLEWORK_DEV_MODE:'1', JUGGLEWORK_ELECTRON_USERDATA:profile, JUGGLEWORK_ELECTRON_USE_MOCK_KEYCHAIN:'1',
      JUGGLEWORK_ELECTRON_APP_NAME:'MotionDesktopTest', JUGGLEWORK_ELECTRON_DISABLE_PROTOCOL_REGISTRATION:'1',
      JUGGLEWORK_SERVER_CONFIG:join(root,'server.json'), JUGGLEWORK_RUNTIME_DB:join(root,'runtime.sqlite'),
      OPENCODE_DISABLE_AUTOUPDATE:'1', OPENCODE_DISABLE_MODELS_FETCH:'1', NODE_EXTRA_CA_CERTS:'',
      JUGGLEWORK_ELECTRON_START_URL:`http://127.0.0.1:${vite.httpServer.address().port}/` };
    env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH=join(root,'bootstrap.json');
    env.MOTION_FIXTURE_CLIENT=clientToken;
    if(reference){
      env.MOTION_TEST_REFERENCE='1';
      const url = process.env.MOTION_TEST_REFERENCE_URL;
      const file = process.env.MOTION_TEST_REFERENCE_FILE;
      assert.ok(!url || !file,'Choose either a local sample or a public URL');
      if (url) {
        const parsed = new URL(url);
        assert.ok(parsed.protocol==='https:' && !parsed.username && !parsed.password,'Expected a public HTTPS media URL');
        env.MOTION_TEST_REFERENCE_URL=url;
      } else if (file) {
        copyFileSync(resolve(file),join(root,sourceName));
        env.MOTION_TEST_LOCAL_SAMPLE='1';
      } else makeReferenceFixture(root, env);
    }
    const modelConfig={model:'fixture/motion-test',small_model:'fixture/motion-test',enabled_providers:['fixture'],
      provider:{fixture:{npm:'@ai-sdk/openai-compatible',name:'Fixture',options:{baseURL:env.JUGGLEWORK_ELECTRON_START_URL+'v1',apiKey:'fixture-only'},
        models:{'motion-test':{name:'MotionTest',tool_call:true,limit:{context:128000,output:4096}}}}}};
    env.OPENCODE_CONFIG_CONTENT=JSON.stringify(modelConfig);
    writeFileSync(join(seed.path,'opencode.json'),env.OPENCODE_CONFIG_CONTENT);
    const {resolveDevModePaths}=await import('../electron/runtime-config-paths.mjs');
    const paths=resolveDevModePaths(profile);
    for(const dir of [paths.OPENCODE_CONFIG_DIR,join(paths.XDG_CONFIG_HOME,'opencode')]){
      mkdirSync(dir,{recursive:true});
      writeFileSync(join(dir,'opencode.json'),env.OPENCODE_CONFIG_CONTENT);
    }
    env.JUGGLEWORK_BOOTSTRAP_BUNDLE_DIR=root;
    writeFileSync(env.JUGGLEWORK_DESKTOP_BOOTSTRAP_PATH,JSON.stringify({baseUrl:env.JUGGLEWORK_ELECTRON_START_URL}));
    child = spawn(electron,[`--user-data-dir=${profile}`,'--use-mock-keychain','--disable-background-networking',import.meta.filename],
      {cwd:root,env,detached:true,stdio:['ignore','pipe','pipe']});
    let passed=false;
    for (const pipe of [child.stdout,child.stderr]) createInterface({input:pipe}).on('line',line=>{
      if(line.startsWith('E2E:')) {
        if(line.startsWith('E2E: PASS ')) passed=true;
        console.log(line);
      }
    });
    timeout = setTimeout(()=>{log('Electron runner deadline exceeded');stop();},env.MOTION_TEST_REFERENCE_URL?420000:reference?210000:150000);
    process.once('SIGINT',stop); process.once('SIGTERM',stop);
    const [code,signal] = await once(child,'close');
    assert.equal(code,0,`Electron exited with ${code ?? signal}`);
    assert.ok(passed,'missing decode confirmation');
  } finally {
    clearTimeout(timeout); stop(); await vite?.close();
    process.removeListener('SIGINT',stop); process.removeListener('SIGTERM',stop);
    rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}

const log = text => console.log('E2E: '+String(text).replace(/\s+/g,' '));

async function referenceFlow({root,folder,web,js,click,wait,workshop,getCreatedWorkspace}) {
  const section = `document.querySelector('input[type=file][accept=".mp4,video/mp4"]')?.closest('section')`;
  const fileInput = 'input[type=file][accept=".mp4,video/mp4"]';
  const url=process.env.MOTION_TEST_REFERENCE_URL;
  const sample=!!url || process.env.MOTION_TEST_LOCAL_SAMPLE==='1';
  const see = text=>js(`(${section})?.innerText.includes(${JSON.stringify(text)})`);
  await wait('reference file input',()=>js(`!!(${section})`));
  if (url) {
    await js(`(() => {
      const field=(${section}).querySelector('input[inputmode="url"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(url)});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
  } else {
  // Set the actual input's on-disk FileList, as a picker would, without OS UI or a fake upload.
  web.debugger.attach('1.3');
  try {
    const {root:{nodeId}}=await web.debugger.sendCommand('DOM.getDocument');
    const input=await web.debugger.sendCommand('DOM.querySelector',{nodeId,selector:fileInput});
    assert.ok(input.nodeId,'reference MP4 picker not found');
    await web.debugger.sendCommand('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[join(root,sourceName)]});
  } finally { web.debugger.detach(); }
  await wait('local MP4 selected',()=>see(sourceName));
  }
  await click('button','开始分析');
  const cuts = ()=>js(`[...(${section}).querySelectorAll('button[aria-label^="删除第 "]')]
    .map(b=>Number(b.getAttribute('aria-label').match(/\\d+/)[0]))`);
  let analysis;
  await wait('analysis ready for review',async()=>{
    analysis=await js(`(${section})?.innerText.match(/(16:9|9:16|1:1) · ([0-9]+) 帧 · 30 fps/)?.slice(1)`);
    if(!analysis && await see('如果直链无法打开')) throw Error('Reference import or analysis failed');
    return !!analysis;
  },sample?165000:45000);
  const [aspectRatio,count]=analysis;
  const frames=Number(count), detected=await cuts();
  if(!sample) {
    assert.equal(frames,totalFrames);
    assert.equal(aspectRatio,'16:9');
    assert.deepEqual(detected,[autoCut],'hard-cut analysis');
  }
  log(`analysis: ${frames} frames, ${aspectRatio}, detected cuts [${detected.join(', ')}]`);
  await wait('source preview and thumbnails loaded',()=>js(`(() => {
    const video=document.querySelector('video[aria-label="参考原片"]');
    const thumbs=[...document.querySelectorAll('ul[aria-label="参考缩略图"] img')];
    return video?.readyState>=1 && video.videoWidth>0 && thumbs.length===${detected.length+1} && thumbs.every(img=>img.complete&&img.naturalWidth>0);
  })()`),20000);

  const original=detected.find(cut=>cut+1<frames&&!detected.includes(cut+1));
  const correctedCut=original===undefined?1:original+1;
  assert.ok(frames>1 && (original!==undefined || !detected.includes(correctedCut)),'sample needs a movable or insertable cut');
  if(original!==undefined) await click('button',`第 ${original} 帧`);
  await click('button','下一帧');
  await wait(`seek to frame ${correctedCut}`,()=>js(`Number((${section}).querySelector('input[type=range]').value)===${correctedCut}
    && Math.abs(document.querySelector('video[aria-label="参考原片"]').currentTime-${correctedCut}/30)<0.002`));
  if(original!==undefined) await click(`button[aria-label="删除第 ${original} 帧切点"]`);
  await click('button','添加切点');
  const expectedCuts=[...detected.filter(cut=>cut!==original),correctedCut].sort((a,b)=>a-b);
  assert.deepEqual(await cuts(),expectedCuts,'corrected cut in review');
  await click('button','确认切点并继续创建');
  await wait(`corrected cut ${correctedCut} accepted`,()=>js(`document.querySelector('[role="dialog"]')?.innerText.includes('从参考视频创建工程')`));
  await click('[role="dialog"] button','选择空目录');
  await wait('isolated project directory selected',()=>js(`[...document.querySelectorAll('[role="dialog"] [title]')].some(e=>e.title===${JSON.stringify(folder)})`));
  await click('[role="dialog"] button','创建视频工程');

  const manifest=join(folder,'motion.json');
  const registry=join(root,'profile','jugglework-workspaces.json');
  const desktopEntries=()=>readJson(registry).workspaces.filter(w=>w.path===folder);
  await wait('server created reference workspace',()=>getCreatedWorkspace()?.path===folder && existsSync(manifest),30000);
  const workspace=getCreatedWorkspace();
  const project=readJson(manifest);
  assert.ok(workspace.id && project.id);
  assert.equal(workspace.projectType,'motion');
  assert.equal(workspace.motionProjectId,project.id);
  const boundaries=[0,...expectedCuts,frames];
  const sceneFrames=boundaries.slice(1).map((end,index)=>end-boundaries[index]);
  const checkProject = snapshot => {
    assert.equal(snapshot.id,project.id);
    assert.equal(snapshot.fps,30);
    assert.equal(snapshot.aspectRatio,aspectRatio);
    assert.equal(snapshot.resolution,720);
    assert.deepEqual(snapshot.scenes.map(s=>s.frames),sceneFrames);
    assert.ok(!snapshot.audio && snapshot.scenes.every(s=>!s.media),'reference media must not be attached to the project');
  };
  checkProject(project);
  assert.deepEqual(project.scenes.map(s=>s.title),sceneFrames.map((_,index)=>`镜头 ${index+1}`));
  await wait(`Electron workspace synced: ${workspace.id}, scene frames ${sceneFrames.join('+')}`,()=>{
    const entries=desktopEntries();
    return entries.length===1 && entries[0].id===workspace.id && entries[0].projectType==='motion' && entries[0].motionProjectId===project.id;
  });

  const preview='[aria-label="视频预览"]';
  const editor='[aria-label="分镜编辑器"]';
  const title=`document.querySelector('${editor} input[aria-label="镜头标题"]')`;
  const currentWorkspace=()=>js(`location.hash.split(/[/?#]/).includes(${JSON.stringify(workspace.id)})`);
  const openPreview = async () => {
    await wait('project session selected',currentWorkspace,30000);
    await wait('open video preview',()=>js(`(() => {
      const button=[...document.querySelectorAll('${preview}')].find(b=>b.getClientRects().length&&!b.disabled);
      if(!button)return false;
      if(button.getAttribute('aria-pressed')!=='true')button.click();
      return true;
    })()`),25000);
  };
  await openPreview();
  await wait('created first scene loaded',()=>js(`${title}?.value==='镜头 1'`));
  const newTitle='Reference E2E edited';
  await js(`(() => {
    const field=${title};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(newTitle)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await click(`${editor} button`,'保存镜头');
  await wait('edited scene persisted',()=>{
    const snapshot=readJson(manifest);
    return snapshot.revision===project.revision+1 && snapshot.scenes[0].title===newTitle;
  });
  const saved=readFileSync(manifest,'utf8');
  const revision=JSON.parse(saved).revision;
  checkProject(JSON.parse(saved));
  await click(preview);
  await wait('editor closed before reopen',()=>js(`!document.querySelector('${editor}')`));
  await workshop();
  await click('li button','VideoTest');
  await openPreview();
  await wait('edited title restored on reopen',()=>js(`${title}?.value===${JSON.stringify(newTitle)}`));
  assert.equal(readFileSync(manifest,'utf8'),saved,'reopen must not rewrite the edited manifest');
  assert.deepEqual(desktopEntries().map(w=>[w.id,w.motionProjectId]),[[workspace.id,project.id]],'no duplicate desktop registration');

  await click(`${editor} button`,'导出 MP4');
  let name;
  await wait(`exported edited revision ${revision}`,async()=>name=await js(`document.body.innerText.match(/artifacts\\/motion-r${revision}-[a-f0-9-]+\\.mp4/)?.[0]`),45000);
  const file=join(folder,name);
  const streams=probeStreams(file);
  assert.deepEqual(streams.map(s=>s.codec_type),['video'],'export must contain only video (no reference audio track)');
  const [video]=streams;
  assert.equal(Number(video.nb_read_frames),frames,'decoded output frame count');
  // WebCodecs timestamps are integer microseconds (e.g. 1000000/33333 fps).
  const [numerator,denominator]=video.avg_frame_rate.split('/').map(Number);
  assert.ok(Math.abs(numerator/denominator-30)<0.001,`expected ~30 fps, got ${video.avg_frame_rate}`);
  assert.equal(video.height,aspectRatio==='9:16'?1280:720);
  assert.equal(video.width,aspectRatio==='16:9'?1280:720);
  execFileSync('ffmpeg',['-nostdin','-v','error','-xerror','-i',file,'-map','0:v:0','-f','null','-'],{timeout:15000});
  log(`PASS ${url?'public HTTPS':'local MP4'} reference → review → corrected → created/synced → edited/reopened → ${name}; ${frames} decoded frames, ${video.width}x${video.height}, ${video.codec_name}, no audio`);
}

async function desktop({app,BrowserWindow,dialog,session}) {
  const root = process.cwd(), folder = join(root,'VideoTest');
  const reference = process.env.MOTION_TEST_REFERENCE==='1';
  assert.equal(root,process.env.HOME);
  assert.equal(app.getPath('userData'),join(root,'profile'));
  assert.ok(!app.isPackaged,'must not launch packaged desktop sidecar cleanup');
  for(const key of ['home','appData','documents','downloads','desktop','videos','pictures','music','logs','sessionData']) {
    const path = key==='home'?root:join(root,key);
    mkdirSync(path,{recursive:true}); app.setPath(key,path);
  }
  app.setLoginItemSettings = ()=>{};
  dialog.showOpenDialog = async()=>({canceled:false,filePaths:[folder]});
  const start = process.env.JUGGLEWORK_ELECTRON_START_URL;
  const local = url => ['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
  const fetchLocal = globalThis.fetch;
  let embedded,createdWorkspace,edited=false;
  globalThis.fetch = async (url,...args)=>{
    if (!local(url.url??url)) throw Error('Offline test');
    const response=await fetchLocal(url,...args);
    const u=new URL(url.url??url);
    if(reference && u.pathname==='/workspaces/local' && args[0]?.method==='POST') {
      log(`POST /workspaces/local ${response.status}`);
      if(response.ok && JSON.parse(args[0].body ?? '{}').motionReference) {
        const list=await response.clone().json();
        createdWorkspace=list.workspaces.find(w=>w.id===list.activeId);
      }
    }
    if(/^\/workspace\/[^/]+\/motion$/.test(u.pathname)&&response.ok&&u.hostname==='127.0.0.1')embedded=u.origin;
    if(u.pathname.endsWith('/motion/edit')&&response.ok&&u.origin===embedded)edited=true;
    if(/\/motion(\/export)?$/.test(u.pathname)&&(!args[0]?.method||args[0].method==='POST'||!u.pathname.endsWith('export')))log(`${u.port} ${u.pathname} ${response.status}`);
    return response;
  };
  const restrict = s => {
    s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^(https?|wss?):/.test(d.url)&&!local(d.url)}));
    if(reference){
      const filter={urls:['http://127.0.0.1/*','http://localhost/*']};
      const report = d => {
        const {pathname}=new URL(d.url);
        if(pathname.startsWith('/motion-reference') && d.error!=='net::ERR_ABORTED' &&
            (d.method==='POST' || d.statusCode>=400 || (d.error && d.error!=='net::OK'))) {
          log(`${d.method} ${pathname} ${d.statusCode || d.error}`);
        }
      };
      s.webRequest.onCompleted(filter,report);
      s.webRequest.onErrorOccurred(filter,report);
    }
  };
  app.on('session-created',restrict);
  app.on('web-contents-created',(_,w)=>w.on('preload-error',(_,p,e)=>log(e.message)));
  process.on('unhandledRejection',e=>log(e?.stack?.slice(0,450)));
  dialog.showErrorBox=(title)=>log(title);
  app.on('browser-window-created',(_,win)=>{
    log('created window');
    win.webContents.on('did-fail-load',(_,code,reason)=>log(`${code} ${reason}`));
    win.webContents.on('console-message',(_,d)=>{if(d.level==='error'&&!d.message.includes('http'))log(d.message.slice(0,180));});
  });
  process.argv.splice(1,process.argv.length-1,resolve(import.meta.dirname,'..'));
  await import('../electron/main.mjs');
  await app.whenReady(); restrict(session.defaultSession);
  log(`main.mjs Electron ${process.versions.electron}, ${start}`);
  assert.ok(app.hasSingleInstanceLock(),'isolated instance lock');
  log(`activate handlers ${app.listenerCount('activate')}`);
  setTimeout(()=>{if(!BrowserWindow.getAllWindows().length)app.emit('activate');},4000);
  let web;
  async function wait(label,fn,ms=15000) {
    const end=Date.now()+ms;
    while(Date.now()<end){ if(await fn()){log(label);return;} await delay(150); }
    if(web) log(await web.executeJavaScript(`JSON.stringify({ready:document.readyState,
      start:document.body.innerText.slice(0,250), end:document.body.innerText.slice(-320),
      alerts:[...document.querySelectorAll('[role="alert"],[role="status"]')].map(e=>e.innerText).filter(Boolean).slice(0,12)})`));
    else log(BrowserWindow.getAllWindows().map(w=>w.webContents.getURL().split(/[?#]/)[0].slice(0,80)));
    throw Error('Timeout '+label);
  }
  await wait('full renderer',()=>{
    web=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith(start))?.webContents;
    return web;
  },45000);
  const js = code=>web.executeJavaScript(code,true);
  const click = (selector,text='',ms)=>wait('click '+(text||selector),()=>js(`(() => {
    const b=[...document.querySelectorAll(${JSON.stringify(selector)})].find(b=>b.getClientRects().length&&!b.disabled&&b.getAttribute('aria-disabled')!=='true'&&b.textContent.includes(${JSON.stringify(text)}));
    if(!b)return false;b.click();return true;
  })()`),ms);
  async function workshop(){
    await click('[data-testid="app-rail-more"]','',25000);
    await click('[data-testid="app-navigation-more-jugglemotion"]');
    await wait('workshop',()=>js(`[...document.querySelectorAll('h1')].some(e=>e.innerText==='视频动效工坊'&&e.getClientRects().length)`));
  }
  await wait('Seed ready',()=>js(`document.body.innerText.includes('Seed')&&location.hash.includes('workspace')`),30000);
  await workshop();
  if(reference) return referenceFlow({root,folder,web,js,click,wait,workshop,getCreatedWorkspace:()=>createdWorkspace});
  await click('button','新建视频');
  await click('button','选择空目录');
  await js(`(()=>{const t=document.querySelector('textarea[aria-label="分镜文案"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'Before');t.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await click('button','创建视频工程');
  const preview = '[aria-label="视频预览"]';
  const editor = '[aria-label="分镜编辑器"]';
  const stage = `document.querySelector('${editor} [role="group"]')`;
  const opened = ()=>wait('preview Before',()=>js(`${stage}?.innerText==='Before'`));
  await click(preview);
  await opened();
  await workshop();
  await click('li button','VideoTest');
  await wait('preview entry',()=>js(`(() => {
    const button = [...document.querySelectorAll('${preview}')].find(element => element.getClientRects().length);
    if (!button) return false;
    if (button.getAttribute('aria-pressed') !== 'true') button.click();
    return true;
  })()`));
  await opened();
  await js(`window.testPanel=${stage}.closest('${editor}');true`);
  await click(`${editor} button[aria-label="全屏显示"]`);
  await wait('preview overlay',()=>js(`document.querySelector('[data-motion-fullscreen-surface] ${editor}')===window.testPanel`));
  const rect = marker=>js(`JSON.stringify(document.querySelector('[${marker}]').getBoundingClientRect().toJSON())`);
  const motionRect = await rect('data-motion-fullscreen-surface');
  await click(`${editor} button[aria-label="退出全屏"]`);
  await wait('preview restored',()=>js(`!document.querySelector('[data-motion-fullscreen-surface]') && document.querySelector('${editor}')===window.testPanel`));
  const files = '[data-session-topbar-actions] button[aria-label="文件"]';
  await click(files);
  await wait('files replace preview',()=>js(`!document.querySelector('${editor}') && document.querySelector('${files}')?.getAttribute('aria-pressed')==='true'`));
  await click('button[aria-label="全屏显示"]');
  await wait('files overlay',()=>js(`!!document.querySelector('[data-files-fullscreen-surface]')`));
  assert.equal(await rect('data-files-fullscreen-surface'),motionRect);
  await click(preview);
  await opened();
  await wait('preview replaces files',()=>js(`!document.querySelector('[data-files-fullscreen-surface]') && document.querySelector('${files}')?.getAttribute('aria-pressed')==='false'`));
  await click(preview);
  await wait('preview toolbar closes preview',()=>js(`!document.querySelector('${editor}')`));
  await click(preview);
  await opened();
  await js(`window.testPanel=${stage}.closest('${editor}');true`);
  const project=JSON.parse(readFileSync(join(folder,'motion.json'),'utf8'));
  assert.ok(embedded,'no embedded motion endpoint');
  const composer=`[data-session-surface-id] [contenteditable="true"]`;
  const ready=()=>js(`document.body.innerText.includes('MotionTest')&&!!document.querySelector('${composer}')`);
  for(let i=0;i<20&&!await ready();i++)await delay(200);
  let saved;
  if(await ready()){
    log('chat: MotionTest');
    await js(`document.querySelector('${composer}').focus()`);
    await web.insertText(promptText);
    await wait('composer input',()=>js(`document.querySelector('${composer}').textContent.includes('${promptText}')`));
    for(const type of ['keyDown','keyUp'])web.sendInputEvent({type,keyCode:'Enter'});
    await wait('agent tool result',()=>js(`document.body.innerText.includes('Motion test complete')`),25000);
    saved=JSON.parse(readFileSync(join(folder,'motion.json'),'utf8'));
  }else{
    log(await js(`JSON.stringify({modelVisible:document.body.innerText.includes('MotionTest'),composer:!!document.querySelector('${composer}'),providerRequired:document.body.innerText.includes('连接模型服务商')})`));
    log('MotionTest unavailable; plugin fallback');
    process.env.JUGGLEWORK_SERVER_URL=embedded;
    process.env.JUGGLEWORK_SERVER_TOKEN=process.env.MOTION_FIXTURE_CLIENT;
    const {JuggleWorkExtensionsPreview}=await import('../../server/dist/opencode-plugins/jugglework-extensions-preview.js');
    const context={directory:folder};
    const {tool}=await JuggleWorkExtensionsPreview(context);
    const current=JSON.parse(await tool.jugglework_motion_read.execute({},context));
    assert.equal(current.id,project.id);
    saved=JSON.parse(await tool[editName].execute({projectId:current.id,revision:current.revision,sceneId:current.scenes[0].id,title:'After'},context));
    assert.ok(edited);
    log(`${editName} HTTP success`);
  }
  assert.equal(saved.revision,project.revision+1);
  const time=Date.now();
  await wait('auto sync',()=>js(`${stage}?.innerText==='After' && ${stage}.closest('${editor}')===window.testPanel && document.body.innerText.includes('已同步工程修改')`));
  log(`revision ${saved.revision} in ${Date.now()-time}ms`);
  await click('button','导出 MP4');
  let name;
  await wait('exported',async()=>name=await js(`document.body.innerText.match(/artifacts\\/motion-r${saved.revision}-[a-f0-9-]+\\.mp4/)?.[0]`),45000);
  const file=join(folder,name);
  const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height,nb_frames','-of','json',file])).streams[0];
  assert.ok(probe.nb_frames>0 && probe.height===720);
  execFileSync('ffmpeg',['-v','error','-xerror','-i',file,'-map','0:v:0','-f','null','-'],{timeout:15000});
  log(`PASS ${name} ${statSync(file).size} bytes ${JSON.stringify(probe)}`);
}
if(process.versions.electron){
  const electron=await import('electron');
  desktop(electron).then(()=>electron.app.exit(0),e=>{log(e.stack);electron.app.exit(1);});
}else {
  assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--reference'),
    'Usage: node apps/desktop/scripts/motion-desktop-e2e.mjs [--reference]');
  await launch(process.argv[2]==='--reference');
}
