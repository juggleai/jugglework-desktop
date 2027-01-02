// @ts-ignore -- tests run in Bun
import { expect, test } from "bun:test";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Studio } from "./studio";
import { chatProject, dispose, editor } from "./project";
import { expireAuditions, keyOf, request, type AudioClient, type Job } from "./media";
import type { Model } from "./form";

test("创作面板：对话修改需确认生成，选择 B 后保存并带入配音", async()=>{
  const flag=Reflect.get(globalThis,"IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis,"IS_REACT_ACT_ENVIRONMENT",true);
  let ui:ReactTestRenderer|undefined;
  const project=chatProject.create("workspace","session","");
  const model:Model={ref:{providerID:"local",modelID:"demo"},protocol:"voxcpm2-design",formats:["wav"],
    modes:["voice-design","text-to-speech"],maxCandidates:3,canSave:true};
  const jobs:Job[]=[];
  const saves:Record<string,unknown>[]=[];
  const audio:AudioClient={
    models:async mode=>({models:model.modes.includes(mode)?[model]:[]}),
    voices:async()=>({items:saves.length?[{voiceRef:"saved",source:"designed",name:"测试音色"}]:[]}),assets:async()=>({items:[]}),jobs:async()=>({items:[...jobs]}),
    job:async()=>({job:jobs[0]}),cancel:async()=>({job:jobs[0]}),
    audition:async()=>new ArrayBuffer(0),preview:async()=>new ArrayBuffer(0),
    generate:async body=>{
      expect(body.mode).toBe("voice-design");expect(body.candidateCount).toBe(2);
      const job:Job={jobId:"job",mode:"voice-design",model:model.ref,createdAt:1,clientRequestId:String(body.clientRequestId),
        status:"preview_ready",expiresAt:Date.now()+900000,candidates:["a","b"].map(candidateId=>({candidateId,status:"ready"}))};
      jobs.push(job);return {job};
    },
    saveVoice:async body=>{saves.push(body);jobs[0]={...jobs[0],status:"succeeded"};return {voiceRef:"saved",model:model.ref};},
    discardAudition:async()=>{},removeVoice:async()=>{},
  };
  try{
    const player={pause(){},load(){},removeAttribute(){}};
    await act(async()=>{ui=create(<Studio workspaceId="workspace" sessionId="session" projectScope={JSON.stringify(["workspace",project.id])} full={{client:{audio}}}/>,{
      createNodeMock:el=>el.type==="audio"?{...player}:null,
    });});
    const store=editor("workspace","session",project.id);
    const tabs=ui!.root.findByType("header").findAllByType("button");
    for(const i of [1,2,0]){
      await act(async()=>{tabs[i].props.onClick();});
      await act(async()=>{chatProject.prepare("workspace","session",project.id,"查看当前参数");});
    }
    expect(store.get().draft.modelKey).toBe(keyOf(model.ref));
    expect(store.get().versions).toHaveLength(0);
    const share=()=>ui!.root.findByProps({type:"checkbox"});
    await act(async()=>{
      ui!.root.findByProps({"aria-label":"配音文案"}).props.onChange({target:{value:"原配音正文"}});
      ui!.root.findByProps({"aria-label":"语速"}).props.onChange({target:{valueAsNumber:0.8}});
      share().props.onChange({target:{checked:true}});
    });
    await act(async()=>{
      const turn=chatProject.prepare("workspace","session",project.id,"设计温暖的声音并生成两个候选试听");
      expect(turn.instruction).toContain("原配音正文");
      expect(turn.instruction).toContain('"speed":0.8');
      await turn.apply({op:"edit",mode:"voice-design",patch:{description:"温暖",sampleText:"早上好",candidateCount:2},submit:"preview"},new AbortController().signal);
    });
    expect(jobs).toHaveLength(0);
    expect(share().props.checked).toBe(false);
    await act(async()=>{
      expect(chatProject.prepare("workspace","session",project.id,"看看参数").instruction).not.toMatch(/原配音正文|早上好|温暖/);
    });
    expect(ui!.root.findAllByProps({role:"status"}).some(node=>node.children.join("").includes("对话已准备好"))).toBe(true);
    expect(store.get().versions).toHaveLength(2);
    const button=(name:string)=>ui!.root.findAllByType("button").find(b=>b.children.join("").includes(name))!;
    expect(button("生成 2 个候选").props.disabled).toBe(false);
    await act(async()=>{button("生成 2 个候选").props.onClick();});
    expect(jobs).toHaveLength(1);
    expect(store.get().versions.at(-1)?.requestId).toBe(jobs[0].clientRequestId);
    await act(async()=>{ui!.root.findAllByProps({name:"candidate"})[1].props.onChange();});
    await act(async()=>{ui!.root.findByProps({"aria-label":"候选 A"}).props.onPlay({currentTarget:player});});
    expect(store.get().selectedCandidateId).toBe("b");
    await act(async()=>{ui!.root.findByProps({"aria-label":"音色名称"}).props.onChange({target:{value:"测试音色"}});});
    await act(async()=>{button("保存音色").props.onClick();});
    expect(saves[0].candidateId).toBe("b");
    expect(ui!.root.findAllByType("audio")).toHaveLength(0);
    await act(async()=>{button("用此音色配音").props.onClick();});
    expect(store.get().draft.voiceRef).toBe("saved");
    expect(store.get().draft.mode).toBe("text-to-speech");
    expect(store.get().draft.text).toBe("原配音正文");
    expect(button("生成配音").props.disabled).toBe(false);
    expect(jobs).toHaveLength(1);
  }finally{
    await act(()=>ui?.unmount());dispose();
    if(flag===undefined)Reflect.deleteProperty(globalThis,"IS_REACT_ACT_ENVIRONMENT");
    else Reflect.set(globalThis,"IS_REACT_ACT_ENVIRONMENT",flag);
  }
});

test("三种请求按模式隔离，样本不能跨模型，私有试听到期即失效",()=>{
  const model:Model={ref:{providerID:"mock",modelID:"local"},protocol:"voicebox-native",formats:["wav"],
    modes:["voice-design","voice-clone","text-to-speech"]};
  const modelKey=keyOf(model.ref);
  const sample={modelKey,mime:"audio/wav",base64:"AAAA",fileName:"private.wav",duration:5,bytes:new ArrayBuffer(3)};
  const common={model:model.ref,clientRequestId:"req",language:"zh"};
  const draft={modelKey,text:"配音正文",sampleText:"试听用句",description:"声音描述",language:"zh",candidateCount:2,voiceRef:"voice",format:"wav",speed:1};
  const clone={...draft,mode:"voice-clone" as const};
  expect(request(clone,model,"req",sample,"录音原文")).toEqual({...common,mode:"voice-clone",sampleText:"试听用句",sample:{mime:"audio/wav",base64:"AAAA"},referenceText:"录音原文"});
  expect(()=>request(clone,model,"req",{...sample,modelKey:"other"},"录音原文")).toThrow("missing_sample");
  for (const protocol of ['minimax-speech','bailian-cosyvoice']) {
    expect(request(clone,{...model,protocol},"req",sample,"不应发送")).toEqual({...common,mode:"voice-clone",sampleText:"试听用句",sample:{mime:"audio/wav",base64:"AAAA"}});
  }
  expect(request({...draft,mode:"voice-design"},model,"req",sample,"录音原文")).toEqual({...common,mode:"voice-design",sampleText:"试听用句",description:"声音描述",candidateCount:2});
  expect(request({...draft,mode:"text-to-speech"},model,"req",sample,"录音原文")).toEqual({...common,mode:"text-to-speech",text:"配音正文",voiceRef:"voice",speed:1,format:"wav"});
  const job:Job={...common,jobId:"j",mode:"voice-design",createdAt:1,status:"preview_ready",expiresAt:30};
  expect(expireAuditions([job],29)[0].status).toBe("preview_ready");
  expect(expireAuditions([job,{...job,expiresAt:undefined},{...job,status:"succeeded"}],30).map(j=>j.status)).toEqual(["expired","expired","succeeded"]);
});
