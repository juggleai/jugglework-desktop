import { expect, test } from 'bun:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDesign, applyInput, type DesignHistory } from './design-apply.js';
import { reviseInput } from './design-plan.js';
import { designApplyArgs, getDesign } from './designs.js';
import type { WorkspaceInfo } from './types.js';

const highlights = ['灵感','效率'].map(text => ({field:'title', text, color:'#ff0000'}));
test('native highlights restrict fields, literal text, colors and count', () => {
  for (const invalid of [{field:'logo'}, {text:'  '}, {text:'a'.repeat(129)}, {color:'red'}, {color:undefined}, {bold:'false'}, {html:'x'}]) {
    expect(designApplyArgs.safeParse({changes:{highlights:[{...highlights[0],...invalid}]}}).success).toBe(false);
  }
  expect(designApplyArgs.safeParse({changes:{highlights:Array(33).fill(highlights[0])}}).success).toBe(false);
});

test('native highlight revisions preserve page data and remain valid revise inputs', async () => {
  const path = await mkdtemp(join(await realpath(tmpdir()),'highlight-'));
  const workspace = {path,id:'ws'} as WorkspaceInfo;
  const id = crypto.randomUUID(), sessionID = 'ses_a';
  function apply(revision:number, changes:object) {
    const header = {id,revision,index:0,mode:revision ? 'revise':'create'};
    const history = [
      {info:{role:'user',id:'u',sessionID},parts:[{type:'text',synthetic:true,sessionID,messageID:'u',text:`[jugglework:design:v1]\n${JSON.stringify(header)}`}]},
      {info:{role:'assistant',id:'a',parentID:'u',sessionID},parts:[{type:'tool',sessionID,messageID:'a',tool:'jugglework_design_apply',state:{status:'running',input:{changes}}}]},
    ] as unknown as DesignHistory;
    return applyDesign(workspace,applyInput.parse({sessionId:sessionID,messageId:'a',changes}),history,new AbortController().signal);
  }
  try {
    const copy = {title:'灵\n感与效率',subtitle:'原文',accent:'#112233',positions:{title:{x:20,y:80}}};
    await apply(0,copy);
    await expect(apply(1,{highlights:[{field:'detail',text:'效率',color:'#ff0000'}]})).rejects.toThrow();
    await apply(1,{highlights});
    await apply(2,{detail:'详情'});
    const {image,logo,...page} = (await getDesign(workspace,sessionID,id)).project!;
    expect(page).toMatchObject({...copy,highlights,detail:'详情'});
    expect(reviseInput.safeParse({sessionId:sessionID,model:{providerID:'p',modelID:'m'},instruction:'放大标题',notes:[],page}).success).toBe(true);
    await apply(3,{highlights:[],detail:'AI 智能工作台 · 让灵感与效率一同升起'});
    expect((await getDesign(workspace,sessionID,id)).project?.highlights).toEqual([]);
    const words=highlights.map(item=>({...item,field:'detail' as const}));
    await apply(4,{highlights:words});
    expect((await getDesign(workspace,sessionID,id)).project).toMatchObject({detail:'AI 智能工作台 · 让灵感与效率一同升起',highlights:words});
    const purple=words.map(word=>({...word,color:'#9333EA'}));
    await apply(5,{highlights:purple});
    expect((await getDesign(workspace,sessionID,id)).project).toMatchObject({detail:'AI 智能工作台 · 让灵感与效率一同升起',highlights:purple});
    const readHighlights = async () => (await getDesign(workspace,sessionID,id)).project?.highlights;
    const inspiration = {field:'detail',text:'灵感'} as const;
    await apply(6,{highlights:[{...inspiration,bold:true}]});
    expect(await readHighlights()).toEqual([{...purple[0],bold:true},purple[1]]);
    const green = {...inspiration,color:'#00AA66'};
    const titleWord = {field:'title',text:'效率',bold:true} as const;
    await apply(7,{highlights:[green,titleWord]});
    expect(await readHighlights()).toEqual([{...green,bold:true},purple[1],titleWord]);
    await apply(8,{highlights:[{...inspiration,bold:false}]});
    expect(await readHighlights()).toEqual([{...green,bold:false},purple[1],titleWord]);

    const more = Array.from({length:30},(_,i)=>({field:'subtitle',text:`词${i}`,bold:true}));
    await apply(9,{subtitle:more.map(item=>item.text).join(' '),highlights:more.slice(0,29)});
    await expect(apply(10,{highlights:more.slice(29)})).rejects.toThrow('32');
    await apply(10,{highlights:[{...titleWord,bold:false}]});
    expect(await readHighlights()).toHaveLength(32);
  } finally { await rm(path,{recursive:true,force:true}); }
});
