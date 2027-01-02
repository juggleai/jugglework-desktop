// Local diagnostics only. Do not infer spoken words or answers from an action name.
import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
const s=JSON.parse(readFileSync(process.argv[2]??join(homedir(),"Library/Application Support/com.juggleai.jugglework.p10/p10-status.json"),"utf8"));
if(s.build!=="P10"||!Array.isArray(s.events)) throw Error("P10 log required");
const start=s.events.findLastIndex(e=>e.crossActive===true);
const events=start<0?[]:s.events.slice(start);
const timeline=[];
let app="",window=0,action,visual=0,verified=0,unmatched=0,confirmations=0,interruptions=0;
for(const e of events){
  const record=(kind,fields={})=>timeline.push({at:e.at,kind,...fields});
  if(e.target!==undefined) app=e.target.startsWith("local-")?"local":e.target;
  if(e.phase==="confirming") confirmations++;
  if(e.outcome==="unmatched") unmatched++;
  if(e.outcome==="interrupted"&&timeline.at(-1)?.kind!=="interrupted"){interruptions++;record("interrupted");}
  if(e.binding==="switching"||e.binding==="waiting"){window=0;action=undefined;}
  if(e.outcome==="contextVerified")record("contextVerified");
  if(e.binding==="ready"){window=e.boundWindow;record("bound",{app,window,ms:e.switchMs});}
  if(e.appAction)action=e.appAction;
  if(action&&["verified","unchanged"].includes(e.outcome)){
    record(action,{app,window,outcome:e.outcome,ms:e.appMs});action=undefined;
  }
  if(e.batch==="running"){visual=0;verified=0;}
  if(e.visualCheck)visual++;
  if(e.verifiedKeys)verified=e.verifiedKeys;
  if(e.batch==="completed")record("calculation",{window,verified,visual,ms:e.batchMs});
  if(e.result==="answer")record("answer",{app,window});
  if(e.sequenceState==="blocked"||e.outcome==="switchFailed")record("blocked",{app,window});
  if(e.voiceStop)record("voiceStop");
  if(e.binding==="released")record("release");
}
console.log(JSON.stringify({source:"local P10 status events",sessionStart:events[0]?.at??null,
  permissions:{accessibility:s.ax,screen:s.screen,microphone:s.microphone},
  released:start>=0&&s.phase==="idle"&&!s.recording&&!s.vision&&!s.continuous&&!s.crossActive&&s.binding==="released"&&s.boundWindow===0,
  unmatched,interruptions,confirmations,timeline,
  limitation:"No spoken words, field values, exact labels, or answer text in this audit."},null,2));
