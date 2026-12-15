// Pure view logic for the UI. Days are local YYYY-MM-DD strings, as the store writes them.

const pad = n => String(n).padStart(2, '0');
export const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return dayKey(d); };
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / 86400000);
export const mondayOf = s => addDays(s, -((parseDay(s).getDay() + 6) % 7));
export const isWeekend = s => [0, 6].includes(parseDay(s).getDay());
export const fmtDay = s => parseDay(s).toLocaleDateString('en-GB', {weekday: 'short', day: 'numeric', month: 'short'}).replace(',', '');
const fmtShort = s => parseDay(s).toLocaleDateString('en-GB', {day: 'numeric', month: 'short'});

export function period(scale, today, offset = 0) {
  if (scale === 'week') {
    const from = addDays(mondayOf(today), 7 * offset);
    return {scale, from, to: addDays(from, 6), label: `Week of ${fmtShort(from)}`};
  }
  const t = parseDay(today);
  const first = new Date(t.getFullYear(), t.getMonth() + offset, 1);
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const month = first.toLocaleDateString('en-GB', {month: 'long'});
  return {scale, from: dayKey(first), to: dayKey(last), label: first.getFullYear() === t.getFullYear() ? month : `${month} ${first.getFullYear()}`};
}

// Hours shown to the half hour; any activity shows as at least half an hour.
export const fmtHours = h => `${Math.max(0.5, Math.round(h * 2) / 2)}h`;
// Shade steps for a day's hours: 1 light to 4 heavy; a worked day with no recorded times is the lightest.
export const hoursLevel = h => (h >= 6 ? 4 : h >= 3.5 ? 3 : h >= 1.5 ? 2 : 1);

function cellTitle({full, commits, prompts, reports = [], done}) {
  const parts = [];
  if (full > 0) parts.push(`About ${fmtHours(full)} on this project: ${commits} ${commits === 1 ? 'commit' : 'commits'}, ${prompts} Claude ${prompts === 1 ? 'prompt' : 'prompts'}`);
  for (const r of reports) parts.push(`${r.hours}h reported: ${r.text}`);
  if (!parts.length) parts.push('Worked on, no activity times recorded');
  if (done.length) parts.push(`Finished: ${done.join('; ')}`);
  return parts.join('\n');
}

// A project's own time: full counts every minute it ran, even alongside other projects; hours is its share of clock time.
const own = h => (h.full ?? h.hours) + (h.reported || 0);
const clock = h => h.hours + (h.reported || 0);

// Weekdays always get a column; a weekend day only when something was logged on it.
// hours: rows of {day, project, hours, full, reported, commits, prompts} from the server.
export function timeline(log, p, today, hours = []) {
  const active = new Set([...log.map(l => l.day), ...hours.map(h => h.day)]);
  const days = [];
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) if (!isWeekend(d) || active.has(d)) days.push(d);
  const lanes = new Map();
  const laneOf = project => {
    if (!lanes.has(project)) lanes.set(project, {project, worked: new Set(), done: new Map(), hours: new Map(), total: 0, weight: 0});
    return lanes.get(project);
  };
  for (const l of log) {
    if (l.kind !== 'worked' && l.kind !== 'done') continue;
    const lane = laneOf(l.project);
    lane.worked.add(l.day);
    lane.weight++;
    if (l.kind === 'done') lane.done.set(l.day, [...(lane.done.get(l.day) || []), l.text]);
  }
  for (const h of hours) {
    const lane = laneOf(h.project);
    lane.worked.add(h.day);
    lane.hours.set(h.day, h);
    lane.total += own(h);
  }
  // Clock time sums each project's share, so a minute counts once; across projects sums each project's own time.
  const total = (d, f, what) => {
    const rows = hours.filter(h => h.day === d);
    const sum = rows.reduce((s, h) => s + f(h), 0), reported = +rows.reduce((s, h) => s + (h.reported || 0), 0).toFixed(2);
    return {label: sum > 0 ? fmtHours(sum) : '', title: sum > 0 ? `${what}${reported > 0 ? `, incl. ${reported}h reported` : ''}` : ''};
  };
  return {
    totals: {
      clock: days.map(d => total(d, clock, 'Each minute counted once')),
      across: days.map(d => total(d, own, "Every project's own time, added up")),
    },
    days: days.map(d => ({day: d, label: p.scale === 'week' ? fmtDay(d).slice(0, -4) : String(parseDay(d).getDate()), today: d === today, future: d > today})),
    switches: days.map(d => log.filter(l => l.kind === 'switch' && l.day === d).map(l => l.text + (l.asked_by ? `, asked by ${l.asked_by}` : '')).join('; ')),
    lanes: [...lanes.values()].sort((a, b) => b.total - a.total || b.weight - a.weight || a.project.localeCompare(b.project)).map(lane => ({
      project: lane.project,
      cells: days.map(d => {
        const h = lane.hours.get(d) || {hours: 0, full: 0, commits: 0, prompts: 0, reported: 0};
        const done = lane.done.get(d) || [];
        const worked = lane.worked.has(d);
        const total = own(h);
        return {
          worked, done, future: d > today, hours: total, reported: (h.reported || 0) > 0,
          level: worked ? hoursLevel(total) : 0,
          label: total > 0 ? fmtHours(total) : '',
          title: worked ? cellTitle({...h, full: h.full ?? h.hours, done}) : '',
        };
      }),
    })),
  };
}

