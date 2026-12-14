// Keeps Docket to work projects. A repo counts as work only when a git remote matches one of the
// workRemotes patterns in the user's config.json (next to the database, never in this repo).
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {defaultDbPath} from './store.mjs';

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
export async function workProjects({patterns = workPatterns(), locate} = {}) {
  const find = locate === undefined ? await axiomLocate() : locate;
  if (!find) return [];
  const names = new Set();
  for (const location of find({})) {
    if (names.has(location.name)) continue;
    const dirs = [location.path, path.join(location.path, path.basename(location.path))];
    if (dirs.some(dir => classify(dir, patterns) === 'work')) names.add(location.name);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

// Throws for a session in a personal repo, or a project name Axiom maps to a non-work repo.
export async function assertWork(project, {cwd = process.cwd(), patterns = workPatterns(), locate} = {}) {
  if (classify(cwd, patterns) === 'personal') throw new Error('This session is in a personal repository. Docket only tracks work projects.');
  const find = locate === undefined ? await axiomLocate() : locate;
  if (project && find && find({project}).some(location => classify(location.path, patterns) === 'personal')) {
    throw new Error(`${project} is a personal project. Docket only tracks work projects.`);
  }
}
