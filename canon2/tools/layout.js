// The second set of texts. It is packed, sent and read by the same code as the first release (SPEC.txt in the
// folder above); only this list is its own. Its manifest names the manifest of the first release.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { b58, unb58, HEAD } from '../site/chain.js';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const FIRST = 'HbMtRj6vHec6XsLmxdVKPB4jRQ5DvbU8GkUrudZdidae2AiLNBK2MsJrR2qXo45tXCDBkbRzWcPWkNsW5RMcWk6';
export const PART = 4096 - 42 - 64 - 16 - 4 - 64 - HEAD, PIECE = PART * Math.floor((PART - 36 - 33) / 64);
export const sha = (b) => createHash('sha256').update(b).digest('hex');
export const count = (bytes) => Math.ceil(bytes / PART) + 1;
export const makeModel = async () => {};

export function release() {
  const files = [], pieces = [], body = new Map();
  for (const f of fs.readdirSync(path.join(ROOT, 'canon')).filter((x) => x.endsWith('.txt')).sort()) {
    const b = Buffer.from(fs.readFileSync(path.join(ROOT, 'canon', f), 'utf8').replace(/\r\n/g, '\n')), name = 'canon/' + f, n = pieces.length;
    files.push({ name, group: 'canon2', bytes: b.length, sha256: sha(b), pieces: [n] });
    pieces.push({ n, name, group: 'canon2', part: 1, parts: 1, bytes: b.length, sha256: sha(b) });
    body.set(n, b); body.set(name, b);
  }
  return { version: '0.2', files, pieces, body, model: sha(Buffer.from(pieces.map((p) => p.sha256).join(''))) };
}
export const releaseAddress = (publisher, set) => b58(createHash('sha256').update('SROK release').update(unb58(publisher)).update(Buffer.from(set, 'hex')).digest());
export function manifest(rel, ids, where) {
  return Buffer.from(JSON.stringify({ name: 'SROK canon, second set', version: rel.version, spec: 1, cluster: where.cluster, publisher: where.publisher, extends: FIRST,
    files: rel.files.map((f) => ({ name: f.name, group: f.group, bytes: f.bytes, sha256: f.sha256, pieces: f.pieces.map((n) => ({ id: ids[n], bytes: rel.pieces[n].bytes, sha256: rel.pieces[n].sha256 })) })) }) + '\n');
}
