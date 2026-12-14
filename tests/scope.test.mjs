import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertWork, backfillFromGit, classify, workPatterns, workProjectFor, workProjects} from '../src/scope.mjs';
import {addLog, logBetween, openStore} from '../src/store.mjs';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'docket-scope-'));
const repo = (name, remote) => {
  const dir = path.join(tmp, name);
  execFileSync('git', ['init', '-q', dir]);
  if (remote) execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', remote]);
  return dir;
};
const work = repo('work', 'git@git:Studio/game.git');
const workSlash = repo('work-slash', 'git@git:/Studio/tools.git');
const personal = repo('personal', 'https://github.com/someone/hobby.git');
const bare = repo('bare');
const nested = repo(path.join('outer', 'outer'), 'git@git:Studio/outer.git');
const patterns = [/^git@git:\/?Studio\//i];

test('lists Axiom projects whose repo, or same-named inner repo, is work', async () => {
  const all = [
    {name: 'Game', path: work}, {name: 'Game', path: personal}, {name: 'Tools', path: workSlash},
    {name: 'Hobby', path: personal}, {name: 'Outer', path: path.join(tmp, 'outer')}, {name: 'Scratch', path: tmp},
  ];
  assert.deepEqual(await workProjects({patterns, locate: () => all}), ['Game', 'Outer', 'Tools']);
  assert.deepEqual(await workProjects({patterns, locate: null}), []);
});

test('backfills worked days from your own commits only, keeping existing days', async () => {
  const dir = repo('history', 'git@git:Studio/history.git');
  const git = (args, env = {}) => execFileSync('git', ['-C', dir, ...args], {env: {...process.env, ...env}});
  git(['config', 'user.email', 'me@studio.test']);
  git(['config', 'user.name', 'Me']);
  const commit = (day, email) => git(['commit', '-q', '--allow-empty', '-m', day],
    {GIT_AUTHOR_DATE: `${day}T10:00:00`, GIT_COMMITTER_DATE: `${day}T10:00:00`, GIT_AUTHOR_EMAIL: email});
  commit('2026-12-01', 'me@studio.test');
  commit('2026-12-01', 'me@studio.test');
  commit('2026-12-02', 'someone@studio.test');
  commit('2026-12-03', 'me@studio.test');
  commit('2026-11-20', 'me@studio.test');
  const db = openStore(':memory:');
  const now = new Date('2026-12-15T10:00:00');
  addLog(db, {kind: 'worked', project: 'History', text: 'hook', day: '2026-12-03'}, {now});
  // A second clone shares those commits and adds one of its own: shared commits count once.
  const clone = path.join(tmp, 'history-clone');
  execFileSync('git', ['clone', '-q', dir, clone]);
  execFileSync('git', ['-C', clone, 'config', 'user.email', 'me@studio.test']);
  execFileSync('git', ['-C', clone, 'commit', '-q', '--allow-empty', '-m', 'fork'],
    {env: {...process.env, GIT_AUTHOR_DATE: '2026-12-04T10:00:00', GIT_COMMITTER_DATE: '2026-12-04T10:00:00', GIT_AUTHOR_EMAIL: 'me@studio.test', GIT_AUTHOR_NAME: 'Me', GIT_COMMITTER_NAME: 'Me', GIT_COMMITTER_EMAIL: 'me@studio.test'}});
  const result = await backfillFromGit(db, {since: '2026-12-01', until: '2026-12-15', repos: [{name: 'History', dirs: [dir, clone]}], now});
  assert.deepEqual(result, [{project: 'History', commitDays: 3, added: 2}]);
  assert.deepEqual(logBetween(db, '2026-11-01', '2026-12-31').map(l => [l.day, l.text]), [['2026-12-01', '2 commits'], ['2026-12-03', 'hook'], ['2026-12-04', '1 commit']]);
  await assert.rejects(backfillFromGit(db, {since: '2026-12-20', repos: [], now}), /future/);
});

test('credits sessions in work repos and in workspaces whose project has one', async () => {
  const workspace = path.join(tmp, 'outer');
  const locations = {game: [{project: 'game', name: 'Game', path: work}], ws: [{project: 'ws', name: 'Workspace', path: tmp}, {project: 'ws', name: 'Workspace', path: workSlash}], hobby: [{project: 'hobby', name: 'Hobby', path: personal}]};
  const locate = ({cwd, project}) => project ? locations[project] : cwd === work ? locations.game : cwd === tmp ? locations.ws : cwd === personal ? locations.hobby : cwd === workspace ? [{project: 'none', name: 'Scratch', path: workspace}] : [];
  assert.equal(await workProjectFor(work, {patterns, locate}), 'Game');
  assert.equal(await workProjectFor(tmp, {patterns, locate}), 'Workspace', 'a non-repo folder counts through its project');
  assert.equal(await workProjectFor(personal, {patterns, locate}), null);
  assert.equal(await workProjectFor(bare, {patterns, locate}), null, 'unmapped');
});

test('classifies repos by their remotes', () => {
  assert.equal(classify(work, patterns), 'work');
  assert.equal(classify(workSlash, patterns), 'work');
  assert.equal(classify(personal, patterns), 'personal');
  assert.equal(classify(bare, patterns), 'none');
  assert.equal(classify(tmp, patterns), 'none');
  assert.equal(classify(work, []), 'personal', 'no config means nothing counts as work');
});

test('reads patterns from config, and none when it is missing', () => {
  const file = path.join(tmp, 'config.json');
  writeFileSync(file, JSON.stringify({workRemotes: ['^git@git:/?Studio/']}));
  assert.equal(workPatterns(file)[0].test('git@git:Studio/x'), true);
  assert.deepEqual(workPatterns(path.join(tmp, 'missing.json')), []);
});

test('refuses personal sessions and personal project names', async () => {
  const locate = ({project}) => project === 'Hobby' ? [{path: personal}] : project === 'Game' ? [{path: work}] : [];
  await assert.rejects(assertWork('Game', {cwd: personal, patterns, locate}), /personal repository/);
  await assert.rejects(assertWork('Hobby', {cwd: tmp, patterns, locate}), /Hobby is a personal project/);
  await assertWork('Game', {cwd: work, patterns, locate});
  await assertWork('Unmapped', {cwd: tmp, patterns, locate});
  await assertWork('Game', {cwd: tmp, patterns, locate: null});
});
