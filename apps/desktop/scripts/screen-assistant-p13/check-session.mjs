// Validate one real P13 task using the privacy-filtered local event stream.
// Panel and tab labels must be checked separately in their native windows.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

// The default acceptance gate requires an injected failure. --normal checks
// a separate, uninterrupted run and must never count as a recovery pass.
const normal=process.argv.includes("--normal");
const patch=process.argv.includes("--p13.1");
const profile=patch?"com.juggleai.jugglework.p13.1":"com.juggleai.jugglework.p13";
const path=process.argv.slice(2).find(x=>x!=="--p13.1"&&x!=="--normal")??join(homedir(),"Library/Application Support",profile,"p13-status.json");
const s=JSON.parse(readFileSync(path,"utf8"));
assert.equal(s.build,"P13");
const start=s.events.findLastIndex(e=>e.crossActive===true);
assert.ok(start>=0,"No session start");
const session=s.events.slice(start);
const end=session.findLastIndex(e=>e.taskStage==="completed"&&e.sequenceState==="completed");
assert.ok(end>=0,"No completed task");
const first=session.slice(0,end).findLastIndex(e=>e.final===true);
assert.ok(first>=0,"No final utterance");
const before=session.slice(0,first),turn=session.slice(first,end+1),after=session.slice(end+1);
const speech=before.findLast(e=>e.speechCheck);
assert.ok(["agreed","normalized"].includes(speech?.speechCheck));
assert.ok(before.some(e=>e.phase==="listening"),"No live listening phase");
assert.ok(s.ax&&s.screen&&s.microphone==="granted","Missing OS permissions");
assert.ok(turn.some(e=>e.taskStage==="planning"&&e.unboundStart),"Expected an unbound start");
const plan=turn.find(e=>e.planner==="model");
assert.ok(plan);
assert.equal(turn.filter(e=>e.taskStage==="planned").length,1);
assert.ok(!turn.some(e=>e.phase==="confirming"||e.interruptSource||e.sequenceState==="blocked"||e.focusCheck==="lost"));
const steps=turn.filter(e=>e.sequenceStep).map(e=>e.sequenceStep);
const switches=turn.filter(e=>e.binding==="ready");
const launches=turn.filter(e=>typeof e.cold==="boolean");
const targets=turn.filter(e=>e.target).map(e=>e.target);
assert.deepEqual(steps,[1,2,3,4,5,6]);
assert.equal(switches.length,3);
assert.equal(launches.length,3);
assert.match(targets[0],/^local-/);
assert.deepEqual(targets.slice(1),["clock","calculator"]);
const actions=turn.filter(e=>e.outcome==="preparing").map(e=>e.appAction);
assert.deepEqual(actions,["axPanel","tab"]);
assert.equal(turn.filter(e=>e.outcome==="verified").length,2);
assert.equal(turn.filter(e=>e.taskStage==="replanning").length,normal?0:1);
if (normal) assert.ok(!session.some(e=>e.drill||e.repair),"Unexpected drill or recovery");
let cursor=-1;
function next(predicate,description){
  cursor=turn.findIndex((e,i)=>i>cursor&&predicate(e));
  assert.ok(cursor>=0,description);
  return turn[cursor];
}
next(e=>e.appAction==="axPanel"&&e.outcome==="preparing","panel");
next(e=>e.outcome==="verified","panel verification");
const locate=next(e=>e.taskStage==="locating"&&e.appAction==="tab","locate");
let repair;
if (!normal) {
  next(e=>e.drill==="revoked","native snapshot revocation");
  next(e=>e.taskStage==="replanning"&&e.outcome==="stale_snapshot","expired observation");
  repair=next(e=>["observe","accessibility"].includes(e.repair),"recovery strategy");
}
next(e=>["settled","confirmed"].includes(e.focusCheck),"recheck focus");
const match=next(e=>e.taskStage==="matched","fresh match");
next(e=>e.appAction==="tab"&&e.outcome==="preparing","prepare tab");
const tab=next(e=>e.outcome==="verified","tab verification");
next(e=>e.target==="calculator","calculator");
next(e=>e.batch==="running","batch");
next(e=>e.verifiedKeys===4&&e.passed===true,"7 + 8 = 15");
const finish=next(e=>e.batch==="completed","batch completion");
assert.equal(turn.filter(e=>e.batch==="running").length,1);
assert.deepEqual(turn.filter(e=>e.verifiedKeys>0).map(e=>e.verifiedKeys),[1,2,3,4]);
const visualChecks=turn.filter(e=>e.visualCheck).map(e=>e.visualCheck);
assert.equal(visualChecks.length,4);
const resumed=after.find(e=>e.phase==="listening");
assert.ok(resumed&&after.some(e=>e.voiceStop&&e.at>resumed.at));
assert.ok(s.binding==="released"&&!s.boundWindow&&!s.recording&&!s.crossActive&&!s.vision&&!s.continuous);
console.log(JSON.stringify({
  mode:normal?"normal":"recovery-drill",statusSchema:s.build, permissions:{ax:s.ax,screen:s.screen,microphone:s.microphone},
  session:{completedPlans:session.filter(e=>e.taskStage==="completed").length,
    rejected:session.filter(e=>e.taskStage==="rejected").length,
    speechChecks:session.filter(e=>e.speechCheck).map(e=>e.speechCheck)},
  task:{finalTime:new Date(turn[0].at).toISOString(),speechCheck:speech.speechCheck,speechMs:speech.speechMs,
    finals:1,planner:plan.planner,planMs:plan.planMs,steps:steps.length,confirmations:0,
    bindings:switches.map((e,i)=>({target:i?targets[i]:"localPanel",cold:launches[i].cold,switchMs:e.switchMs})),
    panelVerified:true,diagnostic:normal?"not-run":"revoked",
    failure:normal?null:"stale_snapshot",strategy:repair?.repair??null,
    captureOverlapChecks:turn.filter(e=>e.diagnosis==="captureOverlap").length,
    strategyMs:repair?.repairMs??null,...(normal?{locateMs:match.at-locate.at}:{locateAndRepairMs:match.at-locate.at}),tabTotalMs:tab.at-locate.at,
    tabPreparations:1,tabVerified:true,visualChecks,verifiedKeys:4,calculationMs:finish.batchMs,sevenPlusEightPassed:true,
    finalToCompleteMs:turn.at(-1).at-turn[0].at,resumeMs:resumed.at-turn.at(-1).at},
  stoppedByVoice:true,released:true,
  limits:(normal?"No recovery drill. ":"Injected observation failure. ")+"No transcript, tab name or panel label stored."
},null,2));
