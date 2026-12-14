// Claude Code Stop hook: records "worked on <project> today" for the repo the session is in.
// Projects come from Axiom's repo map; a folder Axiom does not know is ignored.
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {addLog, openStore} from './store.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const {cwd = process.cwd()} = JSON.parse(raw || '{}');
  const axiom = process.env.AXIOM_HOME || path.join(os.homedir(), 'Axiom');
  const {loadConfig, locateProjects} = await import(pathToFileURL(path.join(axiom, 'src', 'memory.mjs')).href);
  const match = locateProjects(await loadConfig(), {cwd}).find(location => !location.related);
  if (match) addLog(openStore(), {kind: 'worked', project: match.name, text: `Agent session in ${path.basename(cwd)}`, source: 'claude-hook'});
} catch (error) {
  // Never block the session over a tracker.
  console.error(`Docket hook: ${error.message}`);
}
