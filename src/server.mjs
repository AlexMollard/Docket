// Read-only UI backend: agents write through MCP, this only serves state and the built UI.
import http from 'node:http';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {hoursBetween, localDay, logBetween, openStore, state} from './store.mjs';
import {workProjects} from './scope.mjs';

const PORT = Number(process.env.DOCKET_PORT || 4777);
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const types = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon'};
const db = openStore();

// Checking each Axiom repo runs git, so refresh the work-project list at most once a minute.
let work = {at: 0, names: []};
const workNames = async () => {
  if (Date.now() - work.at > 60000) work = {at: Date.now(), names: await workProjects()};
  return work.names;
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (url.pathname === '/api/state') {
    res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify({...state(db), workProjects: await workNames()}));
    return;
  }
  if (url.pathname === '/api/log' || url.pathname === '/api/hours') {
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!day.test(from || '') || !day.test(to || '')) { res.writeHead(400).end('from and to must be YYYY-MM-DD'); return; }
    const body = url.pathname === '/api/log' ? logBetween(db, from, to) : hoursBetween(db, from, to);
    res.writeHead(200, {'content-type': 'application/json', 'cache-control': 'no-store'}).end(JSON.stringify(body));
    return;
  }
  const file = path.normalize(path.join(dist, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
  if (!file.startsWith(dist + path.sep)) { res.writeHead(403).end(); return; }
  let body;
  try { body = await readFile(file); }
  catch { res.writeHead(404).end('Not found. Run npm run build for the UI.'); return; }
  res.writeHead(200, {'content-type': types[path.extname(file)] || 'application/octet-stream'}).end(body);
}).listen(PORT, '127.0.0.1', () => console.log(`Docket on http://127.0.0.1:${PORT}`));

// Commits made outside agent sessions only show up through backfill. On start, catch up from the last day with a
// recorded commit (60 days back when there is none), so time with the app closed is not lost; then every 15
// minutes read the last two days. It runs git in every work repo, so it runs in its own process.
const yesterday = () => localDay(new Date(Date.now() - 86400000));
const refresh = (since = yesterday()) => {
  execFile(process.execPath, ['--no-warnings', path.join(path.dirname(fileURLToPath(import.meta.url)), 'backfill.mjs'), since, '--commits'],
    {timeout: 600000, windowsHide: true}, error => { if (error) console.error(`Backfill failed: ${error.message}`); });
};
const lastCommitDay = db.prepare("SELECT MAX(day) AS day FROM moments WHERE kind = 'commit'").get().day;
refresh([lastCommitDay || localDay(new Date(Date.now() - 60 * 86400000)), yesterday()].sort()[0]);
setInterval(() => refresh(), 15 * 60000).unref();