// A 38-hour week spread over weekdays, counting the weekdays of the period up to and including today.
export const WEEK_HOURS = 38;
// Two gauges: clock time (each minute once) and time across projects (each project's own time, added up).
export function hoursGauges(p, today, hours) {
  let workDays = 0;
  for (let d = p.from; d <= p.to && d <= today; d = addDays(d, 1)) if (!isWeekend(d)) workDays++;
  const expected = workDays * WEEK_HOURS / 5, soFar = p.to >= today;
  const reported = +hours.reduce((s, h) => s + (h.reported || 0), 0).toFixed(2);
  const gauge = (name, measuredOf, basis) => {
    const measured = hours.reduce((s, h) => s + measuredOf(h), 0), total = measured + reported, scale = Math.max(total, expected) || 1;
    const pct = v => `${(v / scale) * 100}%`;
    return {
      name, total: Math.round(total), expected: Math.round(expected), soFar,
      pct: expected ? Math.round((total / expected) * 100) : null,
      measuredW: pct(Math.min(measured, expected)), reportedW: pct(Math.max(0, Math.min(total, expected) - measured)),
      overW: pct(Math.max(0, total - expected)), markX: pct(expected),
      basis, title: `About ${Math.round(measured)}h measured${reported > 0 ? ` + ${reported}h you reported` : ''}`,
    };
  };
  return {workDays, gauges: [
    gauge('Clock time', h => h.hours, `Each minute once · ${WEEK_HOURS}h week · ${workDays} work ${workDays === 1 ? 'day' : 'days'}${soFar ? ' so far' : ''}`),
    gauge('Across projects', h => h.full ?? h.hours, "Each project's own time, added up"),
  ]};
}

export function periodSummary(log) {
  const touched = new Set(log.filter(l => l.kind === 'worked' || l.kind === 'done' || l.kind === 'time').map(l => l.project)).size;
  const done = log.filter(l => l.kind === 'done').length;
  const switches = log.filter(l => l.kind === 'switch').length;
  return `${touched} ${touched === 1 ? 'project' : 'projects'} touched, ${done} ${done === 1 ? 'thing' : 'things'} finished, ${switches} ${switches === 1 ? 'switch' : 'switches'} onto other work.`;
}

const late = t => t.due && t.agent_when && t.agent_when > t.due;
const whenOf = t => [t.due, t.agent_when].filter(Boolean).sort()[0];

export function dueText(t, today) {
  const when = whenOf(t);
  if (!when) return 'No date';
  const n = daysBetween(today, when);
  const rel = n === 0 ? 'today' : n === 1 ? 'tomorrow' : n > 1 ? `in ${n} days` : `${-n} ${n === -1 ? 'day' : 'days'} overdue`;
  return `${fmtDay(when)}, ${rel}`;
}

export function riskText(t) {
  if (!late(t)) return '';
  const n = daysBetween(t.due, t.agent_when);
  return `Agent expects ${fmtDay(t.agent_when)}, ${n} ${n === 1 ? 'day' : 'days'} after the ask`;
}

// Tasks arrive ranked from the server with waiting work last.
export function workingOn(tasks) {
  const open = tasks.filter(t => t.status !== 'waiting');
  return {now: open[0] || null, queue: open.slice(1), blocked: tasks.filter(t => t.status === 'waiting')};
}

export function weekJournal(log, today) {
  const days = [];
  for (let d = today; d >= mondayOf(today); d = addDays(d, -1)) {
    const items = log.filter(l => l.day === d);
    days.push({
      day: d,
      label: d === today ? 'Today' : fmtDay(d).slice(0, -4),
      worked: [...new Set(items.filter(l => l.kind === 'worked' || l.kind === 'done' || l.kind === 'time').map(l => l.project))],
      switches: items.filter(l => l.kind === 'switch').map(l => l.text + (l.asked_by ? `, asked by ${l.asked_by}` : '')),
      done: items.filter(l => l.kind === 'done'),
    });
  }
  return days;
}

