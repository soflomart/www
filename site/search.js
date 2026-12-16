// Finds the passage of the canon that fits a question best (BM25), or none.
const STOP = new Set('a an and much many long big make get work are as at be but by can could did do does for from had has have how i if in into is it its me my not of on or should so tell that the their them then there these they this to us was were what when where which who why will with would you your about explain describe please between'.split(' '));
const stem = (w) => w.replace(/(?<=..)(ies)$/, 'y').replace(/(?<=...)(ing|ed|es|s)$/, '').replace(/(?<=...)e$/, '');
export const words = (s) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
const terms = (s) => words(s).filter((w) => !STOP.has(w)).map(stem);

// The sentence that fits best and the one after it. A sentence that begins with a word of the question is likely its answer.
function pick(text, known, idf) {
  const all = text.replace(/\n/g, ' ').match(/.+?[.!?](?=\s|$)\s*/g) || [text];
  let top = 0, high = -1, starts = 0;
  all.forEach((x, i) => {
    const t = terms(x), seen = new Set(t), lead = known.includes(t[0]) && /^(An? |The |In )?\S+ /.test(x) && known.includes(terms(x.split(/\s+/).slice(0, 2).join(' '))[0]);
    const def = lead && /^(An? |The )?\S+( \S+)? (is|are|means|costs|made|created) /.test(x);
    const r = known.reduce((s, w) => s + (seen.has(w) ? idf(w) : 0), 0) + (lead ? 1.6 : 0) + (def ? 2 : 0) + (def && / (is|are) (an?|the) /.test(x) ? 0.6 : 0) - i * 0.05;
    if (r > high) { high = r; top = i; starts = lead ? (def ? (/ (is|are) (an?|the) /.test(x) ? 3.6 : 3) : 1.6) : 0; }
  });
  return { short: all.slice(top, top + 2).join('').trim(), starts };
}

export class Canon {
  constructor(texts) {
    this.texts = texts.map((t) => {
      const [head, ...rest] = t.text.split('\n\n');
      return { name: t.name, title: head.match(/Title: (.*)/)[1], paras: rest.map((p) => p.trim()).filter(Boolean) };
    });
    this.docs = [];
    for (const t of this.texts) t.paras.forEach((p, i) => {
      const c = new Map();
      for (const w of [...terms(p), ...(t.paras.length > 12 ? [] : [...terms(t.title), ...terms(t.title)])]) c.set(w, (c.get(w) || 0) + 1);
      this.docs.push({ t, i, text: p, c, n: [...c.values()].reduce((a, b) => a + b, 0) });
    });
    this.df = new Map();
    for (const d of this.docs) for (const w of d.c.keys()) this.df.set(w, (this.df.get(w) || 0) + 1);
    this.avg = this.docs.reduce((s, d) => s + d.n, 0) / this.docs.length;
    this.flat = ' ' + this.docs.map((d) => words(d.text).join(' ')).join(' | ') + ' ';
  }
  find(question) {
    const q = [...new Set(terms(question))], known = q.filter((w) => this.df.has(w));
    if (!known.length) return null;
    const N = this.docs.length, idf = (w) => Math.log(1 + (N - this.df.get(w) + 0.5) / (this.df.get(w) + 0.5));
    let best = null;
    for (const d of this.docs) {
      let s = 0, hit = 0;
      for (const w of known) {
        const f = d.c.get(w);
        if (!f) continue;
        hit++;
        s += idf(w) * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * d.n / this.avg));
      }
      const title = terms(d.t.title);
      if (title.length && title.every((w) => q.includes(w)) && q.every((w) => title.includes(w))) s += 4 - d.i * 0.5;
      const x = pick(d.text, known, idf);
      s += x.starts;
      if (!best || s > best.score) best = { ...d, score: s, hit, short: x.short, starts: x.starts };
    }
    // weak matches do harm: ask for half of the question's own words and a fair score
    if (best.hit / q.length < 0.5 || (best.hit / q.length === 0.5 && !best.starts) || best.score < 2.6) return null;
    // the model is small: it gets the sentences that fit, not the page
    return { title: best.t.title, name: best.t.name, text: best.text, short: best.short };
  }
  // Is this sentence in the canon word for word?
  has(sentence) { const w = words(sentence); return w.length >= 6 && this.flat.includes(' ' + w.join(' ') + ' '); }
}
export const prompt = (question, hit) => (hit ? 'Text: ' + hit.short + '\n\nQuestion: ' + question + '\nAnswer:' : question);
