# Docket

An agent-driven task and priority tracker. Agents keep it current through an MCP server:
they add tasks, log what got done, record when you were switched onto other work, and
write status reports. You read it; you don't edit it.

## How it works

- **Store**: SQLite (`node:sqlite`) at `%LOCALAPPDATA%\Docket\docket.db`. Set `DOCKET_DB` to
  use another file. Your data never lives in this repo.
- **MCP server** (`src/mcp.mjs`), six tools:
  - `tasks`: open tasks, ranked
  - `task`: add or update a task; `done_day` records a task finished on an earlier day
  - `log`: add an entry (done, worked, switch or note), on any past `day`; or, with an
    `id`, correct an entry or `remove` it
  - `activity`: logged entries with their ids, for checking and correcting
  - `backfill`: log "worked" days from your own commits (the repo's `user.email`) in every
    work repo. Days already logged are kept, so running it again is safe.
  - `report`: facts for a status report

  Days in the future are refused.
- **Ranking**: work you can act on comes before waiting work. Then the earlier of the
  asked-for `due` date and the agent's own `agent_when` estimate. Then who asked
  (boss, then team, then you).
- **Activity hook** (`src/hook.mjs`): a Claude Code `Stop` hook. It records "worked on
  <project>" once a day per project, using [Axiom](https://github.com/AlexMollard/Axiom)'s
  repo-to-project map. Folders that Axiom doesn't know are ignored. Set `AXIOM_HOME` if
  Axiom isn't at `~/Axiom`.
- **Work only** (`src/scope.mjs`): a repo counts as work only when a git remote matches a
  `workRemotes` regex in `config.json`, next to the database. Set `DOCKET_CONFIG` to use
  another file.
  - A project's repos are its Axiom locations that are repos, or a same-named subfolder repo
    (`F:/game/game`). Any other repo in a workspace belongs in Axiom as an additional root.
  - The hook skips any repo that isn't work. A session in a project folder that isn't a repo
    itself is credited when that project has a work repo.
  - Backfill counts each commit once, even when several clones or forks hold it.
  - The MCP server refuses writes from a session in a non-work repo, and refuses project
    names that Axiom maps to one.
  - With no config, nothing counts as work.

  ```json
  {"workRemotes": ["^git@git\\.example\\.com:YourStudio/"]}
  ```
- **UI backend** (`src/server.mjs`): read-only, on `127.0.0.1:4777`. It serves
  `/api/state`, `/api/log?from=&to=` and the built UI.
- **UI** (`client/`, React 19 + Vite): two screens.
  - **Working on**: the task to do now, the queue behind it, blocked work, and a journal
    of this week.
  - **Status report**: a week or month timeline per project, with a summary you can copy.
- **Desktop window** (`src-tauri/`, Tauri 2): opens the UI in a native window. It
  starts the server if one isn't already running, and stops it on exit.

## Setup

```powershell
npm install
npm test
claude mcp add --scope user docket -- node --no-warnings $HOME/Docket/src/mcp.mjs
```

Then add the hook under `hooks.Stop` in `~/.claude/settings.json`:

```json
{"hooks": [{"type": "command", "command": "node --no-warnings ~/Docket/src/hook.mjs", "timeout": 10}]}
```

Build and open the desktop window:

```powershell
npm run desktop
./src-tauri/target/release/docket.exe
```

Or run `npm run build`, then `npm start`, and open http://127.0.0.1:4777 in a browser.

Requires Node 22.13+ and Rust, for the desktop window.
