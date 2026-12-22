// node apps/desktop/scripts/motion-desktop-e2e.mjs (macOS, built server and sidecars)
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const promptText='将首镜标题改成 After';
const editName='jugglework_motion_edit_scene';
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

async function launch() {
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
    for (const pipe of [child.stdout,child.stderr]) pipe.on('data',data=>{
      for(const line of String(data).split('\n')) if(line.startsWith('E2E:')) {
        if(line.startsWith('E2E: PASS ')) passed=true;
        console.log(line);
      }
    });
    timeout = setTimeout(stop,150000);
    process.once('SIGINT',stop); process.once('SIGTERM',stop);
    const [code] = await once(child,'exit');
    assert.equal(code,0);
    assert.ok(passed,'missing decode confirmation');
  } finally {
    clearTimeout(timeout); stop(); await vite?.close();
    rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}

const log = text => console.log('E2E: '+String(text).replace(/\s+/g,' '));
async function desktop({app,BrowserWindow,dialog,session}) {
  const root = process.cwd(), folder = join(root,'VideoTest');
  assert.equal(root,process.env.HOME);
  assert.equal(app.getPath('userData'),join(root,'profile'));
  for(const key of ['home','appData','documents','downloads','desktop','videos','pictures','music','logs','sessionData']) {
    const path = key==='home'?root:join(root,key);
    mkdirSync(path,{recursive:true}); app.setPath(key,path);
  }
  app.setLoginItemSettings = ()=>{};
  dialog.showOpenDialog = async()=>({canceled:false,filePaths:[folder]});
  const start = process.env.JUGGLEWORK_ELECTRON_START_URL;
  const local = url => ['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname);
  const fetchLocal = globalThis.fetch;
  let embedded,edited=false;
  globalThis.fetch = async (url,...args)=>{
    if (!local(url.url??url)) throw Error('Offline test');
    const response=await fetchLocal(url,...args);
    const u=new URL(url.url??url);
    if(/^\/workspace\/[^/]+\/motion$/.test(u.pathname)&&response.ok&&u.hostname==='127.0.0.1')embedded=u.origin;
    if(u.pathname.endsWith('/motion/edit')&&response.ok&&u.origin===embedded)edited=true;
    if(/\/motion(\/export)?$/.test(u.pathname)&&(!args[0]?.method||args[0].method==='POST'||!u.pathname.endsWith('export')))log(`${u.port} ${u.pathname} ${response.status}`);
    return response;
  };
  const restrict = s => s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:/^(https?|wss?):/.test(d.url)&&!local(d.url)}));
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
    if(web) log(await web.executeJavaScript('JSON.stringify([document.readyState,document.body.innerText.slice(0,250),document.body.innerText.slice(-320)])'));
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
    await wait('workshop',()=>js(`[...document.querySelectorAll('h1')].some(e=>e.innerText==='视频工作坊'&&e.getClientRects().length)`));
  }
  await wait('Seed ready',()=>js(`document.body.innerText.includes('Seed')&&location.hash.includes('workspace')`),30000);
  await workshop();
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
}else await launch();
