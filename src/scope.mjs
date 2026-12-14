// Keeps Docket to work projects. A repo counts as work only when a git remote matches one of the
// workRemotes patterns in the user's config.json (next to the database, never in this repo).
import {execFileSync} from 'node:child_process';
import {createReadStream, existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {addLog, addMoment, checkDay, defaultDbPath, localDay} from './store.mjs';

export const configFile = () => process.env.DOCKET_CONFIG || path.join(path.dirname(defaultDbPath()), 'config.json');

// With no config, nothing counts as work, so nothing personal can slip in by default.
export function workPatterns(file = configFile()) {
  try { return (JSON.parse(readFileSync(file, 'utf8')).workRemotes || []).map(p => new RegExp(p, 'i')); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

export function remotes(dir) {
  try {
    return execFileSync('git', ['-C', dir, 'remote', '-v'], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000})
      .split('\n').map(line => line.split(/\s+/)[1]).filter(Boolean);
  } catch { return []; }
}

// 'work', 'personal' (has remotes, none of them work) or 'none' (not a repo, or no remote).
export function classify(dir, patterns = workPatterns()) {
  const urls = remotes(dir);
  if (!urls.length) return 'none';
  return urls.some(url => patterns.some(p => p.test(url))) ? 'work' : 'personal';
}

// Axiom's project map, minus related projects; null when Axiom isn't installed.
export async function axiomLocate() {
  try {
    const home = process.env.AXIOM_HOME || path.join(os.homedir(), 'Axiom');
    const {loadConfig, locateProjects} = await import(pathToFileURL(path.join(home, 'src', 'memory.mjs')).href);
    const config = await loadConfig();
    return opts => locateProjects(config, opts).filter(location => !location.related);
  } catch { return null; }
}

// Repos for an Axiom location: the folder itself when it is inside a repo, else a same-named
// subfolder repo (F:/game/game). Other repos in a workspace belong in Axiom as additional roots,
// so scratch folders full of clones never count as a project.
export function reposIn(dir) {
  const isRepo = d => {
    try { execFileSync('git', ['-C', d, 'rev-parse', '--git-dir'], {stdio: 'ignore', timeout: 5000}); return true; }
    catch { return false; }
  };
  if (isRepo(dir)) return [dir];
  const inner = path.join(dir, path.basename(dir));
  return existsSync(path.join(inner, '.git')) ? [inner] : [];
}

// Axiom projects with at least one work repo, and every work repo each one has.
export async function workRepos({patterns = workPatterns(), locate} = {}) {
  const find = locate === undefined ? await axiomLocate() : locate;
  if (!find) return [];
  const repos = new Map();
  for (const location of find({})) {
    const dirs = reposIn(location.path).filter(dir => classify(dir, patterns) === 'work');
    if (dirs.length) repos.set(location.name, [...(repos.get(location.name) || []), ...dirs]);
  }
  return [...repos].map(([name, dirs]) => ({name, dirs})).sort((a, b) => a.name.localeCompare(b.name));
}

export async function workProjects(options) {
  return (await workRepos(options)).map(repo => repo.name);
}

// Your commits (each repo's user.email) authored between since and until, inclusive, by local day.
// Rebases, cherry-picks and forks copy a commit under a new hash but keep its author time and subject,
// so that pair identifies a change once however many repos and branches hold it.
export function commits(dirs, since, until) {
  const seen = new Map();
  let authored = false;
  for (const dir of dirs) {
    const git = args => execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, maxBuffer: 64 * 1024 * 1024});
    let email;
    try { email = git(['config', 'user.email']).trim(); } catch { continue; }
    authored = true;
    // No --since: git stops walking at the first older commit, which drops days from rebased or cherry-picked history.
    const author = `<${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`;
    for (const line of git(['log', '--all', `--author=${author}`, '--format=%at%x1f%s']).split('\n')) {
      const [epoch, subject = ''] = line.split('\x1f');
      if (!epoch) continue;
      const at = new Date(Number(epoch) * 1000);
      const day = localDay(at);
      const key = `${epoch} ${subject}`;
      if (day >= since && day <= until && !seen.has(key)) seen.set(key, {key, at, day});
    }
  }
  return {authored, list: [...seen.values()]};
}

