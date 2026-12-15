import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {activeProjects, addLog, addMoment, estimateHours, hoursBetween, listTasks, logBetween, openStore, recentLog, removeLog, report, stats, updateLog, upsertTask} from '../src/store.mjs';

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

test('estimates hours from moments that join into sessions', () => {
  assert.equal(estimateHours([]), 0);
  assert.equal(estimateHours([600]), 0.25, 'a lone moment is a quarter hour');
  // 9:05 stands alone (35 min to the next), 9:40 to 12:30 joins in steps of 30 min or less, 16:00 stands alone.
  const day = [545, 580, 600, 630, 660, 690, 720, 750, 960];
  assert.equal(estimateHours(day), (15 + (170 + 15) + 15) / 60);
  assert.equal(estimateHours([600, 600, 620]), (20 + 15) / 60, 'duplicates count once');
  const db = openStore(':memory:');
  const at = (h, m) => new Date(2026, 11, 14, h, m);
  addMoment(db, {kind: 'prompt', project: 'P', at: at(10, 0), ref: 'u1'});
  addMoment(db, {kind: 'prompt', project: 'P', at: at(10, 0), ref: 'u1'});
  addMoment(db, {kind: 'prompt', project: 'P', at: at(10, 20), ref: 'u2'});
  addMoment(db, {kind: 'commit', project: 'P', at: at(10, 25), ref: 'c1'});
  addMoment(db, {kind: 'commit', project: 'P', at: at(10, 25), ref: 'c1'});
  addMoment(db, {kind: 'prompt', project: 'Q', at: at(23, 30), ref: 'u3'});
  const hours = hoursBetween(db, '2026-12-14', '2026-12-14').map(h => ({...h, hours: +h.hours.toFixed(4)}));
  assert.deepEqual(hours, [
    {day: '2026-12-14', project: 'P', commits: 1, prompts: 2, hours: +((25 + 15) / 60).toFixed(4), full: (25 + 15) / 60, reported: 0, reports: []},
    {day: '2026-12-14', project: 'Q', commits: 0, prompts: 1, hours: 0.25, full: 0.25, reported: 0, reports: []},
  ]);
});

test('active projects are those with activity in the last three days', () => {
  const db = openStore(':memory:');
  addMoment(db, {kind: 'prompt', project: 'Recent', at: new Date(2026, 11, 13, 9, 0), ref: 'a'});
  addMoment(db, {kind: 'commit', project: 'Old', at: new Date(2026, 11, 12, 23, 0), ref: 'b'});
  addLog(db, {kind: 'worked', project: 'Logged', text: 'w', day: '2026-12-15'}, {now});
  assert.deepEqual(activeProjects(db, {now}), ['Logged', 'Recent']);
});

test('time spent on two projects at once is split between them', () => {
  const db = openStore(':memory:');
  const at = (h, m) => new Date(2026, 11, 14, h, m);
  // P runs 9:00 to 11:15; Q runs 10:00 to 10:45, in parallel with P.
  for (let m = 0; m <= 120; m += 20) addMoment(db, {kind: 'prompt', project: 'P', at: at(9, m), ref: `p${m}`});
  for (let m = 0; m <= 30; m += 15) addMoment(db, {kind: 'prompt', project: 'Q', at: at(10, m), ref: `q${m}`});
  const hours = Object.fromEntries(hoursBetween(db, '2026-12-14', '2026-12-14').map(h => [h.project, +h.hours.toFixed(4)]));
  // The 45 shared minutes go half to each; the day adds up to its 2h15m.
  assert.deepEqual(hours, {P: +((135 - 22.5) / 60).toFixed(4), Q: +(22.5 / 60).toFixed(4)});
  // Across projects, each keeps its whole time: 2h15m plus 45m.
  const full = Object.fromEntries(hoursBetween(db, '2026-12-14', '2026-12-14').map(h => [h.project, h.full]));
  assert.deepEqual(full, {P: 135 / 60, Q: 45 / 60});
});

test('reported time adds beside measured hours and can be edited or removed', () => {
  const db = openStore(':memory:');
  addMoment(db, {kind: 'prompt', project: 'Game A', at: new Date(2026, 11, 9, 9, 0), ref: 'p'});
  const unreal = addLog(db, {kind: 'time', project: 'Game A', text: 'Unreal testing', hours: 2, day: '2026-12-09'}, {now});
  addLog(db, {kind: 'time', project: 'Game B', text: 'Meetings', hours: 1.5, day: '2026-12-09'}, {now});
  const rows = hoursBetween(db, '2026-12-09', '2026-12-09');
  const a = rows.find(r => r.project === 'Game A');
  assert.equal(a.hours, 0.25, 'measured hours are untouched');
  assert.equal(a.reported, 2);
  assert.deepEqual(a.reports, [{hours: 2, text: 'Unreal testing'}]);
  assert.deepEqual(rows.find(r => r.project === 'Game B'), {day: '2026-12-09', project: 'Game B', commits: 0, prompts: 0, hours: 0, full: 0, reported: 1.5, reports: [{hours: 1.5, text: 'Meetings'}]});
  assert.equal(updateLog(db, unreal.id, {hours: 3}, {now}).hours, 3);
  assert.throws(() => updateLog(db, unreal.id, {hours: 30}, {now}), /at most 24/);
  assert.equal(updateLog(db, unreal.id, {kind: 'note'}, {now}).hours, null, 'a time entry turned into a note loses its hours');
  assert.throws(() => addLog(db, {kind: 'time', project: 'P', text: 'no hours'}, {now}), /needs hours/);
  assert.throws(() => addLog(db, {kind: 'done', project: 'P', text: 'x', hours: 1}, {now}), /Only a time entry/);
  assert.match(report(db, {now}), /reported 1.5h on 2026-12-09: Meetings/);
});

test('a log table from before reported time is migrated with its entries kept', () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'docket-')), 'old.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, day TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('done','worked','switch','note')), project TEXT NOT NULL,
    task_id INTEGER, text TEXT NOT NULL, asked_by TEXT, source TEXT);
    INSERT INTO log VALUES (7, '2026-12-01T00:00:00Z', '2026-12-01', 'done', 'P', NULL, 'Kept', NULL, 'x');`);
  old.close();
  const db = openStore(file);
  assert.equal(logBetween(db, '2026-12-01', '2026-12-01')[0].text, 'Kept');
  assert.equal(addLog(db, {kind: 'time', project: 'P', text: 'Meetings', hours: 1, day: '2026-12-02'}, {now}).hours, 1);
  db.close();
  openStore(file).close(); // a second open finds nothing to migrate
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
