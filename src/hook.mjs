// Claude Code Stop hook: records "worked on <project> today" for the work repo the session is in.
// Projects come from Axiom's repo map; personal repos and folders Axiom doesn't know are ignored.
import path from 'node:path';
import {addLog, openStore} from './store.mjs';
import {workProjectFor} from './scope.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const {cwd = process.cwd()} = JSON.parse(raw || '{}');
  const project = await workProjectFor(cwd);
  if (project) addLog(openStore(), {kind: 'worked', project, text: `Agent session in ${path.basename(cwd)}`, source: 'claude-hook'});
} catch (error) {
  // Never block the session over a tracker.
  console.error(`Docket hook: ${error.message}`);
}
