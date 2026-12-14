import {test} from 'node:test';
import assert from 'node:assert/strict';
import {addLog, listTasks, logBetween, openStore, recentLog, removeLog, report, stats, updateLog, upsertTask} from '../src/store.mjs';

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
  assert.equal(addLog(db, {kind: 'worked', project: 'P', text: 'a'}, {now}).text, 'a');
  assert.equal(addLog(db, {kind: 'worked', project: 'P', text: 'b'}, {now}), null);
  assert.ok(addLog(db, {kind: 'worked', project: 'Q', text: 'c'}, {now}));
});

test('backfills past days, edits and removes entries, refuses future days', () => {
  const db = openStore(':memory:');
  const entry = addLog(db, {kind: 'done', project: 'P', text: 'old fix', day: '2026-12-01'}, {now});
  assert.equal(entry.day, '2026-12-01');
  assert.throws(() => addLog(db, {kind: 'done', project: 'P', text: 'x', day: '2026-12-16'}, {now}), /future/);
  assert.throws(() => addLog(db, {kind: 'done', project: 'P', text: 'x', day: '2026-02-30'}, {now}), /not a valid/);
  assert.equal(updateLog(db, entry.id, {text: 'older fix', day: '2026-11-30'}, {now}).day, '2026-11-30');
  addLog(db, {kind: 'worked', project: 'P', text: 'w', day: '2026-12-02'}, {now});
  const second = addLog(db, {kind: 'worked', project: 'P', text: 'w', day: '2026-12-03'}, {now});
  assert.throws(() => updateLog(db, second.id, {day: '2026-12-02'}, {now}), /already has a worked entry/);
  assert.equal(removeLog(db, entry.id).text, 'older fix');
  assert.throws(() => removeLog(db, entry.id), /No activity entry/);
  assert.deepEqual(logBetween(db, '2026-12-01', '2026-12-31', 'p').map(l => l.day), ['2026-12-02', '2026-12-03']);
});

test('a task finished on a past day is logged on that day', () => {
  const db = openStore(':memory:');
  const t = upsertTask(db, {project: 'P', title: 'crash fix', status: 'doing'}, {now});
  const done = upsertTask(db, {id: t.id, status: 'done', done_day: '2026-12-10'}, {now});
  assert.equal(done.done_at, new Date('2026-12-10T12:00:00').toISOString());
  assert.deepEqual(recentLog(db, {now}).map(l => [l.kind, l.day]), [['done', '2026-12-10']]);
  const born = upsertTask(db, {project: 'P', title: 'shipped', status: 'done', done_day: '2026-12-11'}, {now});
  assert.ok(born.done_at);
  assert.equal(recentLog(db, {now}).length, 2);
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
