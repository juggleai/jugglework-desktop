import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import {chooseSpeech} from "./speech-review.mjs";

function channel(interruptOnly) {
  /** @type {(new (options: object) => {process(inputs: Float32Array[][]): boolean}) | undefined} */
  let Capture;
  const blocks=[];
  runInNewContext(readFileSync(new URL("../../../app/src/react-app/domains/screen-assistant/capture.js",import.meta.url),"utf8"),{
    AudioWorkletProcessor:class {port={postMessage:data=>blocks.push(data)};},
    registerProcessor(_,ctor){Capture=ctor;}
  });
  assert.ok(Capture);
  const node=new Capture({processorOptions:{continuous:true,stableSpeech:true,fastSpeech:!interruptOnly,interruptOnly}});
  function feed(count,level=0) {
    for(let j=0;j<count;j++) node.process([[Float32Array.from({length:320},(_,i)=>level*Math.sin(i*Math.PI/20))]]);
  }
  return {blocks,feed};
}
test("P16 keeps two clauses through an 800 ms pause and sends 240 ms interim blocks",()=>{
  const {feed,blocks}=channel(false);
  feed(60);
  assert.equal(blocks.length,0);
  feed(16,.1);
  assert.equal(blocks[0].samples.length,3840);
  feed(40);
  assert.ok(!blocks.some(b=>b.final));
  feed(16,.11);
  feed(50);
  assert.equal(blocks.filter(b=>b.final).length,1);
});
test("P16 stop-only capture closes on short silence, with no trigger on low noise",()=>{
  const {feed,blocks}=channel(true);
  feed(80,.001);
  assert.equal(blocks.length,0);
  feed(18,.1);
  feed(17);
  assert.equal(blocks.filter(b=>b.final).length,1);
});
test("P16 spoken app recognition keeps digits and free input exact",()=>{
  assert.equal(chooseSpeech("把仿达切到列表视图","把访达切到列表视图").text,"把访达切到列表视图");
  assert.equal(chooseSpeech("先算七加八在把结果写到文本编辑","先算七加九再把结果写到文本编辑").text,"");
  assert.equal(chooseSpeech("输入把仿达切到","输入把访达切到").text,"");
});
