// Existing 16 kHz spoken-word recordings joined in memory. Test robustness
// under attenuation and pauses. This is not a live Mandarin accuracy score.
import {app} from "electron";
import {resolve,join} from "node:path";
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {speechSample} from "../screen-assistant-p2/verify.mjs";
import {spokenCalculation} from "../../electron/screen-assistant/operations.mjs";
app.dock.hide();
async function run(){
  await app.whenReady();
  const res=resolve(process.argv[2],"Contents/Resources");
  const dir=process.argv.includes("--src")?resolve(import.meta.dirname,"../../electron/screen-assistant"):join(res,"app.asar/electron/screen-assistant");
  const {localDecoder}=await import(join(dir,"local-asr.mjs"));
  const {reviewSpeech}=await import(join(dir,"speech-review.mjs"));
  const decode=localDecoder(join(res,"speech-zh"));
  let Capture;
  runInNewContext(readFileSync(resolve(import.meta.dirname,"../../../app/src/react-app/domains/screen-assistant/capture.js"),"utf8"),{
    AudioWorkletProcessor:class {port={postMessage:data=>{this.blocks.push(data.samples.slice());}};blocks=[];},
    registerProcessor(_,c){Capture=c}
  });
  const {samples}=speechSample("calculation");
  const results=[];
  for (const gain of [1,.4,.2,.1,.05]) {
    const input=new Float32Array(samples.length+32000);
    input.set(samples.map(n=>n*gain),8000);
    const capture=new Capture({processorOptions:{continuous:true,longTurn:true,stableSpeech:true,fastSpeech:true}});
    for(let i=0;i<input.length;i+=128) if(!capture.process([[input.subarray(i,i+128)]])) break;
    const audio=Float32Array.from(capture.blocks.flatMap(a=>Array.from(a)));
    if(!capture.done){results.push({gain,detected:false});continue;}
    const {text,speechCheck}=await reviewSpeech(audio,decode);
    const value=spokenCalculation(text)?.steps.join("");
    results.push({gain,detected:true,speechCheck,correct:value==="7+8="});
    assert.ok(value===undefined||value==="7+8=");
  }
  console.log(JSON.stringify(results));
  assert.ok(results[0].correct);
}
run().then(()=>app.exit(0),e=>{console.error(e);app.exit(1)});
