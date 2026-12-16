// Puts SROK on Solana.
//
//   node tools/send.js --cluster devnet            what it would do and what it costs, sends nothing
//   node tools/send.js --cluster devnet --go       sends it
//   node tools/send.js --cluster devnet --try      sends one small piece and reads it back, as a first test
//
//   --key wallet.json   --rpc https://...   --rps 3.8   --fee 0 (priority fee, lamports a transaction)
//
// Every step is written to state/ before it is taken, so after a stop the same command goes on where it was.
// A transaction is signed again only once its blockhash has expired and the chain does not know it, so no
// part is paid for twice.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Rpc, frame, DATA, INDEX, NOOP, unb58, pool, readPiece } from '../site/chain.js';
import { ROOT, PART, makeModel, release, releaseAddress, manifest, sha, count } from './layout.js';
import { loadKey, buildTx } from './tx.js';

const CLUSTERS = {
  devnet: { rpc: 'https://api.devnet.solana.com', genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG' },
  mainnet: { rpc: 'https://api.mainnet.solana.com', genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' },
  local: { rpc: 'http://127.0.0.1:8899' },
};
const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const has = (n) => process.argv.includes('--' + n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SOL = (l) => (l / 1e9).toFixed(6) + ' SOL';
const stop = (m) => { console.error('\n' + m); process.exit(1); };

const cluster = arg('cluster', ''), C = CLUSTERS[cluster];
if (!C) stop('Say where to: --cluster devnet or --cluster mainnet');
const url = arg('rpc', C.rpc), rps = Number(arg('rps', 3.8)), fee = Number(arg('fee', 0)), program = arg('program', NOOP);
if (!(rps > 0) || !Number.isInteger(fee) || fee < 0) stop('--rps must be above 0 and --fee a whole number');
if (cluster === 'mainnet' && fee > 100000) stop('A priority fee above 100000 lamports a transaction looks like a mistake.');
const key = loadKey(arg('key', 'wallet.json'));
// the public servers count each method on its own, so each kind of call gets its own clock
const rpc = new Rpc(url, { rps: Math.max(1, rps / 2) });

console.log('Getting the files ready ...');
await makeModel();
const rel = release(), addr = releaseAddress(key.address, rel.model);
const parts = rel.pieces.reduce((s, p) => s + count(p.bytes), 0), listTx = count(JSON.stringify(rel.pieces).length + 120 * rel.pieces.length);

// ---- what was done before ------------------------------------------------------------------------------
const dir = path.join(ROOT, 'state');
fs.mkdirSync(dir, { recursive: true });
const log = path.join(dir, cluster + '.' + key.address + '.jsonl');
const S = new Map();             // "hash.part" -> { s signature, h last valid block height, ok }
let spent = 0;
if (fs.existsSync(log)) for (const l of fs.readFileSync(log, 'utf8').split('\n')) {
  if (!l) continue;
  let r;
  try { r = JSON.parse(l); } catch { continue; }            // a line cut off by a crash
  if (r.s) S.set(r.k, { s: r.s, h: r.h, ok: false });
  else if (r.ok && S.get(r.k) && S.get(r.k).s === r.ok) S.get(r.k).ok = true;
}
// one sender at a time, or the same part could be paid for twice: the sender touches this file while it runs
const lock = path.join(dir, cluster + '.lock'), busy = has('go') || has('try');
if (busy) {
  if (fs.existsSync(lock) && Date.now() - fs.statSync(lock).mtimeMs < 25000) { console.error('\nSROK is already being sent in another window, or was a moment ago. Close it and try again in half a minute.'); process.exit(3); }
  const touch = () => fs.writeFileSync(lock, String(process.pid));
  touch(); setInterval(touch, 5000).unref();
  process.on('exit', () => { try { fs.unlinkSync(lock); } catch { /* gone already */ } });
}
const fd = fs.openSync(log, 'a'), write = (o) => fs.writeSync(fd, JSON.stringify(o) + '\n');
const k = (hash, part) => hash.slice(0, 32) + '.' + part;
const done = [...S.values()].filter((r) => r.ok).length, left = Math.max(0, parts + listTx - done), cost = left * (5000 + fee);

// ---- is everything in order ----------------------------------------------------------------------------
const gen = await rpc.call('getGenesisHash').catch((e) => stop('The RPC server does not answer: ' + e.message));
if (C.genesis && gen !== C.genesis) stop('This RPC server is not on ' + cluster + '. Nothing was sent.');
const prog = await rpc.call('getAccountInfo', [program, { encoding: 'base64', dataSlice: { offset: 0, length: 0 } }]);
if (!prog.value || !prog.value.executable) stop('The program ' + program + ' is not on ' + cluster + '. Nothing was sent.');
const have = (await rpc.call('getBalance', [key.address, { commitment: 'confirmed' }])).value;
console.log(`
  network        ${cluster}
  wallet         ${key.address}
  balance        ${SOL(have)}
  pieces         ${rel.pieces.length + 1}
  transactions   ${left} to send${done ? ', ' + done + ' already in blocks' : ''}
  cost           about ${SOL(cost)}
  time           about ${Math.ceil(left / rps / 60)} min at ${rps} a second
  release        ${addr}
`);
const small = rel.pieces.find((p) => p.name === 'canon/01-solana.txt'), need = (has('try') ? count(small.bytes) * (5000 + fee) : cost) + 900000;
if (!has('go') && !has('try')) { console.log('Nothing was sent. Add --try to test with one small piece, --go to send all.'); process.exit(0); }
if (have < need) stop('The wallet needs about ' + SOL(need) + '. Nothing was sent.');
if (has('try')) console.log(`Test: ${count(small.bytes)} transactions, ${SOL(count(small.bytes) * (5000 + fee))}. They count towards the whole.\n`);
if (cluster === 'mainnet' && !has('yes')) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question('This spends real SOL and cannot be undone. Type MAINNET to go on: ');
  rl.close();
  if (a.trim() !== 'MAINNET') stop('Nothing was sent.');
}

// ---- the blockhash, the sender, the confirmer ------------------------------------------------------------
let bh = null, height = 0, quit = false, fault = null;
async function fresh() {
  const r = await rpc.call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
  bh = { hash: r.value.blockhash, last: r.value.lastValidBlockHeight };
  height = r.value.lastValidBlockHeight - 150;
}
await fresh();
const open = new Map();          // signature -> { key, last, wake }
(async () => { while (!quit) { await sleep(6000); await fresh().catch(() => {}); } })();
(async () => {
  while (!quit) {
    const all = [...open.keys()];
    for (let i = 0; i < all.length; i += 256) {
      const some = all.slice(i, i + 256), seen = height;
      try {
        const r = await rpc.call('getSignatureStatuses', [some, { searchTransactionHistory: false }]);
        r.value.forEach((v, j) => {
          const o = open.get(some[j]);
          if (!o) return;
          if (v && v.err) { open.delete(some[j]); o.wake('failed: ' + JSON.stringify(v.err)); }
          else if (v && (v.confirmationStatus === 'confirmed' || v.confirmationStatus === 'finalized')) { open.delete(some[j]); o.wake('ok'); }
          // 20 blocks of grace for a late answer
          else if (!v && seen > o.last + 20 && ++o.missing >= 3) { open.delete(some[j]); o.wake('expired'); }
        });
      } catch (e) { /* asked again on the next round */ }
    }
    await sleep(700);
  }
})();
const watch = (s, last) => new Promise((wake) => open.set(s, { last, wake, missing: 0 }));
// The wallet's own newest 1000 transactions. Public servers are slow to search for signatures one by one.
let book = null;
function history() {
  if (!book || Date.now() - book.at > 4000) book = { at: Date.now(), list: rpc.call('getSignaturesForAddress', [key.address, { limit: 1000, commitment: 'confirmed' }]).then((l) => new Map(l.map((x) => [x.signature, x.err]))) };
  return book.list;
}
// What an earlier run sent without seeing the answer: wait until none of it can land any more, then look it up.
const loose = [...S.entries()].filter(([, r]) => !r.ok);
let found = 0;
if (loose.length) {
  console.log(`  Checking ${loose.length} transactions of the last run ...`);
  const last = Math.max(...loose.map(([, r]) => r.h));
  while (height <= last + 20) { await sleep(3000); await fresh().catch(() => {}); }
  const l = await history();
  for (const [id, r] of loose) if (l.has(r.s) && !l.get(r.s)) { r.ok = true; found++; write({ k: id, ok: r.s }); } else S.delete(id);
  console.log(`  ${found} of them are in blocks, the others go out again.\n`);
}

const t0 = Date.now();
let sent = 0, landed = done + found;
const line = () => {
  const n = parts + listTx, r = sent / ((Date.now() - t0) / 60000 || 1);
  const t = `  ${landed} of about ${n} in blocks  ${(100 * Math.min(1, landed / n)).toFixed(1)}%  ${r.toFixed(0)} a minute  spent ${SOL(spent)}`;
  if (process.stdout.isTTY) process.stdout.write('\r' + t + '   '); else if (landed % 500 === 0) console.log(t);
};

// Sending has one queue. A transaction is signed only when its turn comes, because a blockhash lives 30 seconds.
let nextAt = 0, misses = 0;
async function turn() { const now = Date.now(), at = Math.max(now, nextAt); nextAt = at + 1000 / rps; if (at > now) await sleep(at - now); }
async function post(tx, preflight) {
  let why, wait = 2000;
  try {
    const q = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: [tx, { encoding: 'base64', skipPreflight: !preflight, preflightCommitment: 'confirmed', maxRetries: 5 }] }) });
    if (!q.ok) { why = 'the RPC server answered ' + q.status; wait = q.status === 403 ? 15000 : Math.min(30000, (Number(q.headers.get('retry-after')) || 3) * 1000); }
    else {
      const j = await q.json();
      if (!j.error || /already been processed/i.test(j.error.message)) { misses = 0; return; }
      why = j.error.message;
      if (/insufficient|no record of a prior credit|signature verification|too large/i.test(why)) { const e = new Error(why); e.fatal = true; throw e; }
      if (/blockhash not found/i.test(why)) { misses = 0; return; }
    }
  } catch (e) { if (e.fatal) throw e; why = e.message; }
  nextAt = Math.max(nextAt, Date.now() + wait);
  if (++misses >= 40) { const e = new Error(why); e.again = true; throw e; }
}

