import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const designModel = 'Qwen3-TTS-12Hz-1.7B-VoiceDesign';
export const baseModel = 'Qwen3-TTS-12Hz-1.7B-Base';
export const languages = new Map(Object.entries({
  zh: 'Chinese', en: 'English', ja: 'Japanese', ko: 'Korean', de: 'German',
  fr: 'French', ru: 'Russian', pt: 'Portuguese', es: 'Spanish', it: 'Italian',
}));

export class Problem extends Error {
  constructor(status, code) { super(code); this.status = status; }
}

// FormData normalizes line breaks on the wire; do not change any other text.
export const normalize = text => text.replace(/\r\n?/g, '\n');

export function profiles(file, key, now = Date.now) {
  if (key.length !== 32) throw Error('invalid_key');
  const db = new DatabaseSync(file);
  const tag = (...values) => createHmac('sha256', key).update(JSON.stringify(values)).digest('hex');
  db.exec(`PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS identity (slot INTEGER PRIMARY KEY CHECK(slot=1), marker TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL, fingerprint TEXT NOT NULL, envelope BLOB NOT NULL
    ) STRICT;`);
  const marker = tag('v1', designModel, baseModel);
  db.prepare('INSERT OR IGNORE INTO identity VALUES (1, ?)').run(marker);
  if (db.prepare('SELECT marker FROM identity WHERE slot=1').get().marker !== marker) {
    db.close();
    throw Error('wrong_vault_key_or_models');
  }
  // Volatile proof of provenance, not a store of unselected recordings.
  const proofs = new Map();
  function fingerprint({ bytes, text, language }) {
    return createHmac('sha256', key).update(JSON.stringify(['candidate', normalize(text), language])).update(bytes).digest('hex');
  }
  function prune() {
    for (const [proof, expiry] of proofs) if (expiry <= now()) proofs.delete(proof);
  }
  return {
    issued(candidate) {
      prune();
      if (proofs.size >= 256) throw new Problem(429, 'too_many_candidates');
      proofs.set(fingerprint(candidate), now() + 15 * 60_000);
    },
    async save(name, candidate, checkPrompt) {
      const request = tag('request', name), proof = fingerprint(candidate);
      const prior = db.prepare('SELECT id, fingerprint FROM profiles WHERE request=?').get(request);
      if (prior) {
        if (prior.fingerprint !== proof) throw new Problem(409, 'request_conflict');
        return prior.id;
      }
      prune();
      if (!proofs.has(proof)) throw new Problem(410, 'candidate_unavailable');
      await checkPrompt(candidate);
      if (!(proofs.get(proof) > now())) throw new Problem(410, 'candidate_unavailable');
      const id = randomUUID(), iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(JSON.stringify([marker, id, request, proof])));
      const payload = JSON.stringify({ language: candidate.language, text: normalize(candidate.text),
        audio: candidate.bytes.toString('base64') });
      const envelope = Buffer.concat([iv, cipher.update(payload, 'utf8'), cipher.final(), cipher.getAuthTag()]);
      db.prepare('INSERT INTO profiles VALUES (?,?,?,?)').run(id, request, proof, envelope);
      proofs.delete(proof);
      return id;
    },
    read(id) {
      const row = db.prepare('SELECT * FROM profiles WHERE id=?').get(id);
      if (!row) throw new Problem(404, 'voice_not_found');
      const data = Buffer.from(row.envelope);
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify([marker, id, row.request, row.fingerprint])));
      decipher.setAuthTag(data.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8'));
    },
    remove(id) { db.prepare('DELETE FROM profiles WHERE id=?').run(id); },
    close() { proofs.clear(); db.close(); },
  };
}
