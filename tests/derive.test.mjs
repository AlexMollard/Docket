import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyText, dueText, fmtHours, hoursLevel, period, periodSummary, projectNotes, projectStatus, riskText, timeline, weekJournal, workingOn} from '../client/derive.mjs';

const today = '2026-12-15'; // a Tuesday
const log = [
  {day: '2026-12-14', kind: 'worked', project: 'Game B', text: 's'},
  {day: '2026-12-14', kind: 'done', project: 'Game B', text: 'Reproduced the crash'},
  {day: '2026-12-14', kind: 'switch', project: 'Game A', text: 'Launcher -> Game A', asked_by: 'Boss'},
  {day: '2026-12-15', kind: 'worked', project: 'Game A', text: 's'},
  {day: '2026-12-15', kind: 'done', project: 'Game A', text: 'Fixed the drop crash'},
  {day: '2026-12-19', kind: 'worked', project: 'Game A', text: 'weekend'},
];

test('periods cover the week from Monday and whole months', () => {
  assert.deepEqual(period('week', today), {scale: 'week', from: '2026-12-14', to: '2026-12-20', label: 'Week of 14 Dec'});
  assert.equal(period('week', today, -1).from, '2026-12-07');
  assert.deepEqual(period('month', today), {scale: 'month', from: '2026-12-01', to: '2026-12-31', label: 'December'});
  assert.deepEqual(period('month', today, -12), {scale: 'month', from: '2025-12-01', to: '2025-12-31', label: 'December 2025'});
});

test('timeline keeps weekdays, adds active weekend days, marks done and future', () => {
  const t = timeline(log, period('week', today), today);
  assert.deepEqual(t.days.map(d => d.day), ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
  assert.equal(t.days[1].today, true);
  assert.equal(t.days[2].future, true);
  assert.deepEqual(t.lanes.map(l => l.project), ['Game A', 'Game B']);
  assert.deepEqual(t.lanes[0].cells[1], {worked: true, done: ['Fixed the drop crash'], future: false, hours: 0, level: 1, label: '', title: 'Worked on, no activity times recorded\nFinished: Fixed the drop crash'});
  assert.equal(t.lanes[0].cells[0].worked, false);
  assert.equal(t.lanes[0].cells[0].level, 0);
});

test('timeline shades and labels days by estimated hours', () => {
  const hours = [
    {day: '2026-12-14', project: 'Game B', hours: 7.3, commits: 31, prompts: 40},
    {day: '2026-12-15', project: 'Game B', hours: 0.2, commits: 1, prompts: 0},
    {day: '2026-12-20', project: 'Tools', hours: 2, commits: 0, prompts: 9},
  ];
  const t = timeline(log, period('week', today), today, hours);
  assert.deepEqual(t.lanes.map(l => l.project), ['Game B', 'Tools', 'Game A'], 'most hours first');
  assert.deepEqual(t.days.map(d => d.day).slice(-2), ['2026-12-19', '2026-12-20'], 'a weekend day with hours gets a column');
  const [mon, tue] = t.lanes[0].cells;
  assert.deepEqual([mon.label, mon.level, mon.title], ['7.5h', 4, 'About 7.5h: 31 commits, 40 Claude prompts\nFinished: Reproduced the crash']);
  assert.deepEqual([tue.label, tue.level], ['0.5h', 1], 'any activity shows as at least half an hour');
  assert.deepEqual([fmtHours(1.4), hoursLevel(1.4), hoursLevel(1.5), hoursLevel(3.5), hoursLevel(6)], ['1.5h', 1, 2, 3, 4]);
  assert.equal(t.switches[0], 'Launcher -> Game A, asked by Boss');
  assert.equal(periodSummary(log), '2 projects touched, 2 things finished, 1 switch onto other work.');
});

test('dates, risk and status read from due and agent_when', () => {
  assert.equal(dueText({due: '2026-12-17'}, today), 'Thu 17 Dec, in 2 days');
  assert.equal(dueText({agent_when: '2026-12-14'}, today), 'Mon 14 Dec, 1 day overdue');
  assert.equal(dueText({}, today), 'No date');
  assert.equal(riskText({due: '2026-12-18', agent_when: '2026-12-21'}), 'Agent expects Mon 21 Dec, 3 days after the ask');
  assert.equal(riskText({due: '2026-12-18', agent_when: '2026-12-17'}), '');
  assert.equal(projectStatus([{status: 'doing', due: '2026-12-18', agent_when: '2026-12-21'}]).tone, 'warn');
  assert.equal(projectStatus([{status: 'doing', due: '2026-12-17'}]).text, 'On track, due Thu 17 Dec');
  assert.equal(projectStatus([{status: 'waiting'}]).text, 'Blocked');
  assert.equal(projectStatus([{status: 'todo'}]).text, 'Not started');
  assert.equal(projectStatus([{status: 'todo'}], true).text, 'In progress', 'recent activity means work is under way');
  assert.equal(projectStatus([{status: 'todo', due: '2026-12-17'}], true).text, 'On track, due Thu 17 Dec');
  assert.equal(projectStatus([{status: 'waiting'}], true).text, 'Blocked');
  assert.equal(projectStatus([]).text, 'No open work');
});

test('working-on splits now, queue and blocked; journal runs back to Monday', () => {
  const tasks = [{id: 1, status: 'doing'}, {id: 2, status: 'todo'}, {id: 3, status: 'waiting'}];
  const w = workingOn(tasks);
  assert.equal(w.now.id, 1);
  assert.deepEqual(w.queue.map(t => t.id), [2]);
  assert.deepEqual(w.blocked.map(t => t.id), [3]);
  assert.equal(workingOn([{id: 3, status: 'waiting'}]).now, null);
  const j = weekJournal(log, today);
  assert.deepEqual(j.map(d => d.label), ['Today', 'Mon 14']);
  assert.deepEqual(j[1].worked, ['Game B']);
  assert.deepEqual(j[1].switches, ['Launcher -> Game A, asked by Boss']);
});

test('copy text lists each project with status, finished and open work', () => {
  const tasks = [{project: 'Game A', title: 'Networking', status: 'doing', due: '2026-12-17'}];
  const notes = projectNotes(tasks, log.filter(l => l.day <= today), true);
  const text = copyText(period('week', today), 'x.', notes);
  assert.match(text, /^Week of 14 Dec: x\./);
  assert.match(text, /Game A \(On track, due Thu 17 Dec\)\n {2}Finished: Fixed the drop crash \(Tue 15\)\n {2}Open: Networking/);
  assert.match(text, /Game B \(No open work\)\n {2}Finished: Reproduced the crash \(Mon 14\)/);
  const withKnown = projectNotes(tasks, [], true, ['Game A', 'Game C']);
  assert.deepEqual(withKnown.map(n => [n.project, n.status.text]), [['Game A', 'On track, due Thu 17 Dec'], ['Game C', 'No open work']]);
  assert.deepEqual(projectNotes(tasks, [], false, ['Game C']), [], 'past periods only list projects with activity');
});