// Gets one frame into a block and returns its signature.
async function land(id, data, readonly) {
  let r = S.get(id);
  const yes = (n) => { write({ k: id, ok: r.s }); r.ok = true; landed++; spent += n; line(); return r.s; };
  if (r && r.ok) return r.s;
  for (let n = 0; n < 60 && !fault; n++) {
    await turn();
    const t = buildTx({ key, program, data, blockhash: bh.hash, readonly, fee }), last = bh.last, b64 = t.tx.toString('base64');
    r = { s: t.signature, h: last, ok: false };
    S.set(id, r);
    write({ k: id, s: r.s, h: last });
    let end = null;
    const wait = watch(r.s, last);
    wait.then((x) => { end = x; });
    sent++;
    try {
      await post(b64, landed < 20);
      while (!end && height <= last && !fault) {
        for (let i = 0; i < 60 && !end; i++) await sleep(100);      // 6 seconds, then the same bytes again
        if (!end && height <= last) { await turn(); if (!end) await post(b64, false); }
      }
    } catch (e) { fault = fault || e; throw e; }
    const how = await wait;
    if (how === 'ok' || (how === 'expired' && await history().then((l) => l.has(t.signature) && !l.get(t.signature)))) return yes(5000 + fee);
    if (how !== 'expired') { fault = new Error('a transaction ' + how); throw fault; }
  }
  throw fault || new Error('a transaction did not land after 60 tries');
}

