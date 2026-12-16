// Everything SROK needs to read itself back from Solana. Works in a browser and in Node, no dependencies.
// The layout is described in SPEC.txt, section 1.

const ABC = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const VAL = new Map([...ABC].map((c, i) => [c, i]));

export function b58(bytes) {
  const d = [0];
  for (const b of bytes) {
    let c = b;
    for (let i = 0; i < d.length; i++) { c += d[i] << 8; d[i] = c % 58; c = (c / 58) | 0; }
    while (c) { d.push(c % 58); c = (c / 58) | 0; }
  }
  let s = '';
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) s += '1';
  if (d.length === 1 && d[0] === 0) return s;
  for (let i = d.length - 1; i >= 0; i--) s += ABC[d[i]];
  return s;
}

export function unb58(s) {
  const d = [];
  for (const ch of s) {
    let c = VAL.get(ch);
    if (c === undefined) throw new Error('not base58');
    for (let i = 0; i < d.length; i++) { c += d[i] * 58; d[i] = c & 255; c >>= 8; }
    while (c) { d.push(c & 255); c >>= 8; }
  }
  for (let i = 0; i < s.length && s[i] === '1'; i++) d.push(0);
  return new Uint8Array(d.reverse());
}

export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export const sha256 = async (b) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', b)));
export const isSig = (s) => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(s);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the frame around every piece of data ------------------------------------------------------------
// "SROK", version 1, kind, u16 piece, u16 part, u16 parts. Kind 0 carries bytes of a piece. Kind 1 is the
// piece's index: u32 size, 32 bytes of SHA-256, then the 64-byte signature of each part in order.
export const HEAD = 12, DATA = 0, INDEX = 1;
export const NOOP = 'noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV';

export function frame(kind, piece, part, parts, body) {
  const b = new Uint8Array(HEAD + body.length), v = new DataView(b.buffer);
  b.set([0x53, 0x52, 0x4f, 0x4b, 1, kind]);
  v.setUint16(6, piece, true); v.setUint16(8, part, true); v.setUint16(10, parts, true);
  b.set(body, HEAD);
  return b;
}
export function unframe(b) {
  if (b.length < HEAD || b[0] !== 0x53 || b[1] !== 0x52 || b[2] !== 0x4f || b[3] !== 0x4b || b[4] !== 1) return null;
  const v = new DataView(b.buffer, b.byteOffset);
  return { kind: b[5], piece: v.getUint16(6, true), part: v.getUint16(8, true), parts: v.getUint16(10, true), body: b.subarray(HEAD) };
}

// Reads a version 1 transaction (SIMD-0385): the message first, the signatures after it.
export function parseTx(b) {
  if (b[0] !== 0x81) throw new Error('not a version 1 transaction');
  const v = new DataView(b.buffer, b.byteOffset), signers = b[1], mask = v.getUint32(4, true), ni = b[40], na = b[41];
  let at = 42;
  const keys = [];
  for (let i = 0; i < na; i++, at += 32) keys.push(b58(b.subarray(at, at + 32)));
  if ((mask & 3) === 3) at += 8;
  for (const bit of [4, 8, 16]) if (mask & bit) at += 4;
  const heads = [];
  for (let i = 0; i < ni; i++, at += 4) heads.push([b[at], b[at + 1], v.getUint16(at + 2, true)]);
  const ins = heads.map(([p, n, len]) => { at += n; const data = b.subarray(at, at + len); at += len; return { program: keys[p], data }; });
  if (at + 64 * signers !== b.length) throw new Error('a transaction of the wrong size');
  return { payer: keys[0], keys, ins, signature: b58(b.subarray(at, at + 64)) };
}

const unb64 = (s) => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(s);
  const t = atob(s), b = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
  return b;
};

