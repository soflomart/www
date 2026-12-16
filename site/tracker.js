import { $, num, el, link, NET, explorer, facts, slab, reader } from '/common.js';
import { readIndex, INDEX, isSig } from '/chain.js';

let rel, chain, grid, rpc, picked = null;
const at = new Map();             // piece number -> { id, slot }
const total = () => rel.pieces.length + 1;

function show() {
  const n = [...at.keys()].length, all = total(), bytes = rel.pieces.reduce((s, p) => s + (at.has(p.n) ? p.bytes : 0), 0);
  $('count').textContent = `${n} of ${all} pieces on chain`;
  $('state').textContent = !chain ? 'All pieces are built and tested. None has been sent yet.'
    : n === all ? `All ${num(rel.bytes)} bytes are in ${NET[chain.cluster]} blocks.` : `${num(bytes)} of ${num(rel.bytes)} bytes. This page follows along by itself.`;
  for (const [k, td] of rows) { const f = rel.files[k], c = f.pieces.filter((i) => at.has(i)).length; td.textContent = `${c} of ${f.pieces.length}`; }
  mrow.textContent = `${at.has(rel.pieces.length) ? 1 : 0} of 1`;
  $('more').replaceChildren();
  if (at.has(rel.pieces.length)) $('more').append(link(explorer('tx', at.get(rel.pieces.length).id, chain.cluster), 'See the manifest transaction'));
  const id = at.has(rel.pieces.length) ? at.get(rel.pieces.length).id : 'MANIFEST_SIGNATURE', net = chain ? chain.cluster : 'devnet';
  $('cmd').textContent = `node tools/fetch.js ${id} --cluster ${net}\ncd restored\ncc -std=gnu11 -O3 -ffp-contract=off -o srok engine/srok.c -lm\n./srok model.srkw tokenizer.srkt "What is the capital of Japan?"`;
  if (picked) detail(picked);
}

function detail(p) {
  picked = p;
  const a = at.get(p.n), box = $('pick');
  box.replaceChildren(el('div', '', el('b', '', grid.name(p)), `, ${num(p.bytes)} bytes`), el('div', '', 'SHA-256 ', el('code', '', p.sha256 || 'known once every other piece is on chain')));
  box.append(a ? el('div', '', a.slot ? `In slot ${num(a.slot)}. ` : 'On chain. ', link(explorer('tx', a.id, chain.cluster), 'See its index transaction')) : el('div', '', 'Not on chain yet.'));
}

const rows = [];
let mrow;
function table() {
  const t = document.querySelector('table');
  for (const g of rel.groups) {
    const b = el('tbody', 'g'), th = el('th', '', g.title, el('span', '', g.about));
    th.colSpan = 3; b.append(el('tr', '', th));
    rel.files.forEach((f, k) => {
      if (f.group !== g.id) return;
      const a = el('a', '', f.name); a.href = '/files/' + f.name;
      const c = el('td', 'r'); rows.push([k, c]);
      b.append(el('tr', '', el('td', '', a), el('td', 'r', num(f.bytes)), c));
    });
    if (g.id === 'front') { mrow = el('td', 'r'); b.append(el('tr', '', el('td', '', 'manifest.json'), el('td', 'r', chain && chain.manifest_bytes ? num(chain.manifest_bytes) : ''), mrow)); }
    t.append(b);
  }
}

const land = (n, id, slot) => { const o = at.get(n); at.set(n, { id, slot: slot || (o && o.slot) }); grid.set(n, 'done'); };

// While the pieces go out: every index names the release address, so new ones show up in its history. An index
// counts only if the publisher paid for it and its hash is the one this release expects.
const seen = new Set();
async function follow() {
  const fresh = [];
  for (let before; ;) {
    const l = await rpc.call('getSignaturesForAddress', [chain.release, { limit: 1000, commitment: 'confirmed', ...(before ? { before } : {}) }]);
    const add = l.filter((x) => !seen.has(x.signature));
    fresh.push(...add.filter((x) => !x.err));
    add.filter((x) => x.err).forEach((x) => seen.add(x.signature));
    if (l.length < 1000 || add.length < l.length) break;
    before = l[l.length - 1].signature;
  }
  const bySha = new Map(rel.pieces.map((p) => [p.sha256, p.n]));
  for (const x of fresh.reverse()) {
    const f = await rpc.get(x.signature).catch((e) => { if (/SROK|version 1|size/.test(e.message)) return null; throw e; });
    seen.add(x.signature);
    if (!f || f.kind !== INDEX || f.payer !== chain.publisher) continue;
    const ix = readIndex(f), n = f.piece === rel.pieces.length ? f.piece : bySha.get(ix.sha256);
    if (n !== undefined) { land(n, x.signature, x.slot); show(); }
  }
}
async function slots() {
  if ([...at.values()].every((a) => a.slot)) return;
  const by = new Map([...at.values()].map((a) => [a.id, a]));
  for (let before, k = 0; k < 5; k++) {
    const l = await rpc.call('getSignaturesForAddress', [chain.release, { limit: 1000, commitment: 'confirmed', ...(before ? { before } : {}) }]);
    for (const x of l) if (by.has(x.signature) && !x.err) by.get(x.signature).slot = x.slot;
    if (l.length < 1000) break;
    before = l[l.length - 1].signature;
  }
}
async function tick() {
  try {
    const s = await rpc.call('getSlot', [{ commitment: 'confirmed' }], { tries: 3 });
    $('net').textContent = `${NET[chain.cluster]}, slot ${num(s)}`;
    if (!chain.manifest) await follow(); else await slots();
    show();
  } catch (e) { $('net').textContent = `${NET[chain.cluster]}: the server is not answering. Trying again.`; }
}

// The token, once site/token.json names one.
fetch('/token.json', { cache: 'no-cache' }).then((r) => r.json()).then(({ mint, fees }) => {
  const ok = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a || '');
  if (!ok(mint) || !ok(fees)) return;
  $('mint').textContent = mint;
  $('pump').href = 'https://pump.fun/coin/' + mint;
  $('fees').textContent = fees; $('fees').href = explorer('address', fees, 'mainnet');
  $('copy').addEventListener('click', async () => { try { await navigator.clipboard.writeText(mint); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'Select and copy it by hand'; } setTimeout(() => { $('copy').textContent = 'Copy'; }, 2000); });
  $('token').hidden = false;
}).catch(() => {});

try {
  ({ rel, chain } = await facts());
  rel.bytes = rel.pieces.reduce((s, p) => s + p.bytes, 0);
  $('n1').textContent = num(total()); $('n2').textContent = num(rel.transactions);
  const last = { n: rel.pieces.length, name: 'manifest.json', group: 'front', part: 1, parts: 1, bytes: chain && chain.manifest_bytes || 0, sha256: chain && chain.manifest_sha256 };
  grid = slab($('cells'), [...rel.pieces, last], detail);
  table();
  if (chain) {
    rpc = reader(chain);
    if (chain.manifest) { for (const [n, id] of Object.entries(chain.ids)) if (isSig(id)) land(+n, id); land(rel.pieces.length, chain.manifest); }
    show();
    tick();
    setInterval(() => { if (!document.hidden) tick(); }, 20000);
  } else { $('net').textContent = 'Not on chain yet'; show(); }
} catch (e) { $('count').textContent = 'The list of pieces did not load'; $('state').textContent = 'Reload the page to try again.'; console.error(e); }
