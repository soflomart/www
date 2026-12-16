// What SROK is made of, and how it is cut into pieces. The build, the sender and the site all start here.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { packModel } from './pack-model.js';
import { b58, unb58, HEAD } from '../site/chain.js';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DIST = path.join(ROOT, 'dist');
export const VERSION = '0.1';
export const TX_SIZE = 4096;
// message: 42 fixed bytes, 2 addresses, 16 bytes of settings, 4 of instruction header; then one signature
export const PART = TX_SIZE - 42 - 64 - 16 - 4 - 64 - HEAD;
export const PARTS = Math.floor((PART - 36 - 33) / 64);     // signatures in one index, room for one more account
export const PIECE = PART * PARTS;
export const sha = (b) => createHash('sha256').update(b).digest('hex');

const WHEEL = { url: 'https://files.pythonhosted.org/packages/py3/l/llm-smollm2/llm_smollm2-0.1.2-py3-none-any.whl',
  sha256: 'bcc81830d10ce7d9e76640cad826a4b79ed3e4547c78a0be5c4f2fb0e2448c70', inside: 'llm_smollm2/SmolLM2-135M-Instruct.Q4_1.gguf' };
const MODEL = { sha256: '896d5180ef689775195a6e6e9440f8522b7a92bcad440f89c676a17fe9090ed6', bytes: 71324102 }, TOKENIZER = { sha256: '513ba3b6ffe928b173aeba449d468e03fc58efa1c28abafdbf24ef7a25a4ec9a', bytes: 724087 };

const GROUPS = [
  { id: 'model', title: 'Model', about: 'the weights and the tokenizer' },
  { id: 'canon', title: 'Canon', about: 'short texts about Solana that the model looks things up in' },
  { id: 'code', title: 'Code', about: 'the spec, the C runner, its browser build, the tools that pack and send it' },
  { id: 'front', title: 'Statement and manifest', about: 'the statement, the licence, the list of every piece and its hash' },
];
const LIST = () => [
  ['model', 'model.srkw', null], ['model', 'tokenizer.srkt', null],
  ...fs.readdirSync(path.join(ROOT, 'canon')).filter((f) => f.endsWith('.txt')).sort().map((f) => ['canon', 'canon/' + f]),
  ['code', 'SPEC.txt'], ['code', 'engine/srok.c'], ['code', 'engine/unicode.h'], ['code', 'site/srok.wasm'], ['code', 'site/chain.js'], ['code', 'site/worker.js'], ['code', 'site/search.js'],
  ['code', 'tools/pack-model.js'], ['code', 'tools/layout.js'], ['code', 'tools/tx.js'], ['code', 'tools/send.js'], ['code', 'tools/fetch.js'],
  ['front', 'STATEMENT.txt'], ['front', 'NOTICE.txt'], ['front', 'LICENSE.txt'],
];

// One file out of a zip archive.
function unzip(b, name) {
  let e = b.length - 22;
  while (e >= 0 && b.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error('not a zip file');
  for (let i = 0, at = b.readUInt32LE(e + 16); i < b.readUInt16LE(e + 10); i++) {
    const nl = b.readUInt16LE(at + 28), n = b.toString('utf8', at + 46, at + 46 + nl);
    if (n === name) {
      const lo = b.readUInt32LE(at + 42), from = lo + 30 + b.readUInt16LE(lo + 26) + b.readUInt16LE(lo + 28), raw = b.subarray(from, from + b.readUInt32LE(at + 20));
      return b.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(raw) : raw;
    }
    at += 46 + nl + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  throw new Error(name + ' is not in the zip file');
}

const good = (f, want) => fs.existsSync(f) && fs.statSync(f).size === want.bytes && sha(fs.readFileSync(f)) === want.sha256;

// Makes dist/model.srkw and dist/tokenizer.srkt, unless they are there already.
export async function makeModel(say = console.log) {
  fs.mkdirSync(DIST, { recursive: true });
  const m = path.join(DIST, 'model.srkw'), t = path.join(DIST, 'tokenizer.srkt');
  if (good(m, MODEL) && good(t, TOKENIZER)) return;
  const local = path.join(DIST, 'wheel.zip');
  let w = fs.existsSync(local) ? fs.readFileSync(local) : null;
  if (!w || sha(w) !== WHEEL.sha256) {
    say('Downloading SmolLM2-135M-Instruct, 93 MB ...');
    const r = await fetch(WHEEL.url);
    if (!r.ok) throw new Error('pythonhosted.org answered ' + r.status);
    w = Buffer.from(await r.arrayBuffer());
    if (sha(w) !== WHEEL.sha256) throw new Error('the downloaded model is not the expected file');
  }
  say('Packing the weights ...');
  const p = packModel(unzip(w, WHEEL.inside));
  if (sha(p.model) !== MODEL.sha256 || sha(p.tokenizer) !== TOKENIZER.sha256) throw new Error('the packed model is not the expected file');
  fs.writeFileSync(m, p.model);
  fs.writeFileSync(t, p.tokenizer);
}

// Every file and every piece, with hashes. Line ends are made \n, so a checkout on Windows gives the same bytes.
export function release() {
  const files = [], pieces = [], body = new Map();
  for (const [group, name, local] of LIST()) {
    let b = fs.readFileSync(local === null ? path.join(DIST, name) : path.join(ROOT, name));
    if (/\.(txt|js|c|h)$/.test(name)) b = Buffer.from(b.toString('utf8').replace(/\r\n/g, '\n'));
    const parts = Math.max(1, Math.ceil(b.length / PIECE)), f = { name, group, bytes: b.length, sha256: sha(b), pieces: [] };
    for (let i = 0; i < parts; i++) {
      const c = b.subarray(i * PIECE, (i + 1) * PIECE), p = { n: pieces.length, name, group, part: i + 1, parts, bytes: c.length, sha256: sha(c) };
      f.pieces.push(p.n); pieces.push(p); body.set(p.n, c);
    }
    files.push(f); body.set(name, b);
  }
  return { version: VERSION, groups: GROUPS, files, pieces, body, model: files[0].sha256 };
}

export const releaseAddress = (publisher, model) => b58(createHash('sha256').update('SROK release').update(unb58(publisher)).update(Buffer.from(model, 'hex')).digest());

// The manifest, once every other piece has an id.
export function manifest(rel, ids, where) {
  return Buffer.from(JSON.stringify({ name: 'SROK', version: rel.version, spec: 1, cluster: where.cluster, publisher: where.publisher,
    model: { file: 'model.srkw', tokenizer: 'tokenizer.srkt', base: 'SmolLM2-135M-Instruct by Hugging Face, Apache 2.0', params: 134515008, bits_per_weight: 4.242 },
    files: rel.files.map((f) => ({ name: f.name, group: f.group, bytes: f.bytes, sha256: f.sha256,
      pieces: f.pieces.map((n) => ({ id: ids[n], bytes: rel.pieces[n].bytes, sha256: rel.pieces[n].sha256 })) })) }) + '\n');
}
export const count = (bytes) => Math.ceil(bytes / PART) + 1;
