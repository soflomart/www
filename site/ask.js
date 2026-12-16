import { $, num, el, link, RPC, NET, explorer, facts, slab } from '/common.js';
import { Rpc, sha256, readPiece, readFile } from '/chain.js';
import { Canon, prompt } from '/search.js';

const TIPS = ['What is SROK?', 'What is Alpenglow?', 'How long is a slot?', 'How is SROK stored?', 'What is the capital of Japan?', 'Write a short poem about the sea'];
let rel, chain, grid, canon, worker, busy = false, got = 0, want = 0, home = {};
const need = () => rel.files.filter((f) => f.group === 'model' || f.group === 'canon');
const fail = (m) => { $('err').textContent = m; $('err').hidden = !m; };
const mb = (n) => (n / 1e6).toFixed(1);
function count(n) { got += n; $('lcount').textContent = `${mb(got)} of ${mb(want)} MB`; }

// ---- two ways to the same bytes --------------------------------------------------------------------------
const CACHE = 'srok-1';
async function fromSite(f) {
  const key = '/files/' + f.name + '?' + f.sha256.slice(0, 16), box = self.caches ? await caches.open(CACHE).catch(() => null) : null;
  const kept = box && await box.match(key).catch(() => null), r = kept || await fetch(key);
  if (!r.ok) throw new Error(f.name + ' did not load (' + r.status + ')');
  const out = new Uint8Array(f.bytes), rd = r.body.getReader();
  let at = 0, next = 0, from = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (value) {
      if (at + value.length > out.length) throw new Error(f.name + ' is longer than it should be');
      out.set(value, at); at += value.length; count(value.length);
    }
    while (next < f.pieces.length && at >= from + rel.pieces[f.pieces[next]].bytes) {
      const p = rel.pieces[f.pieces[next]];
      if (await sha256(out.subarray(from, from + p.bytes)) !== p.sha256) { if (box) box.delete(key); throw new Error('Piece ' + p.part + ' of ' + f.name + ' does not match its SHA-256. Nothing was run. Reload the page to try again.'); }
      grid.set(p.n, 'done'); from += p.bytes; next++;
    }
    if (done) break;
  }
  if (next < f.pieces.length) throw new Error(f.name + ' stopped halfway. Reload the page to try again.');
  if (box && !kept) box.put(key, new Response(out)).catch(() => {});
  return out;
}
async function fromChain() {
  const url = $('rpc').value.trim();
  if (!/^https?:\/\//.test(url)) throw new Error('Enter the address of a Solana RPC server that keeps old transactions.');
  const open = url === RPC[chain.cluster], rpc = new Rpc(url, open ? { rps: 3.8, width: 10 } : { rps: 45, width: 48 });
  $('lstate').textContent = 'Reading the manifest';
  const m = await readPiece(rpc, chain.manifest, { sha256: chain.manifest_sha256, bytes: chain.manifest_bytes });
  const list = JSON.parse(new TextDecoder().decode(m.bytes)).files;
  $('lstate').textContent = 'Reading transactions from ' + new URL(url).host;
  const out = {};
  for (const f of need()) {
    const g = list.find((x) => x.name === f.name);
    if (!g || g.sha256 !== f.sha256) throw new Error(f.name + ' in the manifest is not the one this page knows');
    const n = new Map(g.pieces.map((p, i) => [p.id, f.pieces[i]]));
    out[f.name] = await readFile(rpc, g, count, (p) => grid.set(n.get(p.id), 'done'));
  }
  return out;
}

// The second set of texts. Each file is one piece, with its own hash.
async function extra(chained) {
  const list = rel.more || [], out = new Array(list.length), take = async (f, i) => {
    const r = await fetch('/files/' + f.name);
    if (!r.ok) throw new Error(f.name + ' did not load (' + r.status + ')');
    const b = new Uint8Array(await r.arrayBuffer());
    if (await sha256(b) !== f.sha256) throw new Error(f.name + ' does not match its SHA-256. Nothing was run. Reload the page to try again.');
    count(b.length); out[i] = { name: f.name, text: new TextDecoder().decode(b) };
  };
  if (chained) {
    const url = $('rpc').value.trim(), rpc = new Rpc(url, url === RPC[chain.cluster] ? { rps: 3.8, width: 4 } : { rps: 45, width: 16 });
    for (const [i, f] of list.entries()) {
      const p = await readPiece(rpc, f.id, { sha256: f.sha256, bytes: f.bytes });
      count(f.bytes); out[i] = { name: f.name, text: new TextDecoder().decode(p.bytes) };
    }
  } else for (let i = 0; i < list.length; i += 8) await Promise.all(list.slice(i, i + 8).map((f, k) => take(f, i + k)));
  return out;
}

async function load(chained) {
  fail(''); got = 0;
  want = [...need(), ...(rel.more || [])].reduce((s, f) => s + f.bytes, 0);
  $('gate').hidden = true; $('load').hidden = false;
  $('lstate').textContent = 'Loading and checking'; count(0);
  try {
    let files = {};
    if (chained) files = await fromChain();
    else for (const f of need()) files[f.name] = await fromSite(f);
    const second = await extra(chained);
    $('lcount').textContent = 'Every piece matches its hash';
    const texts = Object.keys(files).filter((n) => n.startsWith('canon/')).map((n) => ({ name: n, text: new TextDecoder().decode(files[n]) }));
    canon = new Canon([...texts, ...second]);
    const wasm = new Uint8Array(await (await fetch('/srok.wasm')).arrayBuffer());
    worker = new Worker('/worker.js');
    worker.onerror = () => fail('The model stopped. Reload the page to start it again.');
    await new Promise((ok, no) => {
      worker.onmessage = ({ data: d }) => {
        if (d.unpack) $('lstate').textContent = `Unpacking layer ${d.unpack} of ${d.of}`;
        if (d.error) no(new Error(d.error));
        if (d.ready) ok();
      };
      worker.postMessage({ load: { wasm, model: files['model.srkw'], tokenizer: files['tokenizer.srkt'] } }, [files['model.srkw'].buffer, files['tokenizer.srkt'].buffer]);
    });
    $('lstate').textContent = 'SROK is running on your device';
    $('room').hidden = false; $('q').focus({ preventScroll: true });
    document.body.dataset.ready = '1';
  } catch (e) { $('gate').hidden = false; $('lcount').textContent = 'Not loaded'; $('lstate').textContent = ''; fail(e.message === 'Failed to fetch' ? 'The server did not answer. Try again, or use another one.' : e.message); console.error(e); }
}

// ---- asking --------------------------------------------------------------------------------------------------
function mark(box, text) {              // sentences that stand in the texts word for word
  box.replaceChildren();
  let n = 0;
  for (const s of text.match(/.+?(?:[.!?](?=\s|$)\s*|$)|\n+/gs) || []) { if (canon.has(s)) { box.append(el('mark', '', s)); n++; } else box.append(s); }
  return n;
}
function lock(on) { busy = on; $('go').textContent = on ? 'Stop' : 'Ask'; for (const b of $('tips').children) b.disabled = on; }

function ask(q) {
  q = q.trim();
  if (!q || busy) return;
  lock(true); fail('');
  const hit = $('look').checked ? canon.find(q) : null;
  const say = el('div', 'say'), meta = el('div', 'meta', 'Reading the question'), one = el('article', 'one', el('h2', '', q), say, meta);
  if (hit) {
    const b = el('blockquote', '', hit.text.includes(hit.short) ? hit.text : hit.short), id = home[hit.name];
    b.append(document.createElement('br'), id ? link(explorer('tx', id, chain.cluster), `From "${hit.title}", read it on chain`) : link('/files/' + hit.name, `From "${hit.title}"`));
    one.append(b);
  }
  $('talk').prepend(one);
  let text = '';
  worker.onmessage = ({ data: d }) => {
    if (d.reading) meta.textContent = `Reading, ${d.reading} of ${d.of} tokens`;
    if (d.text) { text += d.text; say.textContent = text.trimStart(); meta.textContent = 'Writing'; }
    if (d.error) { meta.textContent = ''; fail(d.error); lock(false); }
    if (d.done) {
      const n = mark(say, text.trim());
      meta.textContent = (d.tokens ? `${d.tokens} tokens at ${(d.tokens / (d.ms / 1000)).toFixed(0)} a second. ` : 'Stopped. ') + (n ? 'Coloured sentences are word for word from the texts.' : d.tokens ? 'SROK wrote this itself. Check it before you use it.' : '');
      lock(false);
    }
  };
  worker.postMessage({ ask: { system: 'You are a helpful AI assistant named SROK', question: prompt(q, hit), text: hit && hit.short, temp: hit ? Math.min(+$('temp').value, 0.2) : +$('temp').value,
    top_p: 0.9, penalty: hit ? Math.min(+$('pen').value, 1.05) : +$('pen').value, length: +$('len').value, seed: (+$('seed').value || 0) } });
}

$('form').addEventListener('submit', (e) => { e.preventDefault(); if (busy) worker.postMessage({ stop: true }); else { ask($('q').value); $('q').value = ''; } });
for (const t of TIPS) { const b = el('button', '', t); b.type = 'button'; b.addEventListener('click', () => ask(t)); $('tips').append(b); }
for (const [a, b] of [['temp', 'o-temp'], ['pen', 'o-pen'], ['len', 'o-len']]) { const f = () => { $(b).textContent = $(a).value; }; $(a).addEventListener('input', f); f(); }
$('fast').addEventListener('click', () => load(false));
$('slow').addEventListener('click', () => load(true));

try {
  ({ rel, chain } = await facts());
  const inUse = new Set(need().flatMap((f) => f.pieces));
  grid = slab([{ list: $('cells'), pieces: rel.pieces.filter((p) => inUse.has(p.n)) }]);
  $('lcount').textContent = `${inUse.size} pieces, not loaded yet`;
  $('net').textContent = chain && chain.manifest ? 'On ' + NET[chain.cluster] : 'Not on chain yet';
  $('fast').disabled = false;
  if (chain && chain.manifest) {
    for (const f of rel.files) if (f.group === 'canon') home[f.name] = chain.ids[f.pieces[0]];
    for (const f of rel.more || []) home[f.name] = f.id;
    const tx = need().reduce((s, f) => s + Math.ceil(f.bytes / 3894) + f.pieces.length, 0);
    $('slow').disabled = false; $('rpcbox').hidden = false; const own = chain.cluster === 'mainnet' && !chain.rpc;
    $('rpc').value = own ? '' : RPC[chain.cluster]; $('rpc').placeholder = 'https://';
    $('slowtext').textContent = own ? `Reads ${num(tx)} transactions through a Solana RPC server of your choice. The public one does not answer browsers.` : `Reads ${num(tx)} transactions. The public server allows about 4 a second, so that takes ${Math.round(tx / 3.8 / 60)} minutes. With your own RPC server it takes a few.`;
  }
} catch (e) { fail('The list of pieces did not load. Reload the page to try again.'); console.error(e); }
