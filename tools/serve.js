// Shows public/ at http://localhost:3000
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './layout.js';
const root = path.join(ROOT, 'public'), T = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8', '.c': 'text/plain', '.h': 'text/plain' };
http.createServer((q, r) => {
  let p = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  let f = path.join(root, p);
  if (!path.extname(f)) f += '.html';
  if (!f.startsWith(root + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); r.end('not found'); return; }
  r.writeHead(200, { 'content-type': T[path.extname(f)] || 'application/octet-stream', 'content-length': fs.statSync(f).size });
  fs.createReadStream(f).pipe(r);
}).listen(Number(process.env.PORT || 3000), () => console.log('http://localhost:' + (process.env.PORT || 3000)));
