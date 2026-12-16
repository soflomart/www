// Turns SmolLM2-135M-Instruct (Q4_1 GGUF, Apache 2.0, by Hugging Face) into model.srkw and tokenizer.srkt.
// The 4-bit numbers of the layers are kept as they are, under a prefix code; the two scale values of each
// group of 32 are rounded, and the embedding goes from 8 bits to a step of 0.2 RMS. See SPEC.txt, 2 and 3.
const LD = 16, ZS = 4, EMB_STEP = 0.2, EMB_GROUP = 64;

const half = (h) => {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
};
const even = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };

export function readGguf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), td = new TextDecoder();
  let at = 4;
  const u32 = () => { at += 4; return v.getUint32(at - 4, true); };
  const u64 = () => { at += 8; return Number(v.getBigUint64(at - 8, true)); };
  const str = () => { const n = u64(); at += n; return td.decode(b.subarray(at - n, at)); };
  const rd = { 0: () => v.getUint8(at++), 1: () => v.getInt8(at++), 2: () => { at += 2; return v.getUint16(at - 2, true); }, 3: () => { at += 2; return v.getInt16(at - 2, true); },
    4: u32, 5: () => { at += 4; return v.getInt32(at - 4, true); }, 6: () => { at += 4; return v.getFloat32(at - 4, true); }, 7: () => !!v.getUint8(at++), 8: str,
    9: () => { const t = u32(), n = u64(); return Array.from({ length: n }, () => rd[t]()); }, 10: u64, 11: u64, 12: () => { at += 8; return v.getFloat64(at - 8, true); } };
  if (td.decode(b.subarray(0, 4)) !== 'GGUF' || u32() !== 3) throw new Error('not a GGUF 3 file');
  const nt = u64(), nk = u64(), meta = {}, tensors = {};
  for (let i = 0; i < nk; i++) { const k = str(); meta[k] = rd[u32()](); }
  for (let i = 0; i < nt; i++) { const name = str(), nd = u32(), shape = Array.from({ length: nd }, u64), type = u32(), off = u64(); tensors[name] = { shape, type, off }; }
  const al = meta['general.alignment'] || 32, base = Math.ceil(at / al) * al;
  for (const t of Object.values(tensors)) {
    const n = t.shape.reduce((a, c) => a * c, 1), size = { 0: 4 * n, 3: n / 32 * 20, 8: n / 32 * 34 }[t.type];
    if (size === undefined) throw new Error('a tensor type this tool does not know: ' + t.type);
    t.n = n; t.data = b.subarray(base + t.off, base + t.off + size);
  }
  return { meta, tensors };
}

function lengths(cnt, cap = 15) {
  const used = [...cnt.keys()].filter((i) => cnt[i]);
  if (used.length === 1) return cnt.map(() => 0);
  let c = cnt.slice();
  for (;;) {
    const out = cnt.map(() => 0);
    let heap = used.map((i) => [c[i], i, [i]]);
    const less = (a, b) => a[0] - b[0] || a[1] - b[1];
    heap.sort(less);
    while (heap.length > 1) {
      const a = heap.shift(), b = heap.shift(), m = [a[0] + b[0], Math.min(a[1], b[1]), a[2].concat(b[2])];
      for (const i of m[2]) out[i]++;
      let k = 0;
      while (k < heap.length && less(heap[k], m) < 0) k++;
      heap.splice(k, 0, m);
    }
    if (Math.max(...out) <= cap) return out;
    c = c.map((x) => (x ? Math.floor(x / 2) + 1 : 0));
  }
}

function stream(vals) {
  let lo = Infinity, hi = -Infinity;
  for (const x of vals) { if (x < lo) lo = x; if (x > hi) hi = x; }
  const S = hi - lo + 1, cnt = new Array(S).fill(0);
  for (const x of vals) cnt[x - lo]++;
  const len = lengths(cnt), one = S === 1, head = Buffer.alloc(8 + S + 4);
  head.writeInt32LE(lo, 0); head.writeUInt16LE(S, 4); head.writeUInt16LE(one ? 0 : 0xffff, 6);
  len.forEach((l, i) => { head[8 + i] = l; });
  if (one) return [head];
  const code = new Array(S).fill(0);
  let c = 0, prev = 0, bits = 0;
  for (const i of [...len.keys()].filter((i) => len[i]).sort((a, b) => len[a] - len[b] || a - b)) { c <<= len[i] - prev; code[i] = c++; prev = len[i]; }
  cnt.forEach((n, i) => { bits += n * len[i]; });
  const out = Buffer.alloc(Math.ceil(bits / 8));
  let acc = 0, nb = 0, at = 0;
  for (const x of vals) {
    const s = x - lo;
    acc = (acc << len[s]) | code[s]; nb += len[s];
    while (nb >= 8) { nb -= 8; out[at++] = acc >> nb; acc &= (1 << nb) - 1; }
  }
  if (nb) out[at++] = acc << (8 - nb);
  head.writeUInt32LE(out.length, 8 + S);
  return [head, out];
}

