# Docket

An agent-driven task and priority tracker. Agents keep it current through an MCP server:
they add tasks, log what got done, record when you were switched onto other work, and
write status reports. You read it; you don't edit it.

## How it works

- **Store**: SQLite (`node:sqlite`) at `%LOCALAPPDATA%\Docket\docket.db`. Set `DOCKET_DB` to
  use another file. Your data never lives in this repo.
- **MCP server** (`src/mcp.mjs`), four tools:
  - `tasks`: open tasks, ranked
  - `task`: add or update a task
  - `log`: record done work, a switch, or a note
  - `report`: facts for a status report
- **Ranking**: work you can act on comes before waiting work. Then the earlier of the
  asked-for `due` date and the agent's own `agent_when` estimate. Then who asked
  (boss, then team, then you).
- **Activity hook** (`src/hook.mjs`): a Claude Code `Stop` hook. It records "worked on
  <project>" once a day per project, using [Axiom](https://github.com/AlexMollard/Axiom)'s
  repo-to-project map. Folders that Axiom doesn't know are ignored. Set `AXIOM_HOME` if
  Axiom isn't at `~/Axiom`.
- **UI backend** (`src/server.mjs`): read-only, on `127.0.0.1:4777`. It serves
  `/api/state` and the built UI.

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

Requires Node 22.13+.
