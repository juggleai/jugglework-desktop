import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isOfficialAudioProtocol, officialAudioAllowed } from '@jugglework/types/media-generation';
import { externalFetch } from '../server-fetch.js';
import { readLimited } from './sound-adapter.js';
import { miniMax } from './minimax-audio.js';

type Result = Record<string, any>;
type Created = (id: string) => void;
type Preview = { sampleText: string; language: string; signal: AbortSignal };
export type OfficialClient = {
  speech(input: { text: string; voice: string; format: string; speed?: number; language?: string; signal: AbortSignal }): Promise<Uint8Array>;
  design(input: Preview & { description: string }, created: Created): Promise<Uint8Array>;
  clone(input: Preview & { bytes: Uint8Array; mime: string }, created: Created, file: (id?: string) => void): Promise<Uint8Array>;
  remove(id: string, kind: 'designed' | 'cloned', signal: AbortSignal): Promise<void>;
  removeFile?(id: string, signal: AbortSignal): Promise<void>;
};
type Body = Record<string, unknown> | FormData | string;
export type OfficialTransport = {
  model: string;
  post(path: string, body: Body, signal: AbortSignal, limit?: number): Promise<Result>;
  download(url: string, signal: AbortSignal, limit: number): Promise<Uint8Array>;
};
type Options = { protocol: string; modelID: string; baseURL: string; apiKey?: string; fetchImpl?: typeof externalFetch };
const invalid = () => new Error('sound_invalid_response');
const rejected = () => new Error('sound_provider_rejected');
const limit = 10 * 1024 * 1024;

function parse(raw: string): Result {
  try {
    // JSON.parse source context retains MiniMax's int64 values on supported runtimes.
    // Refuse unsafe integers on older engines rather than deleting the wrong file.
    const value = JSON.parse(raw, (key: string, item: unknown, context?: {source?:string}) => {
      if (key !== 'file_id' || typeof item !== 'number') return item;
      if (context?.source) return context.source;
      if (!Number.isSafeInteger(item)) throw invalid();
      return String(item);
    });
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* do not log private content */ }
  throw invalid();
}

function decode(raw: unknown, max: number) {
  if (typeof raw !== 'string' || !raw || raw.length > Math.ceil(max / 3) * 4) throw invalid();
  const bytes = Buffer.from(raw,'base64');
  if (bytes.length > max || bytes.toString('base64') !== raw) throw invalid();
  return bytes;
}

