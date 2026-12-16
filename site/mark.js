// The letter S of the logo, cut into one slanted cell for each piece. It fills once when the page opens.
const SLANT = 0.235;

export async function load() {
  const svg = new DOMParser().parseFromString(await (await fetch('/favicon.svg')).text(), 'image/svg+xml');
  return svg.querySelector('path').getAttribute('d');
}

export function drawMark(cv, pieces, tint, { hover, pick }) {
  const ctx = cv.getContext('2d'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let cells = [], box = null, on = () => false, over = -1, start = 0, size = 0;

  // The largest cells that still give one to every piece; the ones that sit least inside the letter are dropped.
  function cut(d) {
    const path = new Path2D(d), g = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), q = document.createElementNS(g.namespaceURI, 'path');
    g.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden'; q.setAttribute('d', d); g.append(q); document.body.append(g);
    const b = q.getBBox(); g.remove();
    box = b;
    const test = document.createElement('canvas').getContext('2d');
    const grid = (w) => {
      const h = w * 1.12, out = [], rows = Math.round(b.height / h), hh = b.height / rows;
      for (let r = 0; r < rows; r++) {
        const y = b.y + r * hh, off = (b.y + b.height - y - hh / 2) * SLANT;
        for (let x = b.x - w * 2; x < b.x + b.width + w; x += w) {
          const left = x + off - b.height * SLANT / 2;
          let hit = 0;
          for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) { const v = (j + .5) / 5; if (test.isPointInPath(path, left + w * (i + .5) / 5 + (.5 - v) * hh * SLANT, y + hh * v, 'evenodd')) hit++; }
          if (hit >= 12) out.push({ x: left, y, w, h: hh, hit, r });
        }
      }
      return out;
    };
    let lo = 4, hi = 80;
    for (let k = 0; k < 22; k++) { const m = (lo + hi) / 2; if (grid(m).length >= pieces.length) lo = m; else hi = m; }
    const all = grid(lo), spare = all.length - pieces.length;
    if (spare > 0) { const drop = new Set([...all].sort((a, c) => a.hit - c.hit).slice(0, spare)); cells = all.filter((c) => !drop.has(c)); } else cells = all;
  }

  function frame(now) {
    if (!start) start = now;
    const k = cv.width / (box.width + 40), t = calm ? 1 : Math.min(1, (now - start) / 1500), upto = cells.length * (1 - (1 - t) ** 2);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.setTransform(k, 0, 0, k, (20 - box.x) * k, (20 - box.y) * k);
    cells.forEach((c, i) => {
      const gap = c.w * .13, s = c.h * SLANT / 2, lit = i < upto && on(pieces[i].n);
      ctx.beginPath();
      ctx.moveTo(c.x + gap / 2 + s, c.y + gap / 2); ctx.lineTo(c.x + c.w - gap / 2 + s, c.y + gap / 2);
      ctx.lineTo(c.x + c.w - gap / 2 - s, c.y + c.h - gap / 2); ctx.lineTo(c.x + gap / 2 - s, c.y + c.h - gap / 2); ctx.closePath();
      ctx.globalAlpha = lit ? 1 : .2;
      ctx.fillStyle = i === over ? '#fff' : tint((c.y + c.h / 2 - box.y) / box.height);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    if (t < 1) requestAnimationFrame(frame);
  }
  const draw = () => { if (box) requestAnimationFrame(frame); };
  const fit = () => {
    if (!box) return;
    const w = cv.clientWidth, d = Math.min(3, devicePixelRatio || 1);
    if (w === size) return;
    size = w; cv.width = w * d; cv.height = w * d * (box.height + 40) / (box.width + 40); draw();
  };
  const find = (e) => {
    if (!box) return -1;
    const r = cv.getBoundingClientRect(), k = (box.width + 40) / r.width, x = (e.clientX - r.left) * k + box.x - 20, y = (e.clientY - r.top) * k + box.y - 20;
    return cells.findIndex((c) => { const s = (.5 - (y - c.y) / c.h) * c.h * SLANT; return y >= c.y && y < c.y + c.h && x >= c.x + s && x < c.x + c.w + s; });
  };
  cv.addEventListener('pointermove', (e) => { const i = find(e); if (i !== over) { over = i; cv.style.cursor = i < 0 ? '' : 'pointer'; hover(i < 0 ? null : pieces[i]); draw(); } });
  cv.addEventListener('pointerleave', () => { over = -1; hover(null); draw(); });
  cv.addEventListener('click', (e) => { const i = find(e); if (i >= 0) pick(pieces[i]); });
  load().then((d) => { cut(d); cv.style.aspectRatio = `${box.width + 40} / ${box.height + 40}`; new ResizeObserver(fit).observe(cv); fit(); }).catch(() => { cv.parentNode.hidden = true; });
  return { update(f) { on = f; draw(); } };
}
