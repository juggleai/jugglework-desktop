// Check the last completed Clock → Calculator task without reading any
// transcript. Verify the exact tab separately in the macOS Clock window.
import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";

const s=JSON.parse(readFileSync(process.argv[2]??join(homedir(),"Library/Application Support/com.juggleai.jugglework.p12/p12-status.json"),"utf8"));
assert.equal(s.build,"P12");
const start=s.events.findLastIndex(e=>e.crossActive===true);
assert.ok(start>=0,"Missing start of session");
const events=s.events.slice(start);
const end=events.findLastIndex(e=>e.taskStage==="completed"&&e.sequenceState==="completed");
assert.ok(end>=0,"No completed plan");
const begin=events.slice(0,end).findLastIndex(e=>e.final===true);
assert.ok(begin>=0,"No final utterance");
const turn=events.slice(begin,end+1);
const after=events.slice(end+1);
const planning=turn.find(e=>e.taskStage==="planning");
const plannedByModel=turn.find(e=>e.planner==="model");
assert.ok(planning?.unboundStart && plannedByModel,"Expected an unbound local model plan");
assert.deepEqual(turn.filter(e=>typeof e.cold==="boolean").map(e=>e.cold),[true,true]);
assert.equal(turn.filter(e=>e.binding==="ready").length,2);
assert.deepEqual(turn.filter(e=>e.target).map(e=>e.target),["clock","calculator"]);
assert.deepEqual(turn.filter(e=>e.sequenceStep).map(e=>e.sequenceStep),[1,2,3,4]);
const clock=turn.find(e=>e.binding==="ready");
const count=(rows,test)=>rows.filter(test).length;
assert.equal(count(turn,e=>e.taskStage==="planned"),1);
assert.equal(count(turn,e=>e.final===true),1);
assert.equal(count(turn,e=>e.phase==="confirming"||e.interruptSource||e.outcome==="unmatched"||e.sequenceState==="blocked"),0);
let app,ready=false,action,planned,started,matched,verified,calculator,batch,finish;
for (const e of events.slice(0,end+1)) {
  if (e.target!==undefined) app=e.target;
  if (e.binding) ready=e.binding==="ready";
  if (e.at<turn[0].at) continue;
  if (e.taskStage==="planned") planned=e;
  if (e.appAction) action=e.appAction;
  if (ready&&app==="clock"&&action==="tab") {
    if (e.taskStage==="locating") started=e;
    if (started&&e.taskStage==="matched") matched=e;
    if (matched&&e.outcome==="verified") verified=e;
  }
  if (verified&&app==="calculator"&&e.binding==="ready") calculator=e;
  if (calculator&&e.batch==="running") batch=e;
  if (batch&&e.batch==="completed") finish=e;
}
assert.ok(planned&&started&&matched&&verified&&calculator&&batch&&finish,"Incomplete visual task");
const visualChecks=turn.filter(e=>e.visualCheck&&e.at>=batch.at).map(e=>e.visualCheck);
assert.equal(visualChecks.length,4);
assert.ok(turn.some(e=>e.verifiedKeys===4&&e.passed===true),"Expected 7 + 8 = 15");
const resumed=after.find(e=>e.phase==="listening");
const stopped=after.find(e=>e.voiceStop);
assert.ok(resumed&&stopped&&resumed.at<stopped.at);
assert.ok(s.binding==="released"&&!s.boundWindow&&!s.recording&&!s.crossActive&&!s.vision&&!s.continuous);
console.log(JSON.stringify({
  build:s.build,session:{completedPlans:count(events,e=>e.taskStage==="completed"),unmatched:count(events,e=>e.outcome==="unmatched"),
    confirmations:count(events,e=>e.phase==="confirming"),permissions:{ax:s.ax,screen:s.screen,microphone:s.microphone}},
  task:{turn:planned.taskTurn,finals:1,planner:plannedByModel.planner,planMs:plannedByModel.planMs,
    initialBinding:false,coldStarts:["clock","calculator"],clockLaunchMs:clock.switchMs,
    recovery:turn.find(e=>e.repair)?.repair??"none",steps:turn.find(e=>e.sequenceLength)?.sequenceLength??planned.intentCount,
    clockTabVerified:true,modelAndCaptureMs:matched.at-started.at,tabTotalMs:verified.at-started.at,
    calculatorSwitchMs:calculator.switchMs,contextRechecked:turn.some(e=>e.outcome==="contextVerified"),
    visualChecks,verifiedKeys:4,calculationMs:finish.batchMs,sevenPlusEightPassed:true,
    finalToCompleteMs:turn.at(-1).at-turn[0].at,resumeMs:resumed.at-turn.at(-1).at},
  stoppedByVoice:true,released:true,
  limits:"No transcript or tab label stored. Clock selection is checked separately."
},null,2));
