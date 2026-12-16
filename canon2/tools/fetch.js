// Reads SROK back from Solana by the signature of its manifest, checks every hash and writes the files.
//   node tools/fetch.js SIGNATURE --cluster devnet [--rpc https://...] [--rps 3.8] [--out restored] [--only canon]
import fs from 'node:fs';
import path from 'node:path';
import { Rpc, readManifest, readFile } from '../site/chain.js';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const id = process.argv[2], urls = { devnet: 'https://api.devnet.solana.com', mainnet: 'https://api.mainnet.solana.com', local: 'http://127.0.0.1:8899' };
const url = arg('rpc', urls[arg('cluster', 'mainnet')]), out = path.resolve(arg('out', 'restored')), only = arg('only', '');
if (!id || id.startsWith('--') || !url) { console.error('usage: node tools/fetch.js SIGNATURE --cluster devnet'); process.exit(2); }
const rps = Number(arg('rps', 3.8)), rpc = new Rpc(url, { rps, width: Math.max(8, Math.ceil(rps * 2)) });
try {
  const { manifest: m } = await readManifest(rpc, id), files = m.files.filter((f) => f.name.includes(only) || f.group === only);
  const total = files.reduce((s, f) => s + f.bytes, 0);
  let got = 0;
  console.log(`${m.name} ${m.version} on ${m.cluster}, ${files.length} files, ${total.toLocaleString('en-US')} bytes`);
  for (const f of files) {
    const to = path.resolve(out, f.name);
    if (!to.startsWith(out + path.sep)) throw new Error('a file name that leaves the folder: ' + f.name);
    const b = await readFile(rpc, f, (n) => { got += n; if (process.stdout.isTTY) process.stdout.write(`\r  ${(100 * got / total).toFixed(1)}%  ${f.name}          `); });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, b);
  }
  console.log(`\nEvery hash matches. The files are in ${out}`);
} catch (e) { console.error('\n' + e.message); process.exit(1); }
