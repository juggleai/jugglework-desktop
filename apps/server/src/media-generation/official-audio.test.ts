import { expect, test } from 'bun:test';
import { officialAudio } from './official-audio.js';

const ali = { protocol:'bailian-cosyvoice', baseURL:'https://dashscope.aliyuncs.com', modelID:'cosyvoice-v3-flash', apiKey:'fixture' };
const mini = { protocol:'minimax-speech', baseURL:'https://api.minimax.cn', modelID:'speech-2.8-hd', apiKey:'fixture' };
const preview = { sampleText:'清晨第一班公交车缓缓穿过安静的小城。', language:'zh', signal:new AbortController().signal };
const sample = {...preview, bytes:Buffer.from('sample'), mime:'audio/wav'};

test('CosyVoice separates description and text, checks review, streams audio without fetching output URLs',async()=>{
  const events:Record<string,any>[]=[];
  const created:string[]=[];
  const client=officialAudio({...ali,fetchImpl:async(url,init)=>{
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture');
    const body=JSON.parse(String(init?.body));
    events.push(body);
    const input=body.input;
    if (url.endsWith('SpeechSynthesizer')) {
      expect(new Headers(init?.headers).get('X-DashScope-SSE')).toBe('enable');
      return new Response('data: {"output":{"audio":{"data":"YQ=="}}}\n\ndata:{"output":{"audio":{"data":"Yg=="}}}\r\n\r\ndata:{"output":{"finish_reason":"stop","audio":{"url":"https://example.invalid"}}}\n');
    }
    expect(url).toBe(ali.baseURL+'/api/v1/services/audio/tts/customization');
    expect(body.model).toBe('voice-enrollment');
    if (input.action==='create_voice') {
      const id=`${ali.modelID}-${input.audio?'':'vd-'}${input.prefix}-123`;
      return Response.json({output:{voice_id:id,target_model:ali.modelID,preview_audio:{data:'YWJj'}}});
    }
    if (input.action==='query_voice') expect(created).toContain(input.voice_id);
    return Response.json({output:input.action==='query_voice'?{status:'OK'}:{}});
  }});
  expect(Buffer.from(await client.design({...preview,description:'轻快'},id=>created.push(id))).toString()).toBe('abc');
  expect(events[0].input).toMatchObject({voice_prompt:'轻快',preview_text:preview.sampleText,target_model:ali.modelID,language_hints:['zh']});
  expect(Buffer.from(await client.clone(sample,id=>created.push(id),()=>{})).toString()).toBe('ab');
  expect(events[2].input.audio).toBe('data:audio/wav;base64,c2FtcGxl');
  expect(events[4].input).toMatchObject({voice:created[1],text:preview.sampleText});
  await client.remove(created[0],'designed',preview.signal);
  expect(events[5].input).toEqual({action:'delete_voice',voice_id:created[0]});
});

test('official protocols reject alternate hosts, truncated streams and mismatched IDs',async()=>{
  for (const baseURL of ['http://127.0.0.1','https://dashscope.aliyuncs.com/foo','https://dashscope.aliyuncs.com.example.org']) {
    expect(()=>officialAudio({...ali,baseURL})).toThrow('sound_invalid_endpoint');
  }
  const client=officialAudio({...ali,fetchImpl:async url=>url.endsWith('SpeechSynthesizer')?
    new Response('data:{"output":{"audio":{"data":"YQ=="}}}\n'):Response.json({output:{voice_id:'other'}})});
  await expect(client.speech({voice:'x',text:'你好',format:'mp3',signal:preview.signal})).rejects.toThrow('sound_invalid_response');
  await expect(client.design({...preview,description:'平静'},()=>{throw Error('unexpected');})).rejects.toThrow('sound_invalid_response');
});

test('MiniMax upload keeps int64, signed CDN requests omit authorization, rejects other hosts',async()=>{
  const files:(string|undefined)[]=[];
  let cdn='https://filecdn.minimax.chat/public/test.mp3';
  let downloads=0;
  const client=officialAudio({...mini,fetchImpl:async (url,init)=>{
    if (url.startsWith('https://filecdn.minimax.chat/')) {
      downloads++;
      expect(init?.headers).toBeUndefined();
      expect(init?.credentials).toBe('omit');
      return new Response('abc');
    }
    if (url.endsWith('/upload')) return new Response('{"base_resp":{"status_code":0},"file":{"file_id":123456789012345678}}');
    expect(String(init?.body)).toContain('"file_id":123456789012345678');
    return Response.json({base_resp:{status_code:0},demo_audio:cdn});
  }});
  const run=()=>client.clone(sample,()=>{},id=>files.push(id));
  expect(Buffer.from(await run()).toString()).toBe('abc');
  cdn='https://filecdn.minimax.chat.evil.invalid/test.mp3';
  await expect(run()).rejects.toThrow('sound_invalid_response');
  expect(downloads).toBe(1);
  expect(files).toEqual(['123456789012345678',undefined,'123456789012345678',undefined]);
});
