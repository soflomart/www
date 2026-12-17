import { $, num, el, link, NET, explorer, facts, slab, reader, tint } from '/common.js';
import { drawMark } from '/mark.js';
import { readIndex, INDEX, isSig } from '/chain.js';

let rel, chain, grid, rpc, picked = null;
const at = new Map();             // piece number -> { id, slot }
const total = () => rel.pieces.length + 1;

let mark = null, total_bytes = 0;
function show() {
  const n = at.size, all = total(), bytes = rel.pieces.reduce((s, p) => s + (at.has(p.n) ? p.bytes : 0), 0) + (at.has(rel.pieces.length) ? chain.manifest_bytes || 0 : 0);
  const where = [...at.values()].map((a) => a.slot).filter(Boolean), full = n === all;
  $('done').textContent = num(n); $('all').textContent = num(all);
  $('c-done').textContent = num(n); $('c-none').textContent = num(all - n);
  $('count').textContent = !chain ? 'Not sent yet' : full ? 'All on Solana' : 'Going out';
  $('state').textContent = !chain ? 'All pieces are built and tested. None has been sent yet.'
    : full ? `All ${num(all)} pieces sit in ${NET[chain.cluster]} blocks` + (where.length === all ? `, slots ${num(Math.min(...where))} to ${num(Math.max(...where))}` : '') + '. The page checks every hash before it runs a byte.'
      : 'This page follows along by itself. A cell lights up once a block holds its piece.';
  const part = 100 * bytes / total_bytes;
  $('fill').style.width = bytes ? `max(8px, ${part.toFixed(2)}%)` : '0'; $('meter').setAttribute('aria-valuenow', part.toFixed(0));
  $('bytes').textContent = `${num(bytes)} of ${num(total_bytes)} bytes in Solana blocks`;
  for (const [k, td] of rows) { const f = rel.files[k], c = f.pieces.filter((i) => at.has(i)).length; td.textContent = `${c} of ${f.pieces.length}`; }
  mrow.textContent = `${at.has(rel.pieces.length) ? 1 : 0} of 1`;
  for (const g of groups) g.count.textContent = `${g.pieces.filter((p) => at.has(p.n)).length} of ${g.pieces.length}`;
  const m = at.get(rel.pieces.length), links = [];
  if (m) links.push(link(explorer('tx', m.id, chain.cluster), 'the manifest'));
  if (chain) links.push(link(explorer('address', chain.release, chain.cluster), 'all index transactions'), link(explorer('address', chain.publisher, chain.cluster), 'the wallet that sent it'));
  $('more').replaceChildren(...links);
  const id = m ? m.id : 'MANIFEST_SIGNATURE', net = chain ? chain.cluster : 'devnet';
  $('cmd').textContent = `node tools/fetch.js ${id} --cluster ${net}\ncd restored\ncc -std=gnu11 -O3 -ffp-contract=off -o srok engine/srok.c -lm\n./srok model.srkw tokenizer.srkt "What is the capital of Japan?"`;
  for (const [k, tr] of every) {
    const a = at.get(k);
    if (a && tr.dataset.slot !== String(a.slot || 0)) { tr.dataset.slot = a.slot || 0; tr.children[3].textContent = a.slot ? num(a.slot) : 'on chain'; tr.children[4].replaceChildren(link(explorer('tx', a.id, chain.cluster), a.id.slice(0, 8) + '…')); }
  }
  if (mark) mark.update((k) => at.has(k));
  if (picked) detail(picked);
}

function detail(p) {
  picked = p;
  const a = at.get(p.n), box = $('pick');
  box.replaceChildren(el('div', '', el('b', '', grid.name(p)), `, ${num(p.bytes)} bytes, piece ${num(p.n + 1)} of ${num(total())}`), el('div', '', 'SHA-256 ', el('code', '', p.sha256 || 'known once every other piece is on chain')));
  box.append(a ? el('div', '', a.slot ? `In slot ${num(a.slot)}. ` : 'On chain. ', link(explorer('tx', a.id, chain.cluster), 'See its index transaction')) : el('div', '', 'Not on chain yet.'));
}

const groups = [], every = new Map();
function pieces(last) {
  const list = [...rel.pieces, last];
  for (const g of rel.groups) {
    const mine = list.filter((p) => p.group === g.id), ul = el('ul', 'cells'), count = el('span', 'gcount');
    groups.push({ list: ul, pieces: mine, count });
    $('groups').append(el('div', 'group', el('div', 'ghead', el('h3', '', g.title), count, el('span', 'gabout', g.about)), ul));
  }
  grid = slab(groups, detail, $('groups'));
  for (const p of list) {
    const tr = el('tr', '', el('td', 'r', num(p.n + 1)), el('td', '', grid.name(p)), el('td', 'r', num(p.bytes)), el('td', '', 'not sent'), el('td'));
    every.set(p.n, tr); $('rows').append(tr);
  }
  mark = drawMark($('mark'), list, tint, { name: grid.name, hover: (p) => { $('cap').textContent = p ? grid.name(p) : 'Each cell is one piece of the model'; }, pick: (p) => { grid.choose(p); $('pick').scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); } });
}

const rows = [];
let mrow;
function table() {
  const t = $('files');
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
  const look = async () => {            // the page notices the launch by itself
    const live = await fetch('/api/chain?m=mint').then((r) => r.json()).then((j) => !!j.result && j.result.mint === mint && j.result.live, () => false);
    if (!live) return setTimeout(look, document.hidden ? 60000 : 15000);
    $('token-live').hidden = false;
    $('tstate').textContent = 'Live on Solana'; $('pump').hidden = false;
    $('twarn').textContent = 'This is the only address of the SROK token. Anything else with the name is fake.';
  };
  look();
}).catch(() => {});

try {
  ({ rel, chain } = await facts());
  rel.bytes = rel.pieces.reduce((s, p) => s + p.bytes, 0);
  $('n1').textContent = num(total()); $('n2').textContent = num(chain && chain.transactions || rel.transactions);
  const last = { n: rel.pieces.length, name: 'manifest.json', group: 'front', part: 1, parts: 1, bytes: chain && chain.manifest_bytes || 0, sha256: chain && chain.manifest_sha256 };
  total_bytes = rel.bytes + last.bytes;
  $('f-bytes').firstChild.textContent = num(total_bytes) + ' bytes'; $('f-tx').textContent = `in ${chain && chain.manifest ? '' : 'about '}${num(chain && chain.transactions || rel.transactions)} transactions`;
  pieces(last);
  table();
  if (rel.more && chain) {
    const c2 = await (await fetch('/chain2.json', { cache: 'no-cache' })).json();
    $('s-say').append(`SROK looks things up in these ${num(rel.more.length)} texts too. They went to Solana after the first release, in ${num(c2.transactions)} transactions with `, link(explorer('tx', c2.manifest, c2.cluster), 'a manifest of their own'), '. Pick one to see its transaction.');
    $('topics').append(...rel.more.map((f) => el('li', '', link(explorer('tx', f.id, c2.cluster), f.title))));
    $('second').hidden = false;
  }
  if (chain) {
    rpc = reader(chain);
    if (chain.manifest) { for (const [n, id] of Object.entries(chain.ids)) if (isSig(id)) land(+n, id); land(rel.pieces.length, chain.manifest); }
    show();
    tick();
    setInterval(() => { if (!document.hidden) tick(); }, 20000);
  } else { $('net').textContent = 'Not on chain yet'; show(); }
} catch (e) { $('count').textContent = 'The list of pieces did not load'; $('state').textContent = 'Reload the page to try again.'; console.error(e); }
