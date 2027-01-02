// Explicit macOS test. Changes Activity Monitor and Clock tabs; does not
// request microphone or recording access. Run on an idle test desktop.
import {app} from "electron";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";

app.dock.hide();
async function run() {
  await app.whenReady();
  const res=resolve(process.argv[2],"Contents/Resources");
  const dir=process.argv.includes("--src")?resolve(import.meta.dirname,"../../electron/screen-assistant"):join(res,"app.asar/electron/screen-assistant");
  const {launchProbe}=await import(join(dir,"probe.mjs"));
  const {createVisionSession}=await import(join(dir,"vision.mjs"));
  const {applicationDirectory}=await import(join(dir,"app-directory.mjs"));
  const {modelPlan}=await import(join(dir,"model-planner.mjs"));
  const {decideNext}=await import(join(dir,"adaptive-task.mjs"));
  const vision=createVisionSession(join(res,"vision"));
  const probe=launchProbe(join(res,"helpers/JuggleWork Computer Use.app/Contents/MacOS/ComputerUse"),()=>{},()=>{},false,true,true,true,true,true);
  try {
    const info=await probe.ready;
    console.log({host:info.permissions});
    assert.ok(info.operations);
    const catalog=await probe.catalog();
    const directory=applicationDirectory(catalog.additional);
    const installed=[...catalog.installed,...directory.names.keys()];
    const options={generate:async(...args)=>{const value=await vision.structured(...args);console.log({value});return value;},signal:AbortSignal.timeout(45000)};
    const text="把访达切到列表视图，再看内存，最后打开秒表";
    const {steps,planner}=await modelPlan({text,directory,installed,robust:true,adaptive:true,...options});
    assert.equal(planner,"model");
    assert.deepEqual(steps.filter(s=>s.action!=="open").map(s=>[s.action,s.argument]),
      [["axView","列表"],["axPanel","内存"],["tab","stopwatch"]]);
    // Optional fixture only from a known starting state. The plan restores
    // all three named views. Do not start any clock, edit a file or send keys.
    if (process.argv.includes("--prepare")) {
      for (const i of [1,3,5]) {
        const {action,argument,app}=steps[i];
        const {token}=await probe.activateApp(app);
        assert.equal((await probe.inspect(token,action,argument)).state,"satisfied");
        const {ticket}=await probe.prepare(token,action,({axPanel:"CPU",axView:"图标",tab:"timer"})[action]);
        assert.ok((await probe.commit(token,ticket)).verified);
      }
    }
    let token;
    for(const [i,{app,action,argument}] of steps.entries()) {
      if(action==="open"){
        ({token}=await probe.activateApp(app));
        continue;
      }
      assert.ok((await probe.boundFocus(token)).focused);
      const {state}=await probe.inspect(token,action,argument);
      const method=await decideNext({...options,action,state,visual:false,remaining:steps.slice(i+1).map(s=>s.action)});
      if(method==="native") {
        assert.equal(state,"ready");
        const {ticket}=await probe.prepare(token,action,argument);
        assert.ok((await probe.commit(token,ticket)).verified);
      } else {
        assert.equal(method,"skip");
        assert.equal(state,"satisfied");
      }
      const result=await probe.inspect(token,action,argument);
      assert.equal(result.state,"satisfied");
      console.log(JSON.stringify({action,argument,state,method,verified:true}));
    }
  } finally {vision.reset();probe.close();}
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
