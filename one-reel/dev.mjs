// Local preview without the Netlify CLI:  node dev.mjs  ->  http://localhost:8888
// Clip review (local only, never deployed):           http://localhost:8888/review
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import today, { dayNumber } from './netlify/functions/today.mjs';
import icon from './netlify/functions/icon.mjs';

const root = fileURLToPath(new URL('./public/', import.meta.url));
const reviewPage = new URL('./review/index.html', import.meta.url);
const listFile = new URL('./data/reels.mjs', import.meta.url);
const verdictFile = new URL('./data/review.json', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const port = Number(process.env.PORT || 8888);
const tz = process.env.REEL_TZ || 'Australia/Sydney';
const start = process.env.REEL_START || '2026-11-10';

// ---------- review helpers: read the list fresh each time, so edits show up ----------
async function readList() {
  const source = await readFile(listFile, 'utf8');
  const items = [];
  for (const m of source.matchAll(/^\s*'([^']+)',\s*(?:\/\/\s*(.*))?$/gm)) items.push({ id: m[1], note: (m[2] || '').trim() });
  return { source, items };
}
async function readVerdicts() {
  try { return JSON.parse(await readFile(verdictFile, 'utf8')); } catch { return {}; }
}
function todayIndex(n) {
  const startDay = Math.floor(Date.parse(`${start}T00:00:00Z`) / 86_400_000);
  return ((dayNumber(new Date(), tz) - startDay) % n + n) % n;
}
function playsOn(index, tIndex) {
  const d = new Date();
  d.setDate(d.getDate() + (index - tIndex));
  return d.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz });
}
const json = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
async function body(req) { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; }

// One bad request (broken JSON, a file that can't be read) answers with an error instead of killing the server.
createServer((req, res) => handle(req, res).catch((err) => {
  console.error(req.method, req.url, err.message);
  if (!res.headersSent) res.writeHead(err instanceof SyntaxError ? 400 : 500, { 'content-type': 'text/plain' });
  res.end(err instanceof SyntaxError ? 'bad request' : 'server error');
})).listen(port, () => console.log(`http://localhost:${port}   review: http://localhost:${port}/review`));

async function handle(req, res) {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === '/api/today') {
    const r = await today(new Request(url));
    res.writeHead(r.status, Object.fromEntries(r.headers));
    return res.end(await r.text());
  }
  if (url.pathname === '/icon-180.jpg') {
    const r = await icon();
    res.writeHead(r.status, Object.fromEntries(r.headers));
    return res.end(Buffer.from(await r.arrayBuffer()));
  }

  // ---------- clip review ----------
  if (url.pathname === '/review' || url.pathname === '/review/') {
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(await readFile(reviewPage));
  }
  if (url.pathname === '/api/review' && req.method === 'GET') {
    const { items } = await readList();
    const verdicts = await readVerdicts();
    const t = todayIndex(items.length);
    return json(res, {
      today: t,
      items: items.map((x, i) => ({ ...x, position: i + 1, playsOn: i > t ? playsOn(i, t) : 'already played', past: i <= t, verdict: verdicts[x.id] || null })),
    });
  }
  if (url.pathname === '/api/review' && req.method === 'POST') {
    const { id, verdict } = await body(req);
    const verdicts = await readVerdicts();
    if (verdict === 'keep' || verdict === 'cut') verdicts[id] = verdict; else delete verdicts[id];
    await writeFile(verdictFile, JSON.stringify(verdicts, null, 2) + '\n');
    return json(res, { ok: true });
  }
  if (url.pathname === '/api/review/apply' && req.method === 'POST') {
    // Remove clips marked "cut" that come after today. Earlier ones stay so today's reel doesn't move.
    const { source, items } = await readList();
    const verdicts = await readVerdicts();
    const t = todayIndex(items.length);
    let n = -1, removed = 0;
    const kept = source.split('\n').filter((line) => {
      const m = line.match(/^\s*'([^']+)',/);
      if (!m) return true;
      n += 1;
      if (n > t && verdicts[m[1]] === 'cut') { removed += 1; return false; }
      return true;
    });
    if (removed) await writeFile(listFile, kept.join('\n'));
    return json(res, { removed });
  }

  const file = join(root, normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('not found'); }
}