// ---- a patient RPC client ----------------------------------------------------------------------------
export class Rpc {
  constructor(url, { rps = 8, width = 12, tries = 9, timeout = 20000 } = {}) {
    Object.assign(this, { url, gap: 1000 / rps, width, tries, timeout, next: 0, id: 0, calls: 0 });
  }
  async call(method, params = [], { tries = this.tries } = {}) {
    let fault;
    for (let k = 0; k < tries; k++) {
      const now = Date.now(), at = Math.max(now, this.next);
      this.next = at + this.gap;
      if (at > now) await sleep(at - now);
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), this.timeout);
      let wait = Math.min(15000, 400 * 2 ** k) * (0.7 + Math.random() * 0.6);
      try {
        this.calls++;
        const r = await fetch(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
          body: JSON.stringify({ jsonrpc: '2.0', id: ++this.id, method, params }) });
        if (r.status === 429 || r.status >= 500) {
          const ra = Number(r.headers.get('retry-after'));
          if (ra > 0 && ra < 60) wait = ra * 1000;
          this.next = Math.max(this.next, Date.now() + wait);
          throw new Error('the RPC server answered ' + r.status);
        }
        if (!r.ok) { const e = new Error('the RPC server answered ' + r.status); e.final = true; throw e; }
        const j = await r.json();
        if (j.error) {
          const e = new Error(method + ': ' + j.error.message);
          e.code = j.error.code; e.data = j.error.data;
          e.final = ![429, -32005, -32004, -32603, -32014, -32016].includes(e.code);
          throw e;
        }
        return j.result;
      } catch (e) {
        if (e.final) throw e;
        fault = e;
        if (k < tries - 1) await sleep(wait);
      } finally { clearTimeout(timer); }
    }
    throw fault;
  }
  // One transaction's SROK frame, with who paid for it and the block that holds it.
  async get(sig) {
    if (!isSig(sig)) throw new Error('not a transaction signature: ' + sig);
    for (let k = 0; ; k++) {
      const t = await this.call('getTransaction', [sig, { encoding: 'base64', commitment: 'confirmed', maxSupportedTransactionVersion: 1 }]);
      if (t) {
        if (t.meta && t.meta.err) throw new Error('transaction ' + sig + ' failed');
        const tx = parseTx(unb64(t.transaction[0]));
        if (tx.signature !== sig) throw new Error('the RPC server gave another transaction');
        const f = tx.ins.map((i) => unframe(i.data)).find(Boolean);
        if (!f) throw new Error('transaction ' + sig + ' holds no SROK data');
        return { ...f, payer: tx.payer, slot: t.slot, time: t.blockTime };
      }
      if (k >= 4) throw new Error('the RPC server does not have transaction ' + sig + '. Try one that keeps old blocks.');
      await sleep(800 * (k + 1));
    }
  }
}

export async function pool(items, width, job) {
  let i = 0, fault = null;
  const run = async () => { while (i < items.length && !fault) { const k = i++; try { await job(items[k], k); } catch (e) { fault = fault || e; } } };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, run));
  if (fault) throw fault;
}

export function readIndex(f) {
  if (f.kind !== INDEX || f.body.length !== 36 + 64 * f.parts || !f.parts) throw new Error('not a piece index');
  const v = new DataView(f.body.buffer, f.body.byteOffset);
  return { bytes: v.getUint32(0, true), sha256: hex(f.body.subarray(4, 36)), sigs: Array.from({ length: f.parts }, (_, i) => b58(f.body.subarray(36 + 64 * i, 100 + 64 * i))) };
}

// One piece by the signature of its index. Its SHA-256 is checked before it is returned.
export async function readPiece(rpc, id, want, onPart) {
  const top = await rpc.get(id), ix = readIndex(top);
  if (want && (ix.sha256 !== want.sha256 || ix.bytes !== want.bytes)) throw new Error('piece ' + id + ' is not the one the manifest names');
  if (ix.bytes > 4096 * ix.sigs.length) throw new Error('piece ' + id + ' states a wrong size');
  const out = new Uint8Array(ix.bytes), parts = new Array(ix.sigs.length);
  await pool(ix.sigs, rpc.width, async (s, i) => {
    const f = await rpc.get(s);
    if (f.kind !== DATA || f.part !== i || f.parts !== ix.sigs.length) throw new Error('part ' + i + ' of ' + id + ' is out of place');
    parts[i] = f.body;
    if (onPart) onPart(f.body.length);
  });
  let at = 0;
  for (const p of parts) { if (at + p.length > out.length) throw new Error('piece ' + id + ' is too long'); out.set(p, at); at += p.length; }
  if (at !== out.length || await sha256(out) !== ix.sha256) throw new Error('piece ' + id + ' does not match its SHA-256');
  return { bytes: out, index: top, sha256: ix.sha256 };
}

export async function readManifest(rpc, id) {
  const p = await readPiece(rpc, id);
  return { manifest: JSON.parse(new TextDecoder().decode(p.bytes)), piece: p };
}

// A whole file of the manifest, its pieces joined and checked again.
export async function readFile(rpc, file, onPart, onPiece) {
  const out = new Uint8Array(file.bytes), at = [];
  let n = 0;
  for (const c of file.pieces) { at.push(n); n += c.bytes; }
  if (n !== file.bytes) throw new Error(file.name + ' has pieces of the wrong size');
  await pool(file.pieces, Math.max(1, Math.ceil(rpc.width / 6)), async (c, i) => {
    const p = await readPiece(rpc, c.id, c, onPart);
    out.set(p.bytes, at[i]);
    if (onPiece) onPiece(c, p);
  });
  if (await sha256(out) !== file.sha256) throw new Error(file.name + ' does not match its SHA-256');
  return out;
}
