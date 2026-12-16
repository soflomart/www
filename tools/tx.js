// Keys and version 1 transactions, with nothing but Node.
import fs from 'node:fs';
import { createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { b58, unb58 } from '../site/chain.js';

const PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');

// A key file in the format of the Solana tools: a JSON list of 64 numbers.
export function loadKey(file) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error('cannot read the key file ' + file); }
  if (!Array.isArray(raw) || raw.length !== 64 || raw.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) throw new Error(file + ' is not a Solana key file (a list of 64 numbers)');
  return keyOf(Buffer.from(raw));
}
export function keyOf(b) {
  const key = createPrivateKey({ key: Buffer.concat([PKCS8, b.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
  if (!pub.equals(b.subarray(32))) throw new Error('the two halves of the key file do not belong together');
  return { address: b58(pub), pub, sign: (m) => sign(null, m, key) };
}

// One instruction with data for a program, read-only accounts if given. fee is the priority fee in lamports.
export function buildTx({ key, program, data, blockhash, readonly = [], fee = 0, units = 20000, loaded = 1 << 20 }) {
  const accounts = [key.pub, ...readonly.map(unb58), unb58(program)], prog = accounts.length - 1;
  const head = Buffer.alloc(42), tail = Buffer.alloc(16 + 4 + readonly.length);
  head[0] = 0x81; head[1] = 1; head[2] = 0; head[3] = accounts.length - 1;       // one signer, all others read-only
  head.writeUInt32LE(0b1111, 4);                                                 // priority fee, compute units, loaded data
  head.set(unb58(blockhash), 8);
  head[40] = 1; head[41] = accounts.length;
  tail.writeBigUInt64LE(BigInt(fee), 0); tail.writeUInt32LE(units, 8); tail.writeUInt32LE(loaded, 12);
  tail[16] = prog; tail[17] = readonly.length; tail.writeUInt16LE(data.length, 18);
  readonly.forEach((_, i) => { tail[20 + i] = 1 + i; });
  const msg = Buffer.concat([head, ...accounts, tail, data]), sig = key.sign(msg), tx = Buffer.concat([msg, sig]);
  if (tx.length > 4096) throw new Error('a transaction of ' + tx.length + ' bytes is too big');
  return { signature: b58(sig), raw: sig, tx };
}
