import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {pathToFileURL} from 'node:url';
import {addLog, getLog, getTask, listTasks, localDay, logBetween, LOG_KINDS, openStore, projects, removeLog, report, stats, STATUSES, updateLog, upsertTask} from './store.mjs';
import {assertWork, backfillFromGit, backfillTranscripts, workProjects} from './scope.mjs';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');
const text = s => ({content: [{type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 1)}]});

export function createServer(db, {checkWork = assertWork, listWork = workProjects} = {}) {
  const server = new McpServer({name: 'docket', version: '0.1.0'});
  const tool = (name, description, inputSchema, run) => server.registerTool(name, {description, inputSchema}, async args => {
    try { return text(await run(args)); }
    catch (error) { return {isError: true, content: [{type: 'text', text: error.message}]}; }
  });

  tool('tasks', "Alex's open tasks, ranked: first is what to work on next. Also returns every work project name (from Axiom and Docket; reuse them exactly) and load stats. Call before adding a task, to update an existing one instead of duplicating it.", {
    project: z.string().optional(), include_closed: z.boolean().optional(),
  }, async ({project, include_closed}) => ({
    tasks: listTasks(db, {project, includeClosed: include_closed}),
    projects: [...new Set([...projects(db), ...await listWork()])].sort((a, b) => a.localeCompare(b)),
    stats: stats(db),
  }));

  tool('task', 'Work projects only: personal projects are refused. Add a task (no id) or update one (with id). Set due to the date the asker wants, and agent_when plus agent_why to your own honest estimate. Ticket refs go in ref. Setting status done also logs it as done, today or on done_day when it was finished earlier (done_note overrides the text).', {
    id: z.number().int().optional(),
    project: z.string().min(1).optional().describe('Use the Axiom project name when the work has one, e.g. the repo\'s project.'),
    title: z.string().min(1).optional(),
    status: z.enum(STATUSES).optional().describe('todo, doing (actively worked on), waiting (blocked), done, dropped'),
    asked_by: z.string().optional().describe('Who asked for it, e.g. Boss, Team, Alex.'),
    ref: z.string().optional().describe('Ticket number or external reference.'),
    due: date.nullable().optional(), agent_when: date.nullable().optional(), agent_why: z.string().optional(),
    done_note: z.string().optional(), done_day: date.optional().describe('When it was actually finished, for backfilling. Default today.'),
  }, async args => {
    await checkWork(args.project ?? (args.id != null ? getTask(db, args.id)?.project : undefined));
    return upsertTask(db, args, {source: 'mcp'});
  });

  tool('log', 'Work projects only. Add, correct or remove activity. Without id it adds an entry: done (finished a piece of work), switch (Alex was moved off one task onto another; text like "Launcher -> Game A crashes", asked_by who asked), worked (a day spent on a project), note, or time (hours Alex tells you he spent that Docket cannot see, such as meetings, editor or Unreal time, testing; set hours and say what in text, e.g. "Unreal testing"; only log hours Alex gives you, never estimate them). Set day to backfill something that happened earlier. With id (from the activity tool) it changes the given fields, or deletes the entry with remove: true.', {
    id: z.number().int().optional(), remove: z.boolean().optional(),
    kind: z.enum(LOG_KINDS).optional(), project: z.string().min(1).optional(), text: z.string().min(1).optional(),
    day: date.optional().describe('YYYY-MM-DD it happened. Default today; never in the future.'),
    task_id: z.number().int().nullable().optional(), asked_by: z.string().nullable().optional(),
    hours: z.number().positive().max(24).optional().describe('time entries only: hours Alex reported, e.g. 1.5.'),
  }, async ({id, remove, ...fields}) => {
    if (id == null) {
      if (remove) throw new Error('remove needs the id of the entry to delete.');
      if (!fields.kind || !fields.project || !fields.text) throw new Error('A new entry needs kind, project and text.');
      await checkWork(fields.project);
      const entry = addLog(db, {...fields, source: 'mcp'});
      return entry ?? {logged: false, reason: `${fields.project} already has a worked entry on that day.`};
    }
    const before = getLog(db, id);
    if (!before) throw new Error(`No activity entry with id ${id}.`);
    await checkWork(before.project);
    if (remove) return {removed: removeLog(db, id)};
    if (fields.project) await checkWork(fields.project);
    return updateLog(db, id, fields);
  });

  tool('activity', 'Logged activity with ids, oldest first, for checking or correcting it with the log tool. Defaults to the last 14 days.', {
    from: date.optional(), to: date.optional(), project: z.string().optional(),
  }, ({from, to = localDay(), project}) => logBetween(db, from ?? localDay(new Date(Date.now() - 13 * 86400000)), to, project));

  tool('backfill', 'Fill in past activity from since to until (default today): Alex\'s own git commits in every work repo Axiom knows, and agent activity from Claude Code transcripts in work folders. Both feed the estimated hours per project per day. Entries already recorded are kept, so it is safe to run again.', {
    since: date, until: date.optional(),
  }, async ({since, until}) => ({commits: await backfillFromGit(db, {since, until}), transcripts: await backfillTranscripts(db, {since})}));

  tool('report', 'Facts for a status report to Alex\'s boss: per project, open tasks with dates and what was done in the window, plus switches. Rewrite it as a short readable summary.', {
    days: z.number().int().min(1).max(90).optional(),
  }, ({days}) => report(db, {days}));

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await createServer(openStore()).connect(new StdioServerTransport());
}
