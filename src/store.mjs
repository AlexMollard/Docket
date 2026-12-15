import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// User data lives outside the repo so task names and ticket refs never get committed.
export const defaultDbPath = () => process.env.DOCKET_DB
  || path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'), 'Docket', 'docket.db');

export const STATUSES = ['todo', 'doing', 'waiting', 'done', 'dropped'];
// time: hours Alex reports that Docket cannot see (meetings, editor, testing); it adds to the measured hours.
export const LOG_KINDS = ['done', 'worked', 'switch', 'note', 'time'];
const OPEN = "status IN ('todo','doing','waiting')";
const LOG_TABLE = `CREATE TABLE IF NOT EXISTS log (
      id INTEGER PRIMARY KEY,
      at TEXT NOT NULL,
      day TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('done','worked','switch','note','time')),
      project TEXT NOT NULL,
      task_id INTEGER REFERENCES tasks(id),
      text TEXT NOT NULL,
      asked_by TEXT,
      source TEXT,
      hours REAL CHECK ((kind = 'time') = (hours IS NOT NULL) AND (hours IS NULL OR (hours > 0 AND hours <= 24)))
    );`;
const LOG_INDEXES = `CREATE UNIQUE INDEX IF NOT EXISTS log_worked_once_a_day ON log(day, project) WHERE kind = 'worked';
    CREATE INDEX IF NOT EXISTS log_day ON log(day);`;