const ids = {};
const gate = { free: Math.max(12, Math.ceil(rps * 6)), queue: [] };                             // transactions on their way at once
const enter = () => (gate.free > 0 ? (gate.free--, Promise.resolve()) : new Promise((r) => gate.queue.push(r)));
const leave = () => { const n = gate.queue.shift(); if (n) n(); else gate.free++; };
const through = async (f) => { await enter(); try { return await f(); } finally { leave(); } };

async function piece(n, bytes) {
  const hash = sha(bytes), np = Math.ceil(bytes.length / PART), sigs = new Array(np);
  await Promise.all(Array.from({ length: np }, (_, i) => through(async () => {
    if (fault) throw fault;
    sigs[i] = await land(k(hash, i), frame(DATA, n, i, np, bytes.subarray(i * PART, (i + 1) * PART)));
  })));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(bytes.length);
  const body = Buffer.concat([size, Buffer.from(hash, 'hex'), ...sigs.map((s) => Buffer.from(unb58(s)))]);
  return through(() => land(k(hash, 'index'), frame(INDEX, n, 0, np, body), [addr]));
}

try {
  if (has('try')) {
    const id = await piece(small.n, rel.body.get(small.n));
    console.log('\n\nSent. Reading it back ...');
    await readPiece(rpc, id, small);
    console.log(`It matches its SHA-256. The test passed.\n\n  https://explorer.solana.com/tx/${id}${cluster === 'mainnet' ? '' : '?cluster=' + cluster}\n\nSend the rest with --go.`);
    process.exit(0);
  }
  await pool(rel.pieces, 6, async (p) => { ids[p.n] = await piece(p.n, rel.body.get(p.n)); });
  const list = manifest(rel, ids, { cluster, publisher: key.address }), id = await piece(rel.pieces.length, list);
  quit = true;
  fs.writeFileSync(path.join(ROOT, 'state', cluster + '.manifest.json'), list);
  const chain = { cluster, publisher: key.address, release: addr, manifest: id, manifest_sha256: sha(list), manifest_bytes: list.length, ids };
  fs.writeFileSync(path.join(ROOT, 'site', 'chain.json'), JSON.stringify(chain) + '\n');
  console.log(`\n\nAll of SROK is on ${cluster}. Spent in this run: ${SOL(spent)}\n\n  manifest  ${id}\n\nThe site's record is in site/chain.json. Read it all back and check it:\n  node tools/fetch.js ${id} --cluster ${cluster}`);
  process.exit(0);
} catch (e) {
  quit = true;
  console.error('\nStopped: ' + e.message + '\nWhat is done is saved. Run the same command to go on.');
  fs.writeFileSync(path.join(dir, 'last-error.txt'), new Date().toISOString() + ' ' + (e.stack || e.message) + '\n');
  process.exit(e.fatal ? 1 : 3);             // 3: worth trying again
}
