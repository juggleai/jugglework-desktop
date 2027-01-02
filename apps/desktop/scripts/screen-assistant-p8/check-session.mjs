// Read-only audit for the most recent continuous session. No audio or answers in the export.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const file = process.argv[2] ?? join(homedir(), "Library/Application Support/com.juggleai.jugglework.p8/p8-status.json");
const source = JSON.parse(readFileSync(file, "utf8"));
if (source.build !== "P8" || !Array.isArray(source.events)) throw Error("Expected a P8 trial log");
const start = source.events.findLastIndex(e=>e.crossActive === true);
const events = start < 0 ? [] : source.events.slice(start);
const required = ["calculation","tab","fill","clearSearch","return","followUp","answer","voiceStop","release"];
const timeline = [];
let firstWindow, target, windowId, action, index=0, visual=0, verified=0, expected=0, context=false;
let interruptions=0, unmatched=0, confirms=0, verifiedBatches=0;
const add = (event,kind,details={})=>{
  if (kind === required[index]) index++;
  timeline.push({at:event.at,kind,...details});
};
for(const e of events) {
  if (e.target !== undefined) target=e.target;
  if (e.outcome==="unmatched") unmatched++;
  if (e.phase==="confirming") confirms++;
  if (e.outcome==="interrupted") {
    if (timeline.at(-1)?.kind!=="interrupt") { interruptions++;add(e,"interrupt"); }
    action=null;context=false;windowId=0;
  }
  if (e.binding==="switching") { context=false;action=null;windowId=0; }
  if (e.outcome==="contextVerified") context=true;
  if (e.binding==="ready") {
    windowId=e.boundWindow;
    const returning=target==="calculator" && firstWindow && firstWindow===windowId && context;
    add(e,returning?"return":"bound",{target,windowId,switchMs:e.switchMs});
  }
  if (e.batchSize) expected=e.batchSize;
  if (e.batch==="running") { visual=0;verified=0; }
  if (e.visualCheck) visual++;
  if (e.verifiedKeys) verified=e.verifiedKeys;
  if (e.batch==="completed" && target==="calculator" && windowId) {
    if (verified===expected && verified>0 && visual>=verified) verifiedBatches++;
    const followUp=firstWindow===windowId && context && index===5;
    add(e,followUp?"followUp":"calculation",{windowId,verified,visual,batchMs:e.batchMs});
    if (!firstWindow) firstWindow=windowId;
  }
  if (e.appAction) action=e.appAction;
  if (e.outcome==="verified" && action && windowId) {
    if ((action==="tab" && target==="clock") || (["fill","clearSearch"].includes(action) && target==="fonts"))
      add(e,action,{windowId,ms:e.appMs});
    action=null;
  }
  if(e.result==="answer" && target==="calculator" && windowId===firstWindow) add(e,"answer");
  if(e.voiceStop) add(e,"voiceStop");
  if(e.binding==="released" && !e.boundWindow) add(e,"release");
}
const released = !source.recording && !source.vision && !source.continuous && !source.crossActive &&
  source.boundWindow === 0 && source.binding==="released" && source.phase==="idle";
console.log(JSON.stringify({
  source:"local P8 status events", sessionStarted:events[0]?.at,
  orderedMilestones:index===required.length, next:required[index] ?? null,
  released, verifiedBatches, confirmations:confirms, interruptions, unmatched, timeline,
  limitation:"Status events alone cannot establish the spoken words, exact numbers, tab or query. Confirm these independently."
},null,2));
