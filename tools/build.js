// Builds the site into public/: the pages, the list of pieces and a copy of every file.
import fs from 'node:fs';
import path from 'node:path';
import { makeWasm } from './make-wasm.js';
import { makeCard } from './card.js';
import { ROOT, makeModel, release, count } from './layout.js';

await makeWasm();
await makeModel();
const rel = release(), out = path.join(ROOT, 'public');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(ROOT, 'site'), out, { recursive: true });
makeCard(path.join(out, 'card.png'));
for (const f of rel.files) {
  const to = path.join(out, 'files', f.name);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, rel.body.get(f.name));
}
const transactions = rel.pieces.reduce((s, p) => s + count(p.bytes), 0) + 30;
fs.writeFileSync(path.join(out, 'release.json'), JSON.stringify({ version: rel.version, model: rel.model, transactions, groups: rel.groups, files: rel.files, pieces: rel.pieces }) + '\n');
const site = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? 'https://' + process.env.VERCEL_PROJECT_PRODUCTION_URL : '');
for (const p of ['index.html', 'ask.html']) fs.writeFileSync(path.join(out, p), fs.readFileSync(path.join(out, p), 'utf8').replaceAll('@@SITE@@', site));
const chain = JSON.parse(fs.readFileSync(path.join(out, 'chain.json'), 'utf8'));
if (chain.cluster && !['mainnet', 'devnet'].includes(chain.cluster)) throw new Error('site/chain.json comes from a test run');
if (chain.ids && Object.keys(chain.ids).length !== rel.pieces.length) throw new Error('site/chain.json belongs to another release');
console.log(`public/ is ready: ${rel.pieces.length + 1} pieces, about ${transactions} transactions`);
