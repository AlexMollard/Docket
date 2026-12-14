// Fills in commits and agent activity since a day: node src/backfill.mjs 2026-11-01
// With --commits it reads git only: the UI server runs that for the last two days every 15 minutes, to pick up
// commits made outside agent sessions. Agent activity arrives live through the hook.
import {openStore} from './store.mjs';
import {backfillFromGit, backfillTranscripts} from './scope.mjs';

const [since, flag] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(since || '') || (flag && flag !== '--commits')) {
  console.error('Usage: node src/backfill.mjs YYYY-MM-DD [--commits]');
  process.exit(2);
}
const db = openStore();
const result = {commits: await backfillFromGit(db, {since})};
if (!flag) result.transcripts = await backfillTranscripts(db, {since});
console.log(JSON.stringify(result, null, 1));
