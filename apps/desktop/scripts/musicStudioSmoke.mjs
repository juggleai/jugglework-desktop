// Run with Electron, not node:test. Isolated local renderer; no provider credentials.
import { app, BrowserWindow } from "electron";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { createMusicDevCatalog } from "./musicDevCatalog.mjs";
import { musicVersion } from "../electron/juggle3DDeclaration.mjs";
import { readWorkshopModule } from "../electron/juggle3DPlugin.mjs";

const brief = "写一首关于雾港密笺的女声歌曲，风格：暮色民谣，120 BPM";

async function checkChatProject(win, file, run) {
  const open = () => win.loadFile(file, { query: { session: "song" } });
  const preview = () => run(`
    await wait(()=>document.querySelector('.jmp-play:not(:disabled)'));
    const tracks=Array.from(document.querySelectorAll('.jmp-options button'));
    if(tracks.length!==2 || !tracks.every((b,i)=>b.getAttribute('aria-label')==='试听 '+('AB'[i])+' · 器乐小样 #1' && b.textContent.includes('120 BPM')))
      throw Error('Expected both first-take previews at the requested tempo');
    if(document.querySelector('[role=dialog]') || !btn('小样历史 · 1') || !document.body.innerText.includes('仅器乐，无人声') || !document.body.innerText.includes('尚未选择成品'))
      throw Error('Expected one instrumental take without confirmation or a final selection');
    if(!document.querySelector('.jmp-time').textContent.endsWith(' / 0:16')) throw Error('Wrong preview duration');
    return document.querySelector('.jmp-wave path').getAttribute('d');
  `);
  const checkLyrics = (verse, chorus) => run(`
    await wait(()=>document.querySelector('textarea[aria-label="主歌 1"]')?.value===${JSON.stringify(verse)}
      && document.querySelector('textarea[aria-label="副歌 2"]')?.value===${JSON.stringify(chorus)}
      && document.body.innerText.includes('本地已保存'));
  `);
  await open();
  const wave = await preview();
  assert.ok(wave, "first take has a waveform");
  await run(`
    if(document.querySelectorAll('[data-music-skill]').length!==11 || !document.querySelector('[data-music-skill="vocal-director"][data-used="true"]'))
      throw Error('Missing signed skill inventory or initial routing');
    await window.review();
    await wait(()=>document.querySelector('[data-music-skill="music-reviewer"][data-used="true"]'));
    if(btn('歌曲灵感')?.getAttribute('aria-pressed')!=='true' || document.querySelector('.jm textarea').value!==${JSON.stringify(brief)})
      throw Error('First message missing from song idea');
    document.querySelector('.jmp-play').click();
    await wait(()=>document.querySelector('.jmp-wave input')?.valueAsNumber>10);
    await window.edit('把副歌改成：潮汐暗号',{text:'潮汐暗号'});
  `);
  await checkLyrics("", "潮汐暗号");
  await run(`await wait(()=>document.querySelector('[data-music-skill="music-revision"][data-used="true"]') && document.querySelector('[data-music-skill="lyrics-writer"][data-used="true"]'))`);
  await run(`await window.edit('把第一段改成：远山来信',{text:'远山来信'})`);
  await checkLyrics("远山来信", "潮汐暗号");
  await run(`await window.edit('速度改成 96 BPM',{bpm:96})`);
  const checkTempo = () => run(`
    await wait(()=>document.querySelector('.jm input[type=range][min="70"]')?.valueAsNumber===96
      && document.body.innerText.includes('试听仍为 120 BPM') && document.body.innerText.includes('本地已保存'));
    window.checkPrivacy();
  `);
  await checkTempo();
  assert.ok(await preview() === wave, "draft edits must keep the original preview");
  await open();
  await checkLyrics("远山来信", "潮汐暗号");
  await checkTempo();
  assert.ok(await preview() === wave, "reload must restore the same take");
  await run(`await press('歌曲灵感');await wait(()=>document.querySelector('.jm textarea')?.value===${JSON.stringify(brief)})`);
}