const u32s = (...a) => { const b = Buffer.alloc(4 * a.length); a.forEach((x, i) => b.writeUInt32LE(x, 4 * i)); return b; };

export function packModel(gguf) {
  const { meta: M, tensors: T } = readGguf(gguf), g = (k) => M['llama.' + k], out = [];
  const D = g('embedding_length'), L = g('block_count'), V = g('vocab_size');
  const fl = Buffer.alloc(8);
  fl.writeFloatLE(g('attention.layer_norm_rms_epsilon'), 0); fl.writeFloatLE(g('rope.freq_base'), 4);
  out.push(Buffer.from('SRKW'), u32s(1, D, g('feed_forward_length'), L, g('attention.head_count'), g('attention.head_count_kv'), V, g('context_length')), fl);
  const norm = (n) => out.push(Buffer.from(T[n].data));
  const mat = (n) => {
    const t = T[n], [cols, rows] = t.shape, b = t.data, G = t.n / 32, ld = new Int32Array(G), z = new Int32Array(G), q = new Uint8Array(t.n);
    for (let i = 0; i < G; i++) {
      const o = i * 20, d = Math.max(half(b[o] | b[o + 1] << 8), 1e-9), m = half(b[o + 2] | b[o + 3] << 8);
      ld[i] = even(Math.log2(d) * LD);
      z[i] = Math.max(-127, Math.min(127, even(m / d * ZS)));
      for (let k = 0; k < 16; k++) { q[i * 32 + k] = b[o + 4 + k] & 15; q[i * 32 + 16 + k] = b[o + 4 + k] >> 4; }
    }
    out.push(u32s(rows, cols, 32), ...stream(ld), ...stream(z), ...stream(q));
  };
  { // the embedding, stored in the GGUF file as blocks of one half float and 32 bytes
    const b = T['token_embd.weight'].data, G = V * D / EMB_GROUP, ld = new Int32Array(G), q = new Int8Array(V * D), w = new Float64Array(EMB_GROUP);
    const s8 = new Int8Array(b.buffer, b.byteOffset, b.length);
    for (let i = 0; i < G; i++) {
      let sum = 0;
      for (let h = 0; h < EMB_GROUP / 32; h++) {
        const o = (i * EMB_GROUP / 32 + h) * 34, s = half(b[o] | b[o + 1] << 8);
        for (let k = 0; k < 32; k++) { const x = s * s8[o + 2 + k]; w[h * 32 + k] = x; sum += x * x; }
      }
      ld[i] = even(Math.log2(Math.sqrt(sum / EMB_GROUP) * EMB_STEP + 1e-9) * LD);
      const st = 2 ** (ld[i] / LD);
      for (let k = 0; k < EMB_GROUP; k++) q[i * EMB_GROUP + k] = Math.max(-63, Math.min(63, even(w[k] / st)));
    }
    out.push(u32s(V, D, EMB_GROUP), ...stream(ld), ...stream(new Int32Array(G)), ...stream(q));
  }
  for (let l = 0; l < L; l++) {
    const p = `blk.${l}.`;
    norm(p + 'attn_norm.weight');
    for (const n of ['attn_q', 'attn_k', 'attn_v', 'attn_output']) mat(p + n + '.weight');
    norm(p + 'ffn_norm.weight');
    for (const n of ['ffn_gate', 'ffn_down', 'ffn_up']) mat(p + n + '.weight');
  }
  norm('output_norm.weight');

  const toks = M['tokenizer.ggml.tokens'], merges = M['tokenizer.ggml.merges'], kind = M['tokenizer.ggml.token_type'];
  const u2b = new Map();
  for (let b = 0, n = 0; b < 256; b++) u2b.set((b >= 33 && b < 127) || (b >= 161 && b < 173) || b >= 174 ? b : 256 + n++, b);
  const id = new Map(toks.map((t, i) => [t, i]));
  const tk = [Buffer.from('SRKT'), u32s(1, toks.length, merges.length)];
  toks.forEach((t, i) => { const raw = kind[i] !== 1 ? Buffer.from(t) : Buffer.from([...t].map((c) => u2b.get(c.codePointAt(0)))); tk.push(Buffer.from([kind[i] !== 1 ? 1 : 0, raw.length]), raw); });
  for (const m of merges) { const [a, c] = m.split(' '), b = Buffer.alloc(6); b.writeUInt16LE(id.get(a), 0); b.writeUInt16LE(id.get(c), 2); b.writeUInt16LE(id.get(a + c), 4); tk.push(b); }
  return { model: Buffer.concat(out), tokenizer: Buffer.concat(tk), params: Object.values(T).reduce((a, t) => a + t.n, 0),
    config: { dim: D, layers: L, heads: g('attention.head_count'), kv_heads: g('attention.head_count_kv'), ffn: g('feed_forward_length'), vocab: V, context: g('context_length') } };
}