export function openStore(file = defaultDbPath()) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), {recursive: true});
  const db = new DatabaseSync(file);
  // The MCP server, the hook and the UI server are separate processes on one file.
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY,
      project TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','doing','waiting','done','dropped')),
      asked_by TEXT,
      ref TEXT,
      due TEXT,
      agent_when TEXT,
      agent_why TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      done_at TEXT
    );
    ${LOG_TABLE}
    ${LOG_INDEXES}
    -- Timestamped things Alex did, for estimating hours: a commit, or a prompt typed to Claude.
    -- ref makes recording idempotent: the commit key or the transcript message id.
    CREATE TABLE IF NOT EXISTS moments (
      kind TEXT NOT NULL CHECK (kind IN ('commit','prompt')),
      project TEXT NOT NULL,
      ref TEXT NOT NULL,
      day TEXT NOT NULL,
      minute INTEGER NOT NULL,
      PRIMARY KEY (kind, project, ref)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS moments_day ON moments(day, project);
    -- How far each Claude transcript has been read, so the hook only reads what is new.
    CREATE TABLE IF NOT EXISTS ingested (path TEXT PRIMARY KEY, offset INTEGER NOT NULL);
  `);
  migrateLog(db);
  return db;
}

// SQLite cannot change a CHECK constraint in place, so a log table from before the time kind is rebuilt once.
function migrateLog(db) {
  if (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'log'").get().sql.includes("'time'")) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Another process may have migrated while this one waited for the write lock.
    if (!db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'log'").get().sql.includes("'time'")) {
      db.exec(`ALTER TABLE log RENAME TO log_old;
        ${LOG_TABLE}
        INSERT INTO log (id, at, day, kind, project, task_id, text, asked_by, source)
          SELECT id, at, day, kind, project, task_id, text, asked_by, source FROM log_old;
        DROP TABLE log_old;
        ${LOG_INDEXES}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// Records one moment at its local day and minute.
export function addMoment(db, {kind, project, at, ref}) {
  db.prepare('INSERT OR IGNORE INTO moments (kind, project, ref, day, minute) VALUES (?, ?, ?, ?, ?)')
    .run(kind, project, ref, localDay(at), at.getHours() * 60 + at.getMinutes());
}

// Work sessions: moments up to GAP minutes apart join into one session, which runs from its first moment to SOLO
// minutes after its last, so a lone commit is a quarter hour. The same idea as WakaTime's timeout and git-hours.
const GAP = 30, SOLO = 15;
export function sessions(minutes) {
  const sorted = [...new Set(minutes)].sort((a, b) => a - b);
  const out = [];
  for (const m of sorted) {
    const last = out[out.length - 1];
    if (last && m - (last[1] - SOLO) <= GAP) last[1] = m + SOLO;
    else out.push([m, m + SOLO]);
  }
  return out;
}

export const estimateHours = minutes => sessions(minutes).reduce((sum, [a, b]) => sum + b - a, 0) / 60;

// Estimated hours, commits and prompts per project per day. Time when several projects have a session at once
// (parallel Claude sessions) is split evenly between them, so a day's projects never add up to more than the day.
export function hoursBetween(db, from, to) {
  const rows = db.prepare('SELECT day, project, kind, minute FROM moments WHERE day BETWEEN ? AND ? ORDER BY day, project').all(from, to);
  const days = new Map();
  for (const r of rows) {
    if (!days.has(r.day)) days.set(r.day, new Map());
    const projects = days.get(r.day);
    if (!projects.has(r.project)) projects.set(r.project, {day: r.day, project: r.project, minutes: [], commits: 0, prompts: 0, hours: 0});
    const entry = projects.get(r.project);
    entry.minutes.push(r.minute);
    if (r.kind === 'commit') entry.commits++;
    if (r.kind === 'prompt') entry.prompts++;
  }
  const out = [];
  for (const projects of days.values()) {
    const cover = new Map();
    // hours splits a minute shared by parallel projects, so a day never adds up to more than it had;
    // full gives each project the whole minute, so parallel work adds up across projects.
    for (const entry of projects.values()) {
      entry.full = 0;
      for (const [a, b] of sessions(entry.minutes)) for (let m = a; m < b; m++) { cover.set(m, [...(cover.get(m) || []), entry]); entry.full++; }
    }
    for (const sharing of cover.values()) for (const entry of sharing) entry.hours += 1 / sharing.length;
    for (const {minutes, ...entry} of projects.values()) out.push({...entry, hours: entry.hours / 60, full: entry.full / 60, reported: 0, reports: []});
  }
  // Reported time sits beside the measured hours, never merged into them, so the two stay distinguishable.
  for (const r of db.prepare("SELECT day, project, hours, text FROM log WHERE kind = 'time' AND day BETWEEN ? AND ? ORDER BY day, id").all(from, to)) {
    let row = out.find(o => o.day === r.day && o.project === r.project);
    if (!row) out.push(row = {day: r.day, project: r.project, commits: 0, prompts: 0, hours: 0, full: 0, reported: 0, reports: []});
    row.reported += r.hours;
    row.reports.push({hours: r.hours, text: r.text});
  }
  return out;
}

// Local calendar day, so "today" matches the wall clock rather than UTC.
export const localDay = (date = new Date()) => {
  const p = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
};

const askerWeight = who => {
  const w = (who || '').toLowerCase();
  if (/boss|manager|lead|director|producer/.test(w)) return 0;
  if (!w || /^(me|you|self|alex)$/.test(w)) return 2;
  return 1;
};

// Earliest of the asked-for date and the agent's date, then who asked; waiting work sinks below workable work.
export function rank(tasks) {
  const key = t => [t.due, t.agent_when].filter(Boolean).sort()[0] || '9999-12-31';
  return [...tasks].sort((a, b) =>
    (a.status === 'waiting') - (b.status === 'waiting')
    || key(a).localeCompare(key(b))
    || askerWeight(a.asked_by) - askerWeight(b.asked_by)
    || a.id - b.id);
}

export function listTasks(db, {project, includeClosed = false} = {}) {
  const where = [includeClosed ? '1=1' : OPEN];
  const args = [];
  if (project) { where.push('project = ? COLLATE NOCASE'); args.push(project); }
  return rank(db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')}`).all(...args));
}

export function getTask(db, id) {
  return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

const FIELDS = ['project', 'title', 'status', 'asked_by', 'ref', 'due', 'agent_when', 'agent_why'];

// Backfilled days must be real calendar days, and not in the future.
export function checkDay(day, now = new Date()) {
  if (day == null) return;
  const [y, m, d] = String(day).split('-').map(Number);
  const date = new Date(y, m - 1, d);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || date.getMonth() !== m - 1 || date.getDate() !== d) throw new Error(`${day} is not a valid YYYY-MM-DD day.`);
  if (day > localDay(now)) throw new Error(`${day} is in the future; activity can only be logged for today or earlier.`);
}

export function upsertTask(db, input, {now = new Date(), source} = {}) {
  checkDay(input.done_day, now);
  const at = now.toISOString();
  // A backfilled finish is stamped at noon local time on that day.
  const doneAt = input.done_day ? new Date(`${input.done_day}T12:00:00`).toISOString() : at;
  let task;
  if (input.id != null) {
    const before = getTask(db, input.id);
    if (!before) throw new Error(`No task with id ${input.id}.`);
    const changes = FIELDS.filter(f => input[f] !== undefined);
    if (changes.length) {
      const closing = input.status && ['done', 'dropped'].includes(input.status) && !['done', 'dropped'].includes(before.status);
      const reopening = input.status && !['done', 'dropped'].includes(input.status);
      db.prepare(`UPDATE tasks SET ${changes.map(f => `${f} = ?`).join(', ')}, updated_at = ?, done_at = ? WHERE id = ?`)
        .run(...changes.map(f => input[f] ?? null), at, closing ? doneAt : reopening ? null : before.done_at, input.id);
    }
    task = getTask(db, input.id);
    if (input.status === 'done' && before.status !== 'done') addLog(db, {kind: 'done', project: task.project, task_id: task.id, text: input.done_note || task.title, source, day: input.done_day}, {now});
  } else {
    if (!input.project || !input.title) throw new Error('A new task needs project and title.');
    const {lastInsertRowid} = db.prepare(`INSERT INTO tasks (${FIELDS.join(', ')}, created_at, updated_at, done_at) VALUES (${FIELDS.map(() => '?').join(', ')}, ?, ?, ?)`)
      .run(...FIELDS.map(f => f === 'status' ? (input.status || 'todo') : (input[f] ?? null)), at, at, input.status === 'done' ? doneAt : null);
    task = getTask(db, Number(lastInsertRowid));
    if (input.status === 'done') addLog(db, {kind: 'done', project: task.project, task_id: task.id, text: input.done_note || task.title, source, day: input.done_day}, {now});
  }
  return task;
}

function checkHours(kind, hours) {
  if (kind === 'time' && !(typeof hours === 'number' && hours > 0 && hours <= 24)) throw new Error('A time entry needs hours, more than 0 and at most 24.');
  if (kind !== 'time' && hours != null) throw new Error('Only a time entry has hours.');
}

export function addLog(db, {kind, project, text, task_id = null, asked_by = null, source = null, day, hours = null}, {now = new Date()} = {}) {
  if (!LOG_KINDS.includes(kind)) throw new Error(`kind must be one of ${LOG_KINDS.join(', ')}.`);
  if (!project || !text) throw new Error('A log entry needs project and text.');
  if (task_id != null && !getTask(db, task_id)) throw new Error(`No task with id ${task_id}.`);
  checkHours(kind, hours);
  checkDay(day, now);
  const sql = `INSERT ${kind === 'worked' ? 'OR IGNORE ' : ''}INTO log (at, day, kind, project, task_id, text, asked_by, source, hours) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
  const {changes, lastInsertRowid} = db.prepare(sql).run(now.toISOString(), day || localDay(now), kind, project, task_id, text, asked_by, source, hours);
  return changes > 0 ? getLog(db, Number(lastInsertRowid)) : null;
}

export function getLog(db, id) {
  return db.prepare('SELECT * FROM log WHERE id = ?').get(id);
}

const LOG_FIELDS = ['kind', 'project', 'text', 'day', 'task_id', 'asked_by', 'hours'];

// Corrects an entry in place; a worked day that already exists for that project is refused.
export function updateLog(db, id, input, {now = new Date()} = {}) {
  const before = getLog(db, id);
  if (!before) throw new Error(`No activity entry with id ${id}.`);
  const changes = LOG_FIELDS.filter(f => input[f] !== undefined);
  if (input.kind !== undefined && !LOG_KINDS.includes(input.kind)) throw new Error(`kind must be one of ${LOG_KINDS.join(', ')}.`);
  if (input.task_id != null && !getTask(db, input.task_id)) throw new Error(`No task with id ${input.task_id}.`);
  // Turning a time entry into another kind drops its hours rather than refusing.
  if (input.kind !== undefined && input.kind !== 'time' && before.kind === 'time' && input.hours === undefined) { input = {...input, hours: null}; changes.push('hours'); }
  checkHours(input.kind ?? before.kind, input.hours !== undefined ? input.hours : before.hours);
  checkDay(input.day, now);
  if (!changes.length) return before;
  try {
    db.prepare(`UPDATE log SET ${changes.map(f => `${f} = ?`).join(', ')} WHERE id = ?`).run(...changes.map(f => input[f] ?? null), id);
  } catch (error) {
    if (/UNIQUE/.test(error.message)) throw new Error('That project already has a worked entry on that day.');
    throw error;
  }
  return getLog(db, id);
}

export function removeLog(db, id) {
  const entry = getLog(db, id);
  if (!entry) throw new Error(`No activity entry with id ${id}.`);
  db.prepare('DELETE FROM log WHERE id = ?').run(id);
  return entry;
}

export function recentLog(db, {days = 14, now = new Date()} = {}) {
  const since = localDay(new Date(now.getTime() - (days - 1) * 86400000));
  return db.prepare('SELECT * FROM log WHERE day >= ? ORDER BY day DESC, at DESC, id DESC').all(since);
}

export function logBetween(db, from, to, project) {
  if (project) return db.prepare('SELECT * FROM log WHERE day BETWEEN ? AND ? AND project = ? COLLATE NOCASE ORDER BY day, at, id').all(from, to, project);
  return db.prepare('SELECT * FROM log WHERE day BETWEEN ? AND ? ORDER BY day, at, id').all(from, to);
}

export function projects(db) {
  return db.prepare('SELECT project FROM tasks UNION SELECT project FROM log ORDER BY 1 COLLATE NOCASE').all().map(r => r.project);
}

export function stats(db, {now = new Date()} = {}) {
  const since = localDay(new Date(now.getTime() - 6 * 86400000));
  const one = (sql, ...a) => Object.values(db.prepare(sql).get(...a))[0];
  return {
    open: one(`SELECT COUNT(*) FROM tasks WHERE ${OPEN}`),
    doing: one("SELECT COUNT(*) FROM tasks WHERE status = 'doing'"),
    switches7d: one("SELECT COUNT(*) FROM log WHERE kind = 'switch' AND day >= ?", since),
    done7d: one("SELECT COUNT(*) FROM log WHERE kind = 'done' AND day >= ?", since),
  };
}

// Projects with recorded activity in the last `days` days, today included.
export function activeProjects(db, {days = 3, now = new Date()} = {}) {
  const since = localDay(new Date(now.getTime() - (days - 1) * 86400000));
  return db.prepare("SELECT project FROM moments WHERE day >= ? UNION SELECT project FROM log WHERE day >= ? AND kind IN ('worked','done') ORDER BY project")
    .all(since, since).map(r => r.project);
}

export function state(db, {now = new Date()} = {}) {
  return {tasks: listTasks(db), log: recentLog(db, {now}), stats: stats(db, {now}), projects: projects(db), active: activeProjects(db, {now}), today: localDay(now)};
}

// Plain-text facts for an agent to turn into the boss-facing summary.
export function report(db, {days = 7, now = new Date()} = {}) {
  const log = recentLog(db, {days, now});
  const open = listTasks(db);
  const names = [...new Set([...open.map(t => t.project), ...log.filter(l => l.kind !== 'worked').map(l => l.project)])];
  const s = stats(db, {now});
  const lines = [`Status report, last ${days} days (to ${localDay(now)})`, `Load: ${s.doing} in progress, ${s.open} open, ${s.switches7d} switches and ${s.done7d} done in the last 7 days.`, ''];
  for (const name of names) {
    lines.push(`## ${name}`);
    for (const t of open.filter(t => t.project === name)) {
      const when = [t.due && `wanted ${t.due}`, t.agent_when && `agent says ${t.agent_when}`].filter(Boolean).join(', ');
      lines.push(`- [${t.status}] #${t.id} ${t.title}${t.ref ? ` (${t.ref})` : ''}${t.asked_by ? `, asked by ${t.asked_by}` : ''}${when ? `; ${when}` : ''}${t.agent_why ? `. ${t.agent_why}` : ''}`);
    }
    for (const l of log.filter(l => l.project === name && l.kind === 'done')) lines.push(`- done ${l.day}: ${l.text}`);
    for (const l of log.filter(l => l.project === name && l.kind === 'time')) lines.push(`- reported ${l.hours}h on ${l.day}: ${l.text}`);
    lines.push('');
  }
  const switches = log.filter(l => l.kind === 'switch');
  if (switches.length) {
    lines.push('## Switches');
    for (const l of switches) lines.push(`- ${l.day}: ${l.text}${l.asked_by ? ` (asked by ${l.asked_by})` : ''}`);
  }
  return lines.join('\n').trim();
}
