import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addLog, listTasks, openStore, recentLog, report, stats, upsertTask} from '../src/store.mjs';

const now = new Date('2026-12-15T10:00:00');

test('ranks by earliest date, then asker, with waiting work last', () => {
  const db = openStore(':memory:');
  const add = t => upsertTask(db, {project: 'P', ...t}, {now});
  const later = add({title: 'later', due: '2026-12-20'});
  const blocked = add({title: 'blocked', due: '2026-12-16', status: 'waiting'});
  const agentSoon = add({title: 'agent soon', due: '2026-12-30', agent_when: '2026-12-17'});
  const bossNoDate = add({title: 'boss', asked_by: 'Boss'});
  const meNoDate = add({title: 'me', asked_by: 'Alex'});
  const teamNoDate = add({title: 'team', asked_by: 'Team'});
  assert.deepEqual(listTasks(db).map(t => t.id), [agentSoon.id, later.id, bossNoDate.id, teamNoDate.id, meNoDate.id, blocked.id]);
});

test('finishing a task logs it once and closes it; reopening clears done_at', () => {
  const db = openStore(':memory:');
  const t = upsertTask(db, {project: 'P', title: 'fix crash', status: 'doing'}, {now});
  const done = upsertTask(db, {id: t.id, status: 'done', done_note: 'Fixed the crash'}, {now});
  assert.equal(done.done_at, now.toISOString());
  upsertTask(db, {id: t.id, status: 'done'}, {now});
  assert.deepEqual(recentLog(db, {now}).map(l => [l.kind, l.text]), [['done', 'Fixed the crash']]);
  assert.equal(listTasks(db).length, 0);
  assert.equal(upsertTask(db, {id: t.id, status: 'todo'}, {now}).done_at, null);
});

test('worked entries are deduplicated per project per day', () => {
  const db = openStore(':memory:');
  assert.equal(addLog(db, {kind: 'worked', project: 'P', text: 'a'}, {now}), true);
  assert.equal(addLog(db, {kind: 'worked', project: 'P', text: 'b'}, {now}), false);
  assert.equal(addLog(db, {kind: 'worked', project: 'Q', text: 'c'}, {now}), true);
});

test('rejects bad input', () => {
  const db = openStore(':memory:');
  assert.throws(() => upsertTask(db, {title: 'no project'}), /project and title/);
  assert.throws(() => upsertTask(db, {id: 99, title: 'x'}), /No task/);
  assert.throws(() => addLog(db, {kind: 'nope', project: 'P', text: 'x'}), /kind/);
});

test('report and stats cover switches and done work', () => {
  const db = openStore(':memory:');
  upsertTask(db, {project: 'P', title: 'thing', status: 'doing', asked_by: 'Boss', due: '2026-12-18', ref: 'T-1'}, {now});
  addLog(db, {kind: 'switch', project: 'P', text: 'Q -> P', asked_by: 'Boss'}, {now});
  addLog(db, {kind: 'done', project: 'P', text: 'shipped part one'}, {now});
  assert.deepEqual(stats(db, {now}), {open: 1, doing: 1, switches7d: 1, done7d: 1});
  const text = report(db, {now});
  assert.match(text, /\[doing\] #1 thing \(T-1\), asked by Boss; wanted 2026-12-18/);
  assert.match(text, /done 2026-12-15: shipped part one/);
  assert.match(text, /Q -> P \(asked by Boss\)/);
});
