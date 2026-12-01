# Example Researcher Backend

A human-in-the-loop content pipeline. AI agents do the research and writing on a schedule; a human
decides at every gate. Flow control is handled by an MCP server, so agents can only do the steps meant
for them and can never approve their own work.

> **Status: tools implemented, not yet deployed.** The ten agent tools are built and tested
> locally. See [DESIGN.md](DESIGN.md) for tools, data model and rules. The human UI (Pages) is next.

## General

- **Crons assign work to agents.** A cron job calls `get_task` every N minutes. If there is work, it starts
  the matching agent; if not, nothing happens.
- **Agents can queue work too.** `create_idea` lets any agent add an idea for the user or for itself;
  the UI shows who created it.
- **One task at a time** for the whole team (configurable with `MAX_ACTIVE_TASKS`).
- **Humans work in a UI**, not through MCP tools. All state is a single SQLite file shared by the MCP
  server and the UI.

## Built with

- **MCP Express**: hosts the MCP server (the agent tools) and the persistent `/app/data` folder.
- **MCP Express Pages**: the human UI (board, review, approvals). Pages is available in the registered
  community version and opens the same SQLite file directly.
- **Hermes**: runs the agents and their cron schedules.

## Agents

| Agent          | Does                                                                                     | Tools                                                  |
| -------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| **Scout**      | Finds content elsewhere (e.g. competitor posts) and logs it as a *Content Reference*.    | `log_new_reference`, `create_idea`                     |
| **Researcher** | Researches an approved *Content Idea*, links references and attaches documents, proposes angles and a slug. | `get_task`, `get_document`, `add_research_document`, `update_document`, `log_new_reference`, `research_complete`, `resolve_feedback` |
| **Writer**     | Writes the article in the content repo for the approved slug, opens a PR, reworks on feedback. | `get_task`, `get_document`, `writing_complete`, `resolve_feedback` |

## Workflow

```
Scout logs references ──► Human labels them, creates an Idea ──► Researcher researches
      ▲                                                                   │
      │                                          Human approves angle + slug (or sends back)
      │                                                                   ▼
   (cron)                                     Writer writes + opens PR ──► Human reviews PR
                                                          ▲                     │
                                                          └─── feedback ◄───────┘ approve → done
```

1. **Scout** logs content it finds. Duplicate URLs are ignored.
2. **Human** reviews references (marks them reviewed, labels, dismisses) and creates a *Content Idea* from one or more of them,
   with a research direction.
3. **Researcher** is started by the cron, researches, links references and attaches documents, and submits
   proposed angles and a slug. Any new references it finds start unreviewed, for you to check.
4. **Human** approves the angle and slug, or sends it back with feedback comments.
5. **Writer** is started by the cron, writes the content, opens a pull request and records the link.
6. **Human** reviews the PR. Feedback sends it back to the writer; approval finishes the idea.

## How feedback reaches the agents

You write comments in the UI and send the idea back. The next `get_task` returns them in `open_feedback`
(research comments to the researcher, PR comments to the writer). The agent addresses each one, calls
`resolve_feedback`, and only then can it complete the step. Comments on an idea that is merely waiting for
your review are picked up once you send it back. Details are in [DESIGN.md](DESIGN.md).

## Develop

```bash
npm install
cp .env.example .env                         # DB_PATH for local runs
npm run typecheck
npm run call -- log_new_reference '{"title":"Post","url":"https://example.com/post","labels":["ci"]}'
npm run call -- get_task '{"role":"researcher"}'
npm run human -- show                        # stands in for the UI: create-idea, approve-research, ...
npm run package                              # zip to upload in MCP Express
```

The database file is `DB_PATH` (default `/app/data/content-writer/content.sqlite`; the folder is created if possible).
If it can't be opened, tools fail with an error naming the path, and the server keeps running.
Optional env: `MAX_ACTIVE_TASKS` (default 1), `TASK_LEASE_MINUTES` (default 120).

Code: `src/db.ts` (schema, checked status changes), `src/workflow.ts` (queue), `src/tools/`.