export function officialAudio(options: Options): OfficialClient {
  const { protocol, baseURL, modelID:model, apiKey } = options;
  if (!isOfficialAudioProtocol(protocol) || !officialAudioAllowed(protocol,baseURL,model) || !apiKey || !/^[!-~]{1,4096}$/.test(apiKey)) {
    throw Error('sound_invalid_endpoint');
  }
  const root = new URL(baseURL).origin;
  async function send(url: string, init: RequestInit, signal: AbortSignal, max: number) {
    signal.throwIfAborted();
    const response = await (options.fetchImpl ?? externalFetch)(url, { ...init, redirect:'error', credentials:'omit', signal })
      .catch(() => { throw Error('sound_transport_failed'); });
    if (response.redirected || response.status !== 200) {
      void response.body?.cancel().catch(()=>{});
      throw Error(response.redirected ? 'sound_redirect_rejected' : `sound_http_${response.status}`);
    }
    return readLimited(response,max,signal);
  }
  async function wire(path: string, body: Body, signal: AbortSignal, max: number, sse = false) {
    const headers: Record<string,string> = {Authorization:`Bearer ${apiKey}`};
    if (!(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    if (sse) headers['X-DashScope-SSE'] = 'enable';
    const bytes = await send(root+path,{method:'POST',headers,
      body:typeof body === 'string' || body instanceof FormData ? body : JSON.stringify(body)},signal,max);
    return new TextDecoder().decode(bytes);
  }
  const transport: OfficialTransport = {
    model,
    async post(path,body,signal,max=65536) { return parse(await wire(path,body,signal,max)); },
    async download(url,signal,max) {
      // Never forward API credentials or follow redirects from a signed preview URL.
      if (!/^https:\/\/filecdn\.minimax\.chat\//i.test(url) || /[\\\s#]/.test(url) || url.length > 8192) throw invalid();
      return send(url,{method:'GET'},signal,max);
    },
  };
  if (protocol === 'minimax-speech') return miniMax(transport);

  const prefix = () => `jw${randomBytes(4).toString('hex')}`;
  async function customize(input: Result, signal: AbortSignal, preview = false) {
    const result = await transport.post('/api/v1/services/audio/tts/customization', {
      model:'voice-enrollment', input, ...(preview && {parameters:{sample_rate:24000,response_format:'wav'}}),
    },signal,preview ? 14*1024*1024 : 65536);
    if (result.code) throw rejected();
    if (!result.output || typeof result.output !== 'object' || Array.isArray(result.output)) throw invalid();
    return result.output as Result;
  }
  async function create(params: Result, created: Created, signal: AbortSignal, preview: boolean) {
    const tag = prefix();
    const result = await customize({action:'create_voice',target_model:model,prefix:tag,...params},signal,preview);
    const id = result.voice_id;
    if (typeof id !== 'string' || !id.startsWith(`${model}-${preview?'vd-':''}${tag}-`) || !/^[\w.-]{1,256}$/.test(id)) throw invalid();
    created(id);
    if (result.target_model && result.target_model !== model) throw invalid();
    for (let attempt=0; attempt<30; attempt++) {
      const row = await customize({action:'query_voice',voice_id:id},signal);
      if (row.target_model && row.target_model !== model || row.voice_id && row.voice_id !== id) throw invalid();
      if (row.status === 'OK') return result;
      if (row.status !== 'DEPLOYING') throw rejected();
      await delay(1500,undefined,{signal});
    }
    throw Error('sound_review_timeout');
  }
  async function speech({text,voice,format,speed=1,signal}:Parameters<OfficialClient['speech']>[0]) {
    if (!(speed>=0.5 && speed<=2) || !['mp3','wav'].includes(format) || !text.trim() || text.length>4096) throw Error('sound_invalid_input');
    // Use SSE rather than dereferencing arbitrary output.audio.url values.
    const events = await wire('/api/v1/services/audio/tts/SpeechSynthesizer',{
      model,input:{text,voice,format,sample_rate:24000,rate:speed},
    },signal,48*1024*1024,true);
    const chunks:Buffer[]=[];
    let remaining=32*1024*1024;
    for (const line of events.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const event = parse(line.slice(5));
      if (event.code) throw rejected();
      if (event.output?.audio?.data) {
        const bytes=decode(event.output.audio.data,remaining);
        chunks.push(bytes);
        remaining-=bytes.length;
      }
      if (event.output?.finish_reason==='stop' && chunks.length) return Buffer.concat(chunks);
    }
    throw invalid();
  }
  return {
    speech,
    async design({description,sampleText,language,signal},created) {
      const code=language.toLowerCase().split('-')[0];
      if (!['zh','en'].includes(code) || description.length>500 || sampleText.length<15 || sampleText.length>200) throw Error('sound_invalid_input');
      const output=await create({voice_prompt:description,preview_text:sampleText,language_hints:[code]},created,signal,true);
      return decode(output.preview_audio?.data,limit);
    },
    async clone({bytes,mime,sampleText,signal},created) {
      if (!['audio/wav','audio/mpeg'].includes(mime) || bytes.length>limit) throw Error('sound_invalid_input');
      const audio=`data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
      const output=await create({audio},created,signal,false);
      return speech({text:sampleText,voice:output.voice_id,format:'wav',signal});
    },
    async remove(id,_kind,signal) { await customize({action:'delete_voice',voice_id:id},signal); },
  };
}
