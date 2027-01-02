import {resolve,join} from "node:path";
import {strict as assert} from "node:assert";
const bundle=process.argv[2];
const res=bundle?resolve(bundle,"Contents/Resources"):resolve(import.meta.dirname,"../../../../tmp/screen-assistant-p4");
const dir=bundle&&process.versions.electron?join(res,"app.asar/electron/screen-assistant"):resolve(import.meta.dirname,"../../electron/screen-assistant");
async function test(){
  const {createVisionSession}=await import(join(dir,"vision.mjs"));
  const {modelPlan,recoveryPlan}=await import(join(dir,"model-planner.mjs"));
  const {applicationDirectory}=await import(join(dir,"app-directory.mjs"));
  const directory=applicationDirectory(["com.apple.ActivityMonitor","com.apple.iCal","com.apple.Dictionary"].map((bundle,i)=>({key:"local-00000000-aaaa-aaaa-aaaa-00000000000"+i,bundle,labels:[]})));
  const installed=["calculator","clock","fonts","finder","editor",...directory.names.keys()];
  const model=createVisionSession(join(res,"vision"));
  const signal=AbortSignal.timeout(75000);
  let failures=0;
  const generate=async(...args)=>{
    const result=await model.structured(...args);
    console.log("model",JSON.stringify(result));
    return result;
  };
  try {
    for(const [text,expected] of [
      ["先算七加八，再把结果写到文本编辑，如果已有内容就跳过，最后打开秒表","calculate,axDraft,tab"],
      ["先算七加八，再把结果写到文本编辑，最后打开秒表","calculate,axDraft,tab"],
      ["把访达切到列表视图，再看内存，最后算七加八","axView,axPanel,calculate"],
      ["在词典里聚焦搜索框，然后打开秒表","axFocus,tab"],
      ["先看内存，再打开秒表，最后算七加八","axPanel,tab,calculate"],
      ["打开秒表再看内存最后算七加八","tab,axPanel,calculate"],
      ["把词典放到左边再把日历放到右边","axPlace,axPlace"],
      ["把时钟窗口居中然后打开秒表再算七加八","axPlace,tab,calculate"],
      ["把访达放到左边然后把文本编辑放到右边","axPlace,axPlace"],
      ["把词典移到左边然后滚动到底部","axPlace,axScroll"],
      ["在活动监视器里搜索测试","axSearch"],
      ["我想看记录跑步用时的工具顺便算七加八","tab,calculate"],
      ["打开秒表顺便算七加八","tab,calculate"],
      ["帮我看看秒表，顺便算一下七加八是多少","tab,calculate"],
      ["算三加二之前先看一下活动监视器的内存","axPanel,calculate"],
      ["请把日历切换到月视图然后去看看秒表","axPanel,tab"],
      ["先算出七加八，再把结果乘以五","calculate,calculate"],
      ["用词典查春天然后算七加八","axSearch,calculate"],
    ]) {
      const begin=performance.now();
      const out=await modelPlan({text,directory,installed,generate,signal,robust:true,adaptive:true});
      const actions=out?.steps.filter(s=>s.action!=="open").map(s=>s.action).join(",");
      console.log({text,planner:out?.planner,actions,ms:Math.round(performance.now()-begin)});
      if (text.includes("跑步") && out?.steps[1]?.argument!=="stopwatch") failures++;
      if (out?.planner!=="model"||actions!==expected) failures++;
    }
    const {decideNext}=await import(join(dir,"adaptive-task.mjs"));
    for (const action of ["axView","axPlace","axPanel","axSearch","axDraft","axType","axClick","axFocus","axScroll","tab"]) {
    for(const state of (action==="axDraft"?["ready","optionalOccupied"]:["axSearch","axType"].includes(action)?["ready"]:["ready","satisfied"])) {
      const method=await decideNext({state,action,visual:["tab","axFocus","axClick","axSearch"].includes(action),
        remaining:action==="axView"?["open","axPanel","open","tab"]:["open","calculate"],generate,signal});
      console.log({action,state,method});
      if (state==="ready"?!["native","vision"].includes(method):method!=="skip") failures++;
    }
    }
    for(const failure of ["no_match","stale_snapshot"]){
      const method=await recoveryPlan({failure,action:"tab",remaining:["open","calculate"],generate,signal});
      if(!method) failures++;
      console.log({failure,method});
    }
    assert.equal(failures,0);
  } finally {model.reset();}
}
if (process.versions.electron) {
  const {app}=await import("electron");
  app.dock.hide();
  app.whenReady().then(test).then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
} else await test();
