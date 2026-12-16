// Builds site/srok.wasm from engine/srok.c with a pinned Zig compiler, when the file is not there. The same
// compiler gives the same bytes everywhere, so the result is held to a known SHA-256. Linux x86-64 only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { ROOT, sha } from './layout.js';

const ZIG = { url: 'https://files.pythonhosted.org/packages/59/e3/2a34676370a11c36b7cd04ffb2439c1089c0530cf4b01408c77cf7f8d9c3/ziglang-0.17.1-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.musllinux_1_1_x86_64.whl',
  sha256: 'ea6cc5d87b033cf0aedfbc8f9549a908cae6c50ac31f1698188fa48a74524b54' };
const WASM = '165f5a498d8fd8a7f32f0200296cdf9309a8dddedb6060922564ab76c4566a11';

export async function makeWasm(say = console.log) {
  const out = path.join(ROOT, 'site', 'srok.wasm');
  if (fs.existsSync(out) && sha(fs.readFileSync(out)) === WASM) return;
  if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('site/srok.wasm is missing or changed. Take it from the SROK archive.');
  say('Building the engine with Zig 0.17.1 ...');
  const r = await fetch(ZIG.url), b = Buffer.from(await r.arrayBuffer());
  if (!r.ok || sha(b) !== ZIG.sha256) throw new Error('the Zig compiler did not download');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zig-'));
  let e = b.length - 22;
  while (b.readUInt32LE(e) !== 0x06054b50) e--;
  for (let i = 0, at = b.readUInt32LE(e + 16); i < b.readUInt16LE(e + 10); i++) {
    const nl = b.readUInt16LE(at + 28), name = b.toString('utf8', at + 46, at + 46 + nl), to = path.resolve(dir, name);
    if (!name.endsWith('/') && to.startsWith(dir + path.sep)) {
      const lo = b.readUInt32LE(at + 42), from = lo + 30 + b.readUInt16LE(lo + 26) + b.readUInt16LE(lo + 28), raw = b.subarray(from, from + b.readUInt32LE(at + 20));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, b.readUInt16LE(at + 10) === 8 ? zlib.inflateRawSync(raw) : raw);
    }
    at += 46 + nl + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
  }
  const zig = path.join(dir, 'ziglang', 'zig'), tmp = path.join(dir, 'o.wasm');
  fs.chmodSync(zig, 0o755);
  execFileSync(zig, ['cc', '--target=wasm32-freestanding', '-O3', '-msimd128', '-ffp-contract=off', '-DSROK_WASM', '-nostdlib', '-fno-builtin', '-Wl,--no-entry', '-Wl,--strip-all', '-Wl,-z,stack-size=262144', '-o', tmp, 'srok.c'],
    { cwd: path.join(ROOT, 'engine'), stdio: 'inherit', env: { ...process.env, ZIG_GLOBAL_CACHE_DIR: path.join(dir, 'cache'), ZIG_LOCAL_CACHE_DIR: path.join(dir, 'cache') } });
  const w = fs.readFileSync(tmp);
  if (sha(w) !== WASM) throw new Error('the engine came out different from the known one');
  fs.writeFileSync(out, w);
  fs.rmSync(dir, { recursive: true, force: true });
}
