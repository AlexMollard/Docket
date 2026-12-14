// Claude Code Stop hook, run after every turn: records "worked on <project> today" and the turn's activity
// times for the work project the session is in. Projects come from Axiom's repo map; personal repos and
// folders Axiom doesn't know are ignored.
import path from 'node:path';
import {addLog, openStore} from './store.mjs';
import {ingestTranscript, projectResolver, workProjectFor} from './scope.mjs';

let raw = '';
for await (const chunk of process.stdin) raw += chunk;
try {
  const {cwd = process.cwd(), transcript_path: transcript} = JSON.parse(raw || '{}');
  const project = await workProjectFor(cwd);
  if (project) {
    const db = openStore();
    addLog(db, {kind: 'worked', project, text: `Agent session in ${path.basename(cwd)}`, source: 'claude-hook'});
    if (transcript) await ingestTranscript(db, transcript, {projectFor: await projectResolver(), resume: true});
  }
} catch (error) {
  // Never block the session over a tracker.
  console.error(`Docket hook: ${error.message}`);
}
