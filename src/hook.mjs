// Claude Code Stop hook: records "worked on <project> today" for the work repo the session is in.
// Projects come from Axiom's repo map; personal repos and folders Axiom doesn't know are ignored.
import path from 'node:path';
import {addLog, openStore} from './store.mjs';
import {axiomLocate, classify} from './scope.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const {cwd = process.cwd()} = JSON.parse(raw || '{}');
  if (classify(cwd) === 'work') {
    const match = (await axiomLocate())?.({cwd})[0];
    if (match) addLog(openStore(), {kind: 'worked', project: match.name, text: `Agent session in ${path.basename(cwd)}`, source: 'claude-hook'});
  }
} catch (error) {
  // Never block the session over a tracker.
  console.error(`Docket hook: ${error.message}`);
}