async function smoke(root) {
  const store = new Map();
  const dev = await createMusicDevCatalog(root, `${process.platform}-${process.arch}`, {
    isEncryptionAvailable: () => true,
    encryptString(key) { store.set("ephemeral", key); return Buffer.from("ephemeral"); },
    decryptString: ref => store.get(ref.toString()),
  });
  const catalog = dev.overlay({ list: async () => ({ entries: [] }) });
  await catalog.install(dev.id, musicVersion, () => true);
  const module = await readWorkshopModule(dev.options, dev.id, musicVersion, "studio.mjs");
  await writeFile(join(root, "studio.mjs"), module);
  const dir = fileURLToPath(new URL("../../app/", import.meta.url));
  const harness = buildSync({ absWorkingDir: dir, platform: "browser", bundle: true, write: false, jsx: "automatic",
    tsconfig: join(dir, "tsconfig.json"), define: { "process.env.NODE_ENV": '"production"' },
    stdin: { resolveDir: dir, loader: "tsx", contents: `
      import * as React from 'react'; import * as jsx from 'react/jsx-runtime';
      import { createRoot } from 'react-dom/client'; import * as dialog from './src/components/ui/dialog';
      import * as entry from ${JSON.stringify(join(root, "studio.mjs"))};
      const api=entry.activate({react:React,'react/jsx-runtime':jsx,'@/components/ui/dialog':dialog,'@/i18n':{currentLocale:()=> 'zh'}});
      const root=createRoot(document.querySelector('#root'));
      const css=document.createElement('style'); css.textContent=entry.styles;document.head.append(css);
      const session=new URLSearchParams(location.search).get('session') || 'chat';
      const mount=card=>root.render(<api.Studio workspaceId="ws" sessionId={session} projectScope={JSON.stringify(['ws',card.id])}/>);
      const library=()=>api.projects(api.snapshot('ws'));
      const lib=library(), current=lib.projects.find(x=>x.id===lib.sessions[session]);
      window.checkPrivacy=(...messages)=>{
        const exposed=JSON.stringify([api.snapshot('ws'),localStorage,api.chatProject.instruction,...messages]);
        if(/雾港密笺|暮色民谣|潮汐暗号|远山来信/.test(exposed)) throw Error('Private music text leaked into metadata or chat');
      };
      if(current) mount(current);
      else if(session==='plain') {
        const job=api.chatProject.prepareSong('写一首关于夜班的歌').start('ws',session);
        mount(job.card);
        window.finishText=()=>{
          const signal=new AbortController().signal;
          const candidates=job.fromText('**《灯塔轮班》**\\n### Verse 1\\n一把钥匙传给我\\n另一把放在窗边\\n【副歌】\\n换我等你回航\\n换我点亮海面\\n演唱建议：轻声',signal);
          if(candidates.length!==1 || !candidates[0].automatic || candidates[0].importLyrics(signal)!==2) throw Error('Plain text import failed');
        };
      } else if(session==='whole') {
        const plan=api.chatProject.prepareSong('写一首关于毕业季的歌，90 BPM');
        if(!plan.instruction.includes('十三辙') || !plan.instruction.includes('writeSong')) throw Error('Missing songwriting skill');
        const job=plan.start('ws',session);mount(job.card);
        window.finishSong=()=>job.apply({op:'writeSong',title:'回程票',scores:[16,17,18,19,17],parts:[
          {kind:'verse',text:'铅笔在课桌滚了半圈'}, {kind:'prechorus',text:'下课铃响了'}, {kind:'chorus',text:'把回程票留给夏天'},
          {kind:'bridge',text:'校门外换了车站'}, {kind:'chorus',text:'把回程票留给夏天'}]},new AbortController().signal);
      } else if(session==='song') {
        const instruction=api.chatProject.creationInstruction(${JSON.stringify(brief)});
        if(!instruction.includes('【music-producer】') || !instruction.includes('【lyrics-writer】') || instruction.includes('【instrumental-composer】')) throw Error('Wrong skill routing');
        window.checkPrivacy(instruction);
        const card=api.chatProject.create('ws',session,${JSON.stringify(brief)});
        window.checkPrivacy(card);
        mount(card);
      } else root.render(<api.ProjectPicker workspace="ws" session={session} open={mount} close={()=>{}} />);
      window.review=async()=>{
        const review=api.chatProject.prepare('ws',session,library().sessions[session],'请点评我的歌曲结构');
        if(!review.readOnly || !review.instruction.includes('【music-reviewer】')) throw Error('Missing read-only review');
        window.checkPrivacy(review.instruction);
        review.admitted();
        await review.apply({op:'edit',bpm:73},new AbortController().signal).then(()=>{throw Error('Review modified project')},e=>{if(e.message!=='read_only')throw e});
      };
      window.edit=async(request,patch)=>{
        const turn=api.chatProject.prepare('ws',session,library().sessions[session],request);
        turn.admitted();
        window.checkPrivacy(turn.instruction);
        const result=await turn.apply({op:'edit',...patch},new AbortController().signal);
        window.checkPrivacy(result);
      };
    ` },
  });
  await writeFile(join(root, "app.js"), harness.outputFiles[0].contents);
  await writeFile(join(root, "index.html"), '<meta charset="utf-8"><div id="root"></div><script src="app.js"></script>');
  const win = new BrowserWindow({ show: false, width: 410, height: 900, webPreferences: {
    partition: "music-check", sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  const wc = win.webContents, external = [], errors = [];
  wc.setAudioMuted(true);
  wc.session.webRequest.onBeforeRequest((d, cb) => {
    const cancel = !/^(file:|blob:)/.test(d.url);
    if (cancel) external.push(d.url);
    cb({ cancel });
  });
  wc.on("console-message", ({ level, message }) => { if (level === "error") errors.push(message); });
  const file = join(root, "index.html"), out = join(root, "result.wav");
  const run = expression => wc.executeJavaScript(`(async()=>{
    const btn=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes(text));
    const wait=async fn=>{for(let i=0;i<160;i++){if(fn())return fn();await new Promise(r=>setTimeout(r,40))}throw Error('Timeout: '+fn+' '+document.body.innerText.slice(0,400))};
    const press=async text=>(await wait(()=>btn(text)&&!btn(text).disabled&&btn(text))).click();
    ${expression}
  })()`, true);
  try {
    await win.loadFile(file);
    await run(`await press('创建并打开');await wait(()=>document.querySelector('.jm'));await window.edit('set tempo',{bpm:100});await wait(()=>document.body.innerText.includes('100 BPM'));
      window.writeLine=value=>{const t=document.querySelector('.jm textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,value);t.dispatchEvent(new Event('input',{bubbles:true}))};
      window.writeLine('第一版歌词');await press('制作本地小样');await press('确认制作');await wait(()=>document.body.innerText.includes('#1'));await wait(()=>document.querySelector('.jmp-play:not(:disabled)'));document.querySelector('.jmp-play').click();await wait(()=>document.querySelector('.jmp-wave input')?.valueAsNumber>10);await press('选 A 为成品');await press('拨弦鼓组');window.writeLine('修改后');await wait(()=>document.body.innerText.includes('本地已保存'));`);
    const downloaded = new Promise(resolve => wc.session.once("will-download", (_, item) => {
      item.setSavePath(out); item.once("done", (_, state) => resolve(state));
    }));
    await run(`await press('导出 A WAV')`);
    assert.equal(await Promise.race([downloaded, new Promise(resolve => setTimeout(resolve, 5000))]), "completed");
    const data = await readFile(out);
    assert.equal(data.toString("ascii", 0, 4), "RIFF");
    assert.equal(data.length, 44 + 24000 * 4 * 19.2);
    const lyrics = join(root, "lyrics.txt");
    const saved = new Promise(resolve => wc.session.once("will-download", (_, item) => {
      item.setSavePath(lyrics); item.once("done", (_, state) => resolve(state));
    }));
    await run(`await press('另存成品对应的歌词');await press('下载歌词')`);
    assert.equal(await Promise.race([saved, new Promise(resolve => setTimeout(resolve, 5000))]), "completed");
    assert.equal(await readFile(lyrics, "utf8"), "[主歌]\n第一版歌词\n\n[副歌]\n");
    await win.loadFile(file);
    await run(`await wait(()=>document.body.innerText.includes('100 BPM')&&document.body.innerText.includes('成品 A'));`);
    await checkChatProject(win, file, run);
    const whole = () => win.loadFile(file, {query:{session:'whole'}});
    const checkWhole = () => run(`await wait(()=>document.querySelector('[aria-label="作品标题"]')?.value==='回程票' && btn('自填歌词')?.getAttribute('aria-pressed')==='true'
      && document.querySelector('[aria-label="预副歌 2"]')?.value==='下课铃响了' && document.querySelector('[aria-label="副歌 5"]')?.value==='把回程票留给夏天'
      && document.body.innerText.includes('87/100') && document.body.innerText.includes('本地已保存'));
      if(JSON.stringify(localStorage).includes('回程票'))throw Error('Private title or lyric in index');`);
    await whole();
    await run(`await wait(()=>btn('歌曲灵感')?.getAttribute('aria-pressed')==='true');window.finishSong()`);
    await checkWhole();
    await run(`await press('撤销');await wait(()=>!document.body.innerText.includes('87/100') && document.querySelector('[aria-label="作品标题"]').value==='');await press('重做')`);
    await checkWhole();await whole();await checkWhole();
    const plain = () => win.loadFile(file, {query:{session:'plain'}});
    const checkPlain = () => run(`await wait(()=>document.querySelector('[aria-label="作品标题"]')?.value==='灯塔轮班'
      && document.querySelector('[aria-label="副歌 2"]')?.value==='换我等你回航\\n换我点亮海面' && document.body.innerText.includes('本地已保存'));
      if(document.body.innerText.includes('/100') || JSON.stringify(localStorage).includes('灯塔轮班'))throw Error('Unexpected score or public lyrics');`);
    await plain(); await run(`await wait(()=>btn('歌曲灵感')?.getAttribute('aria-pressed')==='true');window.finishText()`);
    await checkPlain(); await plain(); await checkPlain();
    assert.deepEqual(external, []); assert.deepEqual(errors, []);
    console.log("PASS signed package, tool and text song import, optional score, undo/redo, picker, edit, A/B, WAV + original lyrics downloads, first-message preview, automatic section edits, privacy, reload, no external requests");
  } finally { win.destroy(); }
}

async function main() {
  await app.whenReady();
  const root = await mkdtemp(join(tmpdir(), "music-smoke-"));
  try {
    await smoke(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
