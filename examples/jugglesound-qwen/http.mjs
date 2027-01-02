import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { baseModel, designModel, languages, normalize, Problem } from './profiles.mjs';

const root = '/v1/audio/';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sampleLimit = 10 * 1024 ** 2;
const invalid = () => new Problem(400, 'invalid_request');

function fields(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).some(k => !keys.includes(k))) throw invalid();
}
function text(value, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || value.includes('\0') || !value.isWellFormed()) throw invalid();
  return normalize(value);
}
function language(value) {
  if (typeof value !== 'string' || value.length > 32 || !/^[a-z]{2}(?:-[a-z0-9]{1,8})*$/i.test(value)) throw invalid();
  const code = value.toLowerCase().split('-')[0];
  if (!languages.has(code)) throw invalid();
  return code;
}
async function body(req, multipart) {
  const size = Number(req.headers['content-length']);
  const type = req.headers['content-type'] ?? '';
  if (!Number.isSafeInteger(size) || size <= 0 || req.headers['content-encoding']) throw invalid();
  if (size > (multipart ? sampleLimit + 65536 : 65536)) throw new Problem(413, 'too_large');
  if (!(multipart ? /^multipart\/form-data;\s*boundary=/i : /^application\/json(?:;|$)/i).test(type)) throw invalid();
  const parts = [];
  for await (const chunk of req) parts.push(chunk);
  const data = Buffer.concat(parts);
  if (data.length !== size) throw invalid();
  try {
    if (!multipart) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    const form = await new Response(data, { headers: { 'content-type': type } }).formData();
    const entries = [...form];
    if (entries.length !== 5 || new Set(form.keys()).size !== 5) throw invalid();
    return Object.fromEntries(entries);
  } catch { throw invalid(); }
}

function wav(result, limit) {
  if (typeof result?.audio !== 'string') throw new Problem(502, 'invalid_audio');
  const b = Buffer.from(result.audio, 'base64');
  // The Python worker always emits canonical mono PCM16 WAV, not arbitrary uploaded files.
  if (b.length <= 44 || b.length > limit || b.length % 2 || b.toString('ascii',0,4) !== 'RIFF' ||
      b.readUInt32LE(4) !== b.length - 8 || b.toString('ascii',8,16) !== 'WAVEfmt ' || b.readUInt32LE(16) !== 16 ||
      b.readUInt16LE(20) !== 1 || b.readUInt16LE(22) !== 1 || b.readUInt16LE(34) !== 16 ||
      b.readUInt32LE(24) !== 24000 || b.readUInt32LE(28) !== 48000 || b.readUInt16LE(32) !== 2 ||
      b.toString('ascii',36,40) !== 'data' || b.readUInt32LE(40) !== b.length - 44) throw new Problem(502, 'invalid_audio');
  return b;
}

export function bridge(vault, token, infer) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw Error('invalid_token');
  const expected = Buffer.from(`Bearer ${token}`);
  let busy = false;
  const server = createServer({ requestTimeout: 30000, headersTimeout: 10000 }, async (req, res) => {
    const reply = (status, value, type = 'application/json') => {
      const data = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value) ?? '');
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Length': data.length,
        'X-Content-Type-Options': 'nosniff', Connection: 'close' });
      res.end(data);
    };
    let acquired = false;
    try {
      if (req.headers.origin || req.headers['sec-fetch-site']) throw new Problem(403, 'browser_blocked');
      if (req.method === 'GET' && req.url === '/healthz') return reply(200, { ready: true, busy });
      const supplied = Buffer.from(req.headers.authorization ?? '');
      if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) throw new Problem(401, 'unauthorized');
      if (busy) throw new Problem(429, 'busy');
      acquired = busy = true;
      if (req.method === 'DELETE' && req.url.startsWith(root + 'voices/')) {
        const id = req.url.slice((root + 'voices/').length);
        if (!uuid.test(id)) throw invalid();
        vault.remove(id);
        return reply(204);
      }
      if (req.method !== 'POST' || ![root+'voices', root+'voice-design', root+'speech'].includes(req.url)) {
        throw new Problem(404, 'not_found');
      }
      const data = await body(req, req.url === root+'voices');
      if (req.url === root+'voices') {
        fields(data, ['model','file','reference_text','name','language']);
        if (data.model !== baseModel || !(data.file instanceof File) || data.file.type !== 'audio/wav' ||
            !data.file.size || data.file.size > sampleLimit) throw invalid();
        // A 1000-character LF transcript can grow to 2000 units in multipart.
        const transcript = text(data.reference_text, 2000);
        if (transcript.length > 1000) throw invalid();
        const candidate = { bytes: Buffer.from(await data.file.arrayBuffer()), text:transcript,
          language: language(data.language) };
        const id = await vault.save(text(data.name,100), candidate, async c => {
          const result = await infer({ op:'check', audio:c.bytes.toString('base64'), text:c.text });
          if (result?.checked !== true) throw new Problem(422,'invalid_prompt');
          if (res.destroyed) throw new Problem(409, 'disconnected');
        });
        return reply(201, { id });
      }
      if (req.url === root+'voice-design') {
        fields(data, ['model','instruct','text','language','response_format']);
        if (data.model !== designModel || data.response_format !== 'wav') throw invalid();
        const code = language(data.language), sample = text(data.text,1000);
        const bytes = wav(await infer({ op:'design', instruct:text(data.instruct,1000), text:sample,
          language:languages.get(code) }), sampleLimit);
        vault.issued({ bytes, text:sample, language:code });
        return reply(200, bytes, 'audio/wav');
      }
      fields(data, ['model','input','voice','language','response_format','speed']);
      const speed = data.speed === undefined ? 1 : data.speed;
      if (data.model !== baseModel || data.response_format !== 'wav' || typeof data.voice !== 'string' ||
          !uuid.test(data.voice) || !Number.isFinite(speed) || speed < 0.25 || speed > 4) throw invalid();
      const reference = vault.read(data.voice);
      const code = data.language === undefined ? reference.language : language(data.language);
      const result = await infer({ op:'speech', input:text(data.input,4096), language:languages.get(code),
        speed, audio:reference.audio, text:reference.text });
      return reply(200, wav(result, 32 * 1024 ** 2), 'audio/wav');
    } catch (e) {
      if (!res.destroyed && !res.headersSent) {
        if (e instanceof Problem) reply(e.status, { error:e.message });
        else reply(500, { error:'service_error' });
      }
    } finally { if (acquired) busy = false; }
  });
  server.maxConnections = 16;
  return server;
}
