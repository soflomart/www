// Reads three things from Solana for the tracker, so that browsers the public server turns away can follow along:
//   ?m=slot   the newest slot      ?m=sigs[&before=]   the index transactions of this release     ?m=tx&s=SIGNATURE   one of them
//   ?m=mint  whether the token in site/token.json exists yet
// It answers for this release only, reads only, and the answers are cached for every visitor.
import fs from 'node:fs';

const chain = JSON.parse(fs.readFileSync(new URL('../site/chain.json', import.meta.url), 'utf8'));
const { mint } = JSON.parse(fs.readFileSync(new URL('../site/token.json', import.meta.url), 'utf8'));
const TOKENS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
const URLS = { mainnet: 'https://api.mainnet.solana.com', devnet: 'https://api.devnet.solana.com' };
const url = process.env.SOLANA_RPC || URLS[chain.cluster];

async function rpc(method, params) {
  let last = 'no answer';
  for (let k = 0; k < 4; k++) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(8000) }).catch((e) => ({ ok: false, status: e.name }));
    if (r.ok) { const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; }
    last = 'the Solana server answered ' + r.status;
    await new Promise((x) => setTimeout(x, 500 * 2 ** k));
  }
  throw new Error(last);
}

export default async function handler(req, res) {
  const q = new URL(req.url, 'http://x').searchParams, m = q.get('m'), s = q.get('s') || q.get('before') || '';
  const send = (code, body, age) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.setHeader('cache-control', age ? `public, max-age=0, s-maxage=${age}, stale-while-revalidate=${age}` : 'no-store'); res.end(JSON.stringify(body)); };
  if (!url || !chain.release) return send(404, { error: 'not on chain yet' });
  if (s && !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s)) return send(400, { error: 'not a signature' });
  try {
    if (m === 'slot') return send(200, { result: await rpc('getSlot', [{ commitment: 'confirmed' }]) }, 5);
    if (m === 'mint') {
      const a = mint && (await rpc('getAccountInfo', [mint, { encoding: 'base64', commitment: 'confirmed' }])).value;
      return send(200, { result: { mint, live: !!a && TOKENS.includes(a.owner) } }, 10);
    }
    if (m === 'sigs') {
      const l = await rpc('getSignaturesForAddress', [chain.release, { limit: 1000, commitment: 'confirmed', ...(s ? { before: s } : {}) }]);
      return send(200, { result: l.map((x) => ({ signature: x.signature, slot: x.slot, err: x.err ? 1 : null })) }, 10);
    }
    if (m === 'tx' && s) {
      const t = await rpc('getTransaction', [s, { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
      if (!t) return send(200, { result: null });
      return send(200, { result: { slot: t.slot, blockTime: t.blockTime, meta: { err: t.meta && t.meta.err ? 1 : null }, transaction: t.transaction } }, 31536000);
    }
    return send(400, { error: 'unknown question' });
  } catch (e) { return send(502, { error: e.message }); }
}