// active: the project had recorded activity in the last few days, so its open todo work is under way
// even if no agent has moved the task to doing yet.
export function projectStatus(open, active = false) {
  if (!open.length) return {text: 'No open work', tone: 'muted'};
  const risky = open.find(late);
  if (risky) return {text: `At risk: ${fmtDay(risky.agent_when)}, asked for ${fmtDay(risky.due)}`, tone: 'warn'};
  const blocked = open.find(t => t.status === 'waiting');
  const doing = open.filter(t => t.status === 'doing' || (active && t.status === 'todo'));
  if (!doing.length && blocked) return {text: 'Blocked', tone: 'warn'};
  if (doing.length) {
    const when = doing.map(whenOf).filter(Boolean).sort()[0];
    return {text: when ? `On track, due ${fmtDay(when)}` : 'In progress', tone: 'normal'};
  }
  return {text: 'Not started', tone: 'muted'};
}

// The current period also lists every known work project, even with nothing logged.
const dayLabel = s => fmtDay(s).slice(0, -4); // "Tue 15"

// One note per project: estimated hours, finished work grouped by day (newest first) and open tasks.
// quiet: nothing worked, finished or open, so the summary folds it into one line.
export function projectNotes(tasks, log, current, known = [], active = [], hours = []) {
  const names = [...new Set([...log.filter(l => l.kind !== 'switch').map(l => l.project), ...(current ? [...tasks.map(t => t.project), ...known] : [])])];
  return names.map(project => {
    const open = tasks.filter(t => t.project === project);
    const done = log.filter(l => l.project === project && l.kind === 'done').sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    const groups = [];
    for (const l of done) {
      if (groups.at(-1)?.day !== l.day) groups.push({day: l.day, label: dayLabel(l.day), items: []});
      groups.at(-1).items.push(l.text);
    }
    const rows = hours.filter(h => h.project === project && own(h) > 0);
    const worked = rows.length > 0 || log.some(l => l.project === project && (l.kind === 'worked' || l.kind === 'time'));
    const titles = current ? open.filter(t => t.title !== project).map(t => `${t.title}${t.status === 'waiting' && t.agent_why ? `, waiting: ${t.agent_why}` : ''}`) : [];
    return {
      project,
      status: current ? projectStatus(open, active.includes(project)) : null,
      hours: rows.reduce((s, h) => s + own(h), 0),
      days: rows.length,
      finished: done.length,
      groups,
      open: titles,
      quiet: !worked && !done.length && !(current && open.length),
    };
  });
}

export function noteMeta(n) {
  const finished = n.finished ? `${n.finished} finished` : 'Nothing finished';
  return n.days ? `About ${fmtHours(n.hours)} over ${n.days} ${n.days === 1 ? 'day' : 'days'} · ${finished}` : finished;
}

// The hours line for the copied report, from hoursGauges; hours are estimates, so they read as "about".
function hoursLine({workDays, gauges: [clock, across]}, reported) {
  if (!workDays) return '';
  return `Hours: about ${clock.total}h of clock time over ${workDays} work ${workDays === 1 ? 'day' : 'days'}, where a ${WEEK_HOURS}-hour week would be ${clock.expected}h (${clock.pct}%). Counting each project's own time, about ${across.total}h across projects (${across.pct}%).${reported > 0 ? ` Includes ${reported}h reported by hand.` : ''}`;
}

// Plain text with bullets so it pastes cleanly into chat or email.
export function copyText(p, summary, notes, today, gauges, hours = []) {
  const end = p.to < today ? p.to : today;
  const reported = +hours.reduce((s, h) => s + (h.reported || 0), 0).toFixed(2);
  const lines = [`${p.label} (${fmtShort(p.from)} to ${fmtShort(end)})`, summary, ...(gauges ? [hoursLine(gauges, reported)].filter(Boolean) : []), ''];
  for (const n of notes.filter(n => !n.quiet)) {
    const status = n.status ? `${n.status.text[0].toLowerCase()}${n.status.text.slice(1)}` : '';
    const detail = [status, n.days ? `about ${fmtHours(n.hours)}` : ''].filter(Boolean).join(', ');
    lines.push(`${n.project}${detail ? ` (${detail})` : ''}`);
    if (n.open.length) lines.push(`Working on: ${n.open.join('; ')}`);
    for (const g of n.groups) for (const t of g.items) lines.push(`• ${t} (${g.label})`);
    lines.push('');
  }
  const quiet = notes.filter(n => n.quiet).map(n => n.project);
  if (quiet.length) lines.push(`No activity: ${quiet.join(', ')}`);
  return lines.join('\n').trimEnd();
}
