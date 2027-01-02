// Reuse recorded PCM fixtures at lower volume. This compares onset/endpoint
// logic only, not the acoustic model or the accuracy of live dictation.
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
const src = "apps/app/src/react-app/domains/screen-assistant/capture.js";
const words = ["一","二","三","四","五","六","七","八","九","加","减","乘","等于"];
function load(name){
  const wav=readFileSync(resolve("tmp/screen-assistant-p2",name+".wav"));
  assert.equal(wav.readUInt32LE(24),16000);
  const start=wav.indexOf("data",36);
  return Float32Array.from({length:wav.readUInt32LE(start+4)/2},(_,i)=>wav.readInt16LE(start+8+i*2)/32768);
}
const audio=words.map(load);
function measure(code,scale) {
  let Capture;
  runInNewContext(code,{
    AudioWorkletProcessor:class {port={postMessage:(data)=>{if(data.final)this.end=true;}};},
    registerProcessor(_,ctor){Capture=ctor}
  });
  let detected=0;
  for(const sample of audio){
    const audioNode=new Capture({processorOptions:{continuous:true}});
    const input=new Float32Array(sample.length+24000);
    input.set(sample.map(x=>x*scale),8000);
    for(let i=0;i<input.length;i+=128) if (!audioNode.process([[input.subarray(i,i+128)]])) break;
    if (audioNode.end)detected++;
  }
  const noise=new Capture({processorOptions:{continuous:true}});
  for(let i=0;i<320;i++) noise.process([[new Float32Array(128).fill(0.002)]]);
  assert.equal(noise.started,false);
  return detected;
}
const old=execFileSync("git",["show","4fd425bf7:"+src],{encoding:"utf8"});
const next=readFileSync(src,"utf8");
console.log(JSON.stringify({source:"13 existing isolated Mandarin word recordings, 16 kHz, gain adjusted in memory; not ASR accuracy",count:audio.length,
  endpoints:[1,0.4,0.2,0.1,0.05].map(gain=>({gain,P7:measure(old,gain),P8:measure(next,gain)}))},null,2));
