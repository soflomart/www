// Makes a new wallet just for this job and prints its address. The key stays in the file wallet.json.
import fs from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { loadKey } from './tx.js';

const file = process.argv[2] || 'wallet.json';
if (!fs.existsSync(file)) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const s = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32), p = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  fs.writeFileSync(file, JSON.stringify([...s, ...p]), { mode: 0o600, flag: 'wx' });
  console.log('Made a new wallet in ' + file + '. Show that file to nobody.');
}
console.log('Address: ' + loadKey(file).address);
