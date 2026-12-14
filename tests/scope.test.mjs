import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {assertWork, classify, workPatterns, workProjects} from '../src/scope.mjs';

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
