// Runs the model off the main thread. In: {load: {wasm, model, tokenizer}}, {ask: {...}}, {stop}. Out: see post().
let x = null, stop = false, last = [], buf = 0, ids = 0, recent = 0;
const MAX = 12000;
const post = (m) => self.postMessage(m);
const breathe = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); });
const put = (b) => {
  const p = x.srok_alloc(b.length + 16);
  if (!p) throw new Error('not enough memory for the model');
  new Uint8Array(x.memory.buffer).set(b, p);
  return p;
};

async function load({ wasm, model, tokenizer }) {
  const { instance } = await WebAssembly.instantiate(wasm, {});
  x = instance.exports;
  if (x.srok_open(put(model), model.length, 1024) !== 0) throw new Error('the weights do not open');
  let left = 1, n = 0;
  while (left > 0) {
    left = x.srok_layer(); n++;
    if (left < 0) throw new Error('the weights are damaged');
    post({ unpack: n, of: n + left });
    await breathe();
  }
  if (x.srok_tokenizer(put(tokenizer), tokenizer.length) < 0) throw new Error('the tokenizer does not open');
  buf = x.srok_alloc(MAX); ids = x.srok_alloc(4 * 4096); recent = x.srok_alloc(256);
  post({ ready: true });
}

function encode(s) {
  const b = new TextEncoder().encode(s).subarray(0, MAX);
  new Uint8Array(x.memory.buffer).set(b, buf);
  const n = x.srok_encode(buf, b.length, ids, 4096, 0);
  if (n < 0) throw new Error('that is too long');
  return [...new Int32Array(x.memory.buffer, ids, n)];
}
// The marks are put in as tokens, so nothing a person types can pass for one.
const START = 1, END = 2;
const turn = (who, text) => [START, ...encode(who + '\n' + text), END, ...encode('\n')];

// Holds the answer to its source: words of the text get a head start, and the word that follows the longest
// stretch just copied from there gets a bigger one.
function ground(text, said) {
  const s = new Float32Array(x.memory.buffer, x.srok_scores(), 49152);
  let best = 0, next = [];
  for (const t of text.set) s[t] += 1.5;
  for (const run of text.runs) for (let i = 0; i < run.length; i++) {
    let n = 0;
    while (n < 12 && n < i && n < said.length && run[i - 1 - n] === said[said.length - 1 - n]) n++;
    if (said.length ? n === 0 : i > 0) continue;
    if (n > best) { best = n; next = []; }
    if (n === best) next.push(run[i]);
  }
  for (const t of new Set(next)) s[t] += Math.min(6, 2 + best);
  s[END] += 1.5;
}

async function ask({ system, text, question, temp, top_p, penalty, length, seed }) {
  stop = false;
  const room = x.srok_ctx() - Math.min(length, 400) - 8, pre = turn('system', system);
  let q = turn('user', question);
  if (pre.length + q.length > room) q = [...q.slice(0, room - pre.length - 2), END, ...encode('\n')];
  const all = [...pre, ...q, START, ...encode('assistant\n')];
  let same = 0;
  while (same < all.length - 1 && same < last.length && all[same] === last[same]) same++;
  x.srok_rewind(same);
  x.srok_seed(seed >>> 0);
  last = all.slice(0, same);
  const t0 = performance.now();
  for (let i = same; i < all.length; i++) {
    x.srok_feed(all[i], i === all.length - 1 ? 1 : 0);
    last.push(all[i]);
    if (i % 8 === 7) { post({ reading: i + 1 - same, of: all.length - same }); await breathe(); if (stop) { post({ done: true, tokens: 0, ms: 0 }); return; } }
  }
  const t1 = performance.now(), dec = new TextDecoder();
  let n = 0;
  const out = [];
  let said = '';
  const src = text ? { runs: [encode(text), encode(' ' + text)] } : null;
  if (src) src.set = new Set(src.runs.flat().filter((t) => x.srok_text_len(t) > 1));
  for (; n < length && !stop; n++) {
    if (src) ground(src, out);
    const id = x.srok_pick(temp, top_p, penalty, recent, Math.min(n, 64));
    if (x.srok_special(id)) break;
    new Int32Array(x.memory.buffer, recent, 64)[n % 64] = id;
    const t = dec.decode(new Uint8Array(x.memory.buffer, x.srok_text(id), x.srok_text_len(id)), { stream: true });
    post({ text: t });
    last.push(id); out.push(id);
    if (src) { said += t; if (n >= 5 && /[.!?]$/.test(said) && (said.length >= text.length * 0.8 || text.includes(said.trim()) && text.endsWith(said.trim()))) { n++; break; } }
    if (x.srok_feed(id, 1) < 0) break;
    await breathe();
  }
  post({ done: true, tokens: n, ms: performance.now() - t1, read_ms: t1 - t0, read: all.length - same });
}

self.onmessage = async (e) => {
  try {
    if (e.data.stop) stop = true;
    else if (e.data.load) await load(e.data.load);
    else if (e.data.ask) await ask(e.data.ask);
  } catch (err) { post({ error: err.message || String(err) }); }
};
