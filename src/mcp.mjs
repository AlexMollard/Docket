import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {pathToFileURL} from 'node:url';
import {addLog, getTask, listTasks, openStore, projects, report, stats, STATUSES, upsertTask} from './store.mjs';
import {assertWork, workProjects} from './scope.mjs';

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

  tool('task', 'Work projects only: personal projects are refused. Add a task (no id) or update one (with id). Set due to the date the asker wants, and agent_when plus agent_why to your own honest estimate. Ticket refs go in ref. Setting status done also logs it as done today (done_note overrides the text).', {
    id: z.number().int().optional(),
    project: z.string().min(1).optional().describe('Use the Axiom project name when the work has one, e.g. the repo\'s project.'),
    title: z.string().min(1).optional(),
    status: z.enum(STATUSES).optional().describe('todo, doing (actively worked on), waiting (blocked), done, dropped'),
    asked_by: z.string().optional().describe('Who asked for it, e.g. Boss, Team, Alex.'),
    ref: z.string().optional().describe('Ticket number or external reference.'),
    due: date.nullable().optional(), agent_when: date.nullable().optional(), agent_why: z.string().optional(),
    done_note: z.string().optional(),
  }, async args => {
    await checkWork(args.project ?? (args.id != null ? getTask(db, args.id)?.project : undefined));
    return upsertTask(db, args, {source: 'mcp'});
  });

  tool('log', 'Work projects only. Record progress without changing a task: done (finished a piece of work), switch (Alex was moved off one task onto another; text like "Launcher -> Game A crashes", asked_by who asked) or note.', {
    kind: z.enum(['done', 'switch', 'note']), project: z.string().min(1), text: z.string().min(1),
    task_id: z.number().int().optional(), asked_by: z.string().optional(),
  }, async args => {
    await checkWork(args.project);
    return {logged: addLog(db, {...args, source: 'mcp'})};
  });

  tool('report', 'Facts for a status report to Alex\'s boss: per project, open tasks with dates and what was done in the window, plus switches. Rewrite it as a short readable summary.', {
    days: z.number().int().min(1).max(90).optional(),
  }, ({days}) => report(db, {days}));

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await createServer(openStore()).connect(new StdioServerTransport());
}
