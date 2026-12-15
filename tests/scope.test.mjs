import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdtempSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertWork, backfillFromGit, backfillTranscripts, classify, ingestTranscript, workPatterns, workProjectFor, workProjects} from '../src/scope.mjs';
import {addLog, hoursBetween, logBetween, openStore} from '../src/store.mjs';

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
  let n = 0;
  const commit = (day, email) => git(['commit', '-q', '--allow-empty', '-m', `${day} change ${++n}`],
    {GIT_AUTHOR_DATE: `${day}T10:00:00`, GIT_COMMITTER_DATE: `${day}T10:00:00`, GIT_AUTHOR_EMAIL: email});
  commit('2026-12-01', 'me@studio.test');
  commit('2026-12-01', 'me@studio.test');
  commit('2026-12-02', 'someone@studio.test');
  commit('2026-12-03', 'me@studio.test');
  commit('2026-11-20', 'me@studio.test');
  const db = openStore(':memory:');
  const now = new Date('2026-12-15T10:00:00');
  addLog(db, {kind: 'worked', project: 'History', text: 'hook', day: '2026-12-03'}, {now});
  // A second clone shares those commits, cherry-picks one onto a new branch (new hash, same author time and
  // subject) and adds one of its own: each change counts once.
  const clone = path.join(tmp, 'history-clone');
  const env = {...process.env, GIT_AUTHOR_NAME: 'Me', GIT_COMMITTER_NAME: 'Me', GIT_AUTHOR_EMAIL: 'me@studio.test', GIT_COMMITTER_EMAIL: 'me@studio.test'};
  execFileSync('git', ['clone', '-q', dir, clone]);
  execFileSync('git', ['-C', clone, 'config', 'user.email', 'me@studio.test']);
  execFileSync('git', ['-C', clone, 'checkout', '-q', '--orphan', 'fork'], {env});
  execFileSync('git', ['-C', clone, 'commit', '-q', '--allow-empty', '-m', 'root'], {env: {...env, GIT_AUTHOR_DATE: '2026-10-01T10:00:00', GIT_COMMITTER_DATE: '2026-10-01T10:00:00'}});
  execFileSync('git', ['-C', clone, 'cherry-pick', '--allow-empty', '--keep-redundant-commits', 'origin/HEAD~1'], {env: {...env, GIT_COMMITTER_DATE: '2026-12-14T10:00:00'}, stdio: 'ignore'});
  execFileSync('git', ['-C', clone, 'commit', '-q', '--allow-empty', '-m', 'fork'], {env: {...env, GIT_AUTHOR_DATE: '2026-12-04T10:00:00', GIT_COMMITTER_DATE: '2026-12-04T10:00:00'}});
  const result = await backfillFromGit(db, {since: '2026-12-01', until: '2026-12-15', repos: [{name: 'History', dirs: [dir, clone]}], now});
  assert.deepEqual(result, [{project: 'History', commitDays: 3, added: 2}]);
  assert.deepEqual(logBetween(db, '2026-11-01', '2026-12-31').map(l => [l.day, l.text]), [['2026-12-01', '2 commits'], ['2026-12-03', 'hook'], ['2026-12-04', '1 commit']]);
  assert.deepEqual(hoursBetween(db, '2026-12-01', '2026-12-31').map(h => [h.day, h.commits]), [['2026-12-01', 2], ['2026-12-03', 1], ['2026-12-04', 1]]);
  await assert.rejects(backfillFromGit(db, {since: '2026-12-20', repos: [], now}), /future/);
});

test('records only typed prompts from transcripts, resuming where it stopped', async () => {
  const dir = mkdtempSync(path.join(tmp, 'transcripts-'));
  const file = path.join(dir, 'session.jsonl');
  const line = (type, time, cwd, extra = {}) => JSON.stringify({type, uuid: `${type}-${time}-${cwd}`, timestamp: new Date(`2026-12-14T${time}:00`).toISOString(), cwd, ...extra}) + '\n';
  writeFileSync(file, [
    line('user', '09:00', work, {message: {content: 'fix the crash'}}),
    line('assistant', '09:01', work, {message: {content: [{type: 'text', text: 'ok'}]}}),
    line('user', '09:02', work, {message: {content: [{type: 'tool_result'}]}}),
    line('user', '09:03', work, {isMeta: true, message: {content: 'injected'}}),
    line('user', '09:20', personal, {message: {content: 'hobby work'}}),
    JSON.stringify({type: 'api-request', timestamp: '2026-12-14T09:30:00Z'}) + '\n',
    line('assistant', '09:40', work),
  ].join(''));
  const db = openStore(':memory:');
  const projectFor = async cwd => cwd === work ? 'Game' : null;
  const now = new Date('2026-12-15T10:00:00');
  const result = await backfillTranscripts(db, {since: '2026-12-01', dir, projectFor, now});
  assert.deepEqual(result, {files: 1, projectDays: {Game: 1}, worked_added: 1});
  // Only the 9:00 prompt counts: Claude's replies, tool results, injected context and the personal folder do not.
  assert.deepEqual(hoursBetween(db, '2026-12-14', '2026-12-14'), [{day: '2026-12-14', project: 'Game', commits: 0, prompts: 1, hours: 0.25, full: 0.25, reported: 0, reports: []}]);
  // A later turn appends; a resumed read takes only the new line, and a half-written line waits.
  appendFileSync(file, line('user', '11:00', work, {message: {content: 'next'}}) + '{"type":"user","timest');
  await ingestTranscript(db, file, {projectFor, resume: true});
  await ingestTranscript(db, file, {projectFor, resume: true});
  assert.deepEqual(hoursBetween(db, '2026-12-14', '2026-12-14').map(h => [h.prompts, h.hours]), [[2, 0.5]]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM ingested').get().n, 1, 'only the resumed read stores its position');
});

test('the hook reads only the tail of a long transcript it has never seen', async () => {
  const dir = mkdtempSync(path.join(tmp, 'long-'));
  const file = path.join(dir, 'long.jsonl');
  const padding = JSON.stringify({type: 'attachment', text: 'x'.repeat(1024 * 1024)}) + '\n';
  const entry = time => JSON.stringify({type: 'user', uuid: time, timestamp: new Date(`2026-12-14T${time}:00`).toISOString(), cwd: work, message: {content: 'go'}}) + '\n';
  writeFileSync(file, entry('08:00') + padding + padding + padding + entry('12:00'));
  const db = openStore(':memory:');
  await ingestTranscript(db, file, {projectFor: async () => 'Game', resume: true});
  assert.deepEqual(db.prepare('SELECT minute FROM moments').all().map(r => r.minute), [720], 'the 08:00 entry is left to backfill');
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
