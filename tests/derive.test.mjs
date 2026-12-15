import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyText, dueText, fmtHours, hoursGauges, hoursLevel, noteMeta, period, periodSummary, projectNotes, projectStatus, riskText, timeline, weekJournal, workingOn} from '../client/derive.mjs';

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
  assert.deepEqual(t.lanes[0].cells[1], {worked: true, done: ['Fixed the drop crash'], future: false, hours: 0, reported: false, level: 1, label: '', title: 'Worked on, no activity times recorded\nFinished: Fixed the drop crash'});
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
  assert.deepEqual([mon.label, mon.level, mon.title], ['7.5h', 4, 'About 7.5h on this project: 31 commits, 40 Claude prompts\nFinished: Reproduced the crash']);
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

test('clock time counts each minute once; across projects adds each project in full', () => {
  const p = period('week', today);
  // Game A and Game B ran side by side: 6h and 3h of their own time, sharing the clock as 4.5h and 1.5h.
  const hours = [
    {day: '2026-12-14', project: 'Game A', hours: 4.5, full: 6, commits: 1, prompts: 4, reported: 0, reports: []},
    {day: '2026-12-14', project: 'Game B', hours: 1.5, full: 3, commits: 0, prompts: 2, reported: 2, reports: [{hours: 2, text: 'Unreal testing'}]},
  ];
  const t = timeline([], p, today, hours);
  assert.deepEqual(t.totals.clock[0], {label: '8h', title: 'Each minute counted once, incl. 2h reported'});
  assert.deepEqual(t.totals.across[0], {label: '11h', title: "Every project's own time, added up, incl. 2h reported"});
  assert.equal(t.totals.clock[1].label, '', 'an empty day has no total');
  const b = t.lanes.find(l => l.project === 'Game B').cells[0];
  assert.equal(b.label, '5h', "a cell shows the project's own time plus what was reported");
  assert.ok(b.reported);
  assert.match(b.title, /About 3h on this project: 0 commits, 2 Claude prompts\n2h reported: Unreal testing/);
  const {workDays, gauges: [c, a]} = hoursGauges(p, today, hours);
  assert.equal(workDays, 2);
  assert.deepEqual([c.name, c.total, c.expected, c.soFar, c.pct], ['Clock time', 8, 15, true, 53], 'Mon and Tue so far at 7.6h each');
  assert.deepEqual([c.measuredW, c.reportedW, c.overW], [`${(6 / 15.2) * 100}%`, `${(2 / 15.2) * 100}%`, '0%']);
  assert.deepEqual([a.name, a.total, a.pct], ['Across projects', 11, 72]);
  const {gauges: [over]} = hoursGauges(period('week', '2026-12-11'), '2026-12-15', [{hours: 40, reported: 0}]);
  assert.deepEqual([over.expected, over.pct, over.soFar, over.markX], [38, 105, false, `${(38 / 40) * 100}%`]);
});

test('copy text lists each project with status, open work and dated bullets', () => {
  const tasks = [{project: 'Game A', title: 'Networking', status: 'doing', due: '2026-12-17'}, {project: 'Game C', title: 'Game C', status: 'todo'}];
  const extra = [{day: '2026-12-15', kind: 'done', project: 'Game B', text: 'Shipped the fix'}];
  const hours = [{day: '2026-12-14', project: 'Game B', hours: 2.2}, {day: '2026-12-15', project: 'Game B', hours: 1}];
  const notes = projectNotes(tasks, [...log, ...extra].filter(l => l.day <= today), true, ['Game D'], [], hours);
  const b = notes.find(n => n.project === 'Game B');
  assert.deepEqual(b.groups.map(g => [g.label, g.items]), [['Tue 15', ['Shipped the fix']], ['Mon 14', ['Reproduced the crash']]], 'newest day first');
  assert.equal(noteMeta(b), 'About 3h over 2 days · 2 finished');
  assert.deepEqual(notes.find(n => n.project === 'Game C').open, [], 'a task named after its project adds nothing');
  assert.deepEqual(notes.filter(n => n.quiet).map(n => n.project), ['Game D']);
  const p = period('week', today);
  const text = copyText(p, 'x.', notes, today, hoursGauges(p, today, hours), hours);
  assert.match(text, /^Week of 14 Dec \(14 Dec to 15 Dec\)\nx\.\nHours: about 3h of clock time over 2 work days, where a 38-hour week would be 15h \(21%\)\. Counting each project's own time, about 3h across projects \(21%\)\.\n\n/);
  assert.match(text, /Game A \(on track, due Thu 17 Dec\)\nWorking on: Networking\n• Fixed the drop crash \(Tue 15\)\n\n/);
  assert.match(text, /Game B \(no open work, about 3h\)\n• Shipped the fix \(Tue 15\)\n• Reproduced the crash \(Mon 14\)/);
  assert.match(text, /\nNo activity: Game D$/);
  const withReport = copyText(p, 'x.', notes, today, hoursGauges(p, today, [...hours, {day: today, project: 'Game A', hours: 0, reported: 1.5}]), [{reported: 1.5}]);
  assert.match(withReport, /Includes 1.5h reported by hand\.\n/);
  const withKnown = projectNotes(tasks.slice(0, 1), [], true, ['Game A', 'Game C']);
  assert.deepEqual(withKnown.map(n => [n.project, n.status.text]), [['Game A', 'On track, due Thu 17 Dec'], ['Game C', 'No open work']]);
  assert.deepEqual(projectNotes(tasks, [], false, ['Game C']), [], 'past periods only list projects with activity');
});
