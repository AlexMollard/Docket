// Keeps Docket to work projects. A repo counts as work only when a git remote matches one of the
// workRemotes patterns in the user's config.json (next to the database, never in this repo).
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {addLog, checkDay, defaultDbPath, localDay} from './store.mjs';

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

// Axiom projects whose repo is work: the mapped folder itself, or a same-named repo inside it (F:/game/game).
export async function workRepos({patterns = workPatterns(), locate} = {}) {
  const find = locate === undefined ? await axiomLocate() : locate;
  if (!find) return [];
  const repos = new Map();
  for (const location of find({})) {
    if (repos.has(location.name)) continue;
    const dir = [location.path, path.join(location.path, path.basename(location.path))].find(d => classify(d, patterns) === 'work');
    if (dir) repos.set(location.name, dir);
  }
  return [...repos].map(([name, dir]) => ({name, dir})).sort((a, b) => a.name.localeCompare(b.name));
}

export async function workProjects(options) {
  return (await workRepos(options)).map(repo => repo.name);
}

// Days with commits by the repo's configured author (user.email) between since and until, inclusive.
export function commitDays(dir, since, until) {
  const git = args => execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, maxBuffer: 64 * 1024 * 1024});
  let email;
  try { email = git(['config', 'user.email']).trim(); } catch { return {email: null, days: new Map()}; }
  // No --since: git stops walking at the first older commit, which drops days from rebased or cherry-picked history.
  const author = `<${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`;
  const out = git(['log', '--all', `--author=${author}`, '--format=%ad', '--date=short']);
  const days = new Map();
  for (const day of out.split('\n').filter(d => d && d >= since && d <= until)) days.set(day, (days.get(day) || 0) + 1);
  return {email, days};
}

// Logs a "worked" day for each day with your commits in each work repo; days already logged are kept as they are.
export async function backfillFromGit(db, {since, until = localDay(), repos, now = new Date()} = {}) {
  checkDay(since, now);
  checkDay(until, now);
  if (since > until) throw new Error('since must be on or before until.');
  const results = [];
  for (const {name, dir} of repos ?? await workRepos()) {
    const {email, days} = commitDays(dir, since, until);
    if (!email) { results.push({project: name, added: 0, note: 'no git user.email set in this repo'}); continue; }
    let added = 0;
    for (const [day, count] of days) {
      if (addLog(db, {kind: 'worked', project: name, day, text: `${count} ${count === 1 ? 'commit' : 'commits'}`, source: 'git-backfill'}, {now})) added++;
    }
    results.push({project: name, commitDays: days.size, added});
  }
  return results;
}

// Throws for a session in a personal repo, or a project name Axiom maps to a non-work repo.
export async function assertWork(project, {cwd = process.cwd(), patterns = workPatterns(), locate} = {}) {
  if (classify(cwd, patterns) === 'personal') throw new Error('This session is in a personal repository. Docket only tracks work projects.');
  const find = locate === undefined ? await axiomLocate() : locate;
  if (project && find && find({project}).some(location => classify(location.path, patterns) === 'personal')) {
    throw new Error(`${project} is a personal project. Docket only tracks work projects.`);
  }
}
