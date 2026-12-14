// Keeps Docket to work projects. A repo counts as work only when a git remote matches one of the
// workRemotes patterns in the user's config.json (next to the database, never in this repo).
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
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

// Days with commits by each repo's configured author (user.email) between since and until, inclusive.
// Clones and forks share commits, so each commit counts once however many repos hold it.
export function commitDays(dirs, since, until) {
  const seen = new Set();
  const days = new Map();
  let authored = false;
  for (const dir of dirs) {
    const git = args => execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000, maxBuffer: 64 * 1024 * 1024});
    let email;
    try { email = git(['config', 'user.email']).trim(); } catch { continue; }
    authored = true;
    // No --since: git stops walking at the first older commit, which drops days from rebased or cherry-picked history.
    const author = `<${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}>`;
    for (const line of git(['log', '--all', `--author=${author}`, '--format=%H %ad', '--date=short']).split('\n')) {
      const [hash, day] = line.split(' ');
      if (!day || day < since || day > until || seen.has(hash)) continue;
      seen.add(hash);
      days.set(day, (days.get(day) || 0) + 1);
    }
  }
  return {authored, days};
}

// Logs a "worked" day for each day with your commits in each work project; days already logged are kept as they are.
export async function backfillFromGit(db, {since, until = localDay(), repos, now = new Date()} = {}) {
  checkDay(since, now);
  checkDay(until, now);
  if (since > until) throw new Error('since must be on or before until.');
  const results = [];
  for (const {name, dirs} of repos ?? await workRepos()) {
    const {authored, days} = commitDays(dirs, since, until);
    if (!authored) { results.push({project: name, added: 0, note: 'no git user.email set in its repos'}); continue; }
    let added = 0;
    for (const [day, count] of days) {
      if (addLog(db, {kind: 'worked', project: name, day, text: `${count} ${count === 1 ? 'commit' : 'commits'}`, source: 'git-backfill'}, {now})) added++;
    }
    results.push({project: name, commitDays: days.size, added});
  }
  return results;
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
