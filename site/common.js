// What both pages share: the list of pieces, the network line and the slab of cells.
import { Rpc } from '/chain.js';

export const $ = (id) => document.getElementById(id);
export const num = (n) => Number(n).toLocaleString('en-US');
export const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
export const link = (href, text) => { const a = el('a', '', text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
export const RPC = { devnet: 'https://api.devnet.solana.com', mainnet: 'https://api.mainnet.solana.com', local: 'http://127.0.0.1:8899' };
export const NET = { devnet: 'Solana devnet', mainnet: 'Solana mainnet', local: 'a local test network' };
export const explorer = (kind, id, cluster) => `https://explorer.solana.com/${kind}/${id}` + (cluster === 'mainnet' ? '' : cluster === 'local' ? '?cluster=custom' : '?cluster=' + cluster);

const json = async (u) => { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u + ' did not load (' + r.status + ')'); return r.json(); };
export async function facts() {
  const [rel, chain] = await Promise.all([json('/release.json'), json('/chain.json')]);
  // the public mainnet server turns browsers away, so chain.json may name another one
  if (chain.cluster && /^https:\/\//.test(chain.rpc || '')) RPC[chain.cluster] = chain.rpc;
  return { rel, chain: chain.cluster ? chain : null };
}

// Follows the release through this site's own reader, api/chain.js.
class ViaSite extends Rpc {
  async call(method, params = []) {
    const q = { getSlot: () => 'm=slot', getSignaturesForAddress: () => 'm=sigs' + (params[1].before ? '&before=' + params[1].before : ''), getTransaction: () => 'm=tx&s=' + params[0] }[method]();
    const r = await fetch('/api/chain?' + q), j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j.result;
  }
}
export const reader = (chain) => (chain.cluster === 'mainnet' && !chain.rpc ? new ViaSite('') : new Rpc(RPC[chain.cluster], { rps: 3.5 }));

const RAMP = [[0, 0, 252, 217], [.16, 8, 225, 224], [.4, 75, 148, 244], [.64, 141, 82, 255], [.86, 210, 30, 252], [1, 244, 6, 246]];
function shade(t) {
  let i = 1;
  while (i < RAMP.length - 1 && t > RAMP[i][0]) i++;
  const a = RAMP[i - 1], b = RAMP[i], k = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
  return `rgb(${[1, 2, 3].map((j) => Math.round(a[j] + (b[j] - a[j]) * k))})`;
}

export const tint = shade;

// One button a piece, in one list or in several that share the colours of their frame.
// set(n, 'done' | '') lights it; onPick gets the piece.
export function slab(lists, onPick, frame) {
  const name = (p) => p.name + (p.parts > 1 ? `, piece ${p.part} of ${p.parts}` : '');
  const cells = new Map(), order = [];
  const choose = (p) => { for (const [n, c] of cells) c.classList.toggle('sel', n === p.n); onPick && onPick(p); };
  for (const { list, pieces } of lists) for (const p of pieces) {
    const b = el('button');
    b.type = 'button'; b.title = name(p); b.setAttribute('aria-label', name(p));
    b.addEventListener('click', () => choose(p));
    list.append(el('li', '', b));
    cells.set(p.n, b); order.push(b);
  }
  const box = frame || lists[0].list;
  const paint = () => {
    const top = box.getBoundingClientRect().top, h = box.offsetHeight - 30;
    for (const c of order) c.style.setProperty('--c', shade(h > 0 ? (c.getBoundingClientRect().top - top) / h : 0));
  };
  new ResizeObserver(paint).observe(box);
  box.addEventListener('keydown', (e) => {
    const i = order.indexOf(document.activeElement), d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (i < 0 || !d || !order[i + d]) return;
    e.preventDefault(); order[i + d].focus();
  });
  return { name, choose, set: (n, st) => { const c = cells.get(n); if (c) c.classList.toggle('done', st === 'done'); } };
}