// Records your commits as moments, and logs a "worked" day for each day with commits; days already logged are kept.
export async function backfillFromGit(db, {since, until = localDay(), repos, now = new Date()} = {}) {
  checkDay(since, now);
  checkDay(until, now);
  if (since > until) throw new Error('since must be on or before until.');
  const results = [];
  for (const {name, dirs} of repos ?? await workRepos()) {
    const {authored, list} = commits(dirs, since, until);
    if (!authored) { results.push({project: name, added: 0, note: 'no git user.email set in its repos'}); continue; }
    const days = new Map();
    db.exec('BEGIN');
    try {
      for (const c of list) {
        addMoment(db, {kind: 'commit', project: name, at: c.at, ref: c.key});
        days.set(c.day, (days.get(c.day) || 0) + 1);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    let added = 0;
    for (const [day, count] of days) {
      if (addLog(db, {kind: 'worked', project: name, day, text: `${count} ${count === 1 ? 'commit' : 'commits'}`, source: 'git-backfill'}, {now})) added++;
    }
    results.push({project: name, commitDays: days.size, added});
  }
  return results;
}

export const transcriptsDir = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');

const TAIL_BYTES = 2 * 1024 * 1024;

// A prompt is something Alex typed: a top-level user message that is not a tool result or injected context.
const isPrompt = entry => {
  if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) return false;
  const content = entry.message?.content;
  if (typeof content === 'string') return true;
  return Array.isArray(content) && content.some(part => part.type === 'text') && !content.some(part => part.type === 'tool_result');
};

// Records the prompts Alex typed in one Claude Code transcript (JSON lines). Claude's own messages are not his time
// and are skipped. Each message carries its folder, so it is credited to that folder's work project; other folders
// are skipped. With resume, reading starts where the last read stopped. Returns the project days it touched.
export async function ingestTranscript(db, file, {projectFor, since = '0000-00-00', resume = false}) {
  let size;
  try { size = statSync(file).size; } catch { return new Set(); }
  const saved = resume ? db.prepare('SELECT offset FROM ingested WHERE path = ?').get(file)?.offset : undefined;
  let start = saved !== undefined && saved <= size ? saved : 0;
  // The hook has seconds to run: a long session it has never seen is read from its tail, and backfill covers the rest.
  const tail = resume && saved === undefined && size > TAIL_BYTES;
  if (tail) start = size - TAIL_BYTES;
  const touched = new Set();
  if (start >= size) return touched;
  let offset = start;
  let skip = tail;
  const pending = [];
  const lines = createInterface({input: createReadStream(file, {start}), crlfDelay: Infinity});
  for await (const line of lines) {
    // Only complete lines count: a line still being written has no newline yet and is read next time.
    if (offset + Buffer.byteLength(line) + 1 > size) break;
    offset += Buffer.byteLength(line) + 1;
    if (skip) { skip = false; continue; }
    if (!line.slice(0, 400).includes('"type":"user"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!entry.timestamp || !entry.cwd || !entry.uuid || !isPrompt(entry)) continue;
    const at = new Date(entry.timestamp);
    if (Number.isNaN(at.getTime()) || localDay(at) < since) continue;
    const project = await projectFor(entry.cwd);
    if (!project) continue;
    pending.push([project, at, entry]);
  }
  db.exec('BEGIN');
  try {
    for (const [project, at, entry] of pending) {
      addMoment(db, {kind: 'prompt', project, at, ref: entry.uuid});
      touched.add(`${localDay(at)}\u0000${project}`);
    }
    // Only the hook resumes, and only for a work session, so personal transcript paths are never stored.
    if (resume) db.prepare('INSERT INTO ingested (path, offset) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET offset = excluded.offset').run(file, offset);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return touched;
}

// Work project for a folder, cached: a backfill asks about the same few folders thousands of times.
export async function projectResolver({patterns = workPatterns(), locate} = {}) {
  const find = locate === undefined ? await axiomLocate() : locate;
  const cache = new Map();
  return async cwd => {
    if (!cache.has(cwd)) cache.set(cwd, await workProjectFor(cwd, {patterns, locate: find}));
    return cache.get(cwd);
  };
}

// Records prompts from every transcript changed since `since`, and logs a "worked" day for each project day.
export async function backfillTranscripts(db, {since, dir = transcriptsDir(), projectFor, now = new Date()} = {}) {
  checkDay(since, now);
  const resolve = projectFor ?? await projectResolver();
  const sinceTime = new Date(`${since}T00:00:00`).getTime();
  const files = [];
  const walk = d => {
    let entries;
    try { entries = readdirSync(d, {withFileTypes: true}); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl') && statSync(p).mtimeMs >= sinceTime) files.push(p);
    }
  };
  walk(dir);
  const touched = new Set();
  for (const file of files) for (const key of await ingestTranscript(db, file, {projectFor: resolve, since})) touched.add(key);
  const days = new Map();
  let added = 0;
  for (const key of touched) {
    const [day, project] = key.split('\u0000');
    days.set(project, (days.get(project) || 0) + 1);
    if (day <= localDay(now) && addLog(db, {kind: 'worked', project, day, text: 'Agent sessions', source: 'transcripts'}, {now})) added++;
  }
  return {files: files.length, projectDays: Object.fromEntries(days), worked_added: added};
}

// The Axiom project to credit for a session in cwd, or null when it isn't work.
// A folder that is no repo itself (a project workspace) counts when its project has a work repo.
export async function workProjectFor(cwd, {patterns = workPatterns(), locate} = {}) {
  const kind = classify(cwd, patterns);
  if (kind === 'personal') return null;
  const find = locate === undefined ? await axiomLocate() : locate;
  const match = find?.({cwd})[0];
  if (!match) return null;
  if (kind === 'work') return match.name;
  const dirs = find({project: match.project}).flatMap(location => reposIn(location.path));
  return dirs.some(dir => classify(dir, patterns) === 'work') ? match.name : null;
}

// Throws for a session in a personal repo, or a project name Axiom maps to a non-work repo.
export async function assertWork(project, {cwd = process.cwd(), patterns = workPatterns(), locate} = {}) {
  if (classify(cwd, patterns) === 'personal') throw new Error('This session is in a personal repository. Docket only tracks work projects.');
  const find = locate === undefined ? await axiomLocate() : locate;
  if (project && find && find({project}).some(location => classify(location.path, patterns) === 'personal')) {
    throw new Error(`${project} is a personal project. Docket only tracks work projects.`);
  }
}
