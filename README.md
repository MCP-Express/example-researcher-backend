# Example Researcher Backend

An [MCP Express](https://mcpexpress.com) server that turns Claude (or any MCP client) into a small
**kanban-based, AI-assisted content research and writing team**. Humans and AI agents share one board
through MCP tools; everything is stored in a **single SQLite file**.

> **Status: design phase.** The workflow and data model are specified in [DESIGN.md](DESIGN.md) and
> are open for review. The tools described below are not implemented yet; only the scaffolded
> `say_hello` example exists.

## How it works

Three AI roles and one human reviewer move work across a board. The human decides at every gate; agents
only do the work in between.

```
 Inbox            research_todo → researching → research_review     (human approves angle)
 (topics)  ──►                                        │
 human approves                                       ▼
                  writing_todo → writing → pr_review → done          (human reviews the PR)
                                    ▲          │
                                    └─ rework ◄┘  (human feedback)
```

1. **Scout** (an agent, or you) files *topics*: interesting content such as a competitor's blog post.
2. **You review the topics.** Approving one creates a *task* with a general direction for research.
3. **Researcher** claims the task, researches it, and attaches the documents it finds. It submits a
   summary with proposed angles.
4. **You review the research** and approve the angle the article should take.
5. **Writer** claims the task, writes the content in the target repository, opens a pull request and
   records the PR link on the task. Then it waits.
6. **You give feedback** on the PR. The task moves to *rework*; the writer picks up the feedback, updates the
   PR and resubmits, until you approve it.

Agents *pull* work (`claim_task`), because MCP servers can't push to clients. Claims expire, so a crashed
agent never blocks the board.

## Planned tools

| Group      | Tools                                                                                           |
| ---------- | ----------------------------------------------------------------------------------------------- |
| Topics     | `create_topic`, `list_topics`, `approve_topic`, `reject_topic`                                  |
| Board      | `get_board`, `get_task`, `create_task`, `update_task`                                           |
| Agent work | `claim_task`, `release_task`, `add_document`, `list_documents`, `get_document`, `submit_research`, `submit_draft`, `resolve_feedback` |
| Review     | `approve_research`, `request_research_changes`, `add_feedback`, `request_pr_changes`, `approve_pr` |

Plus **skills** that teach each agent its workflow (`scout-topics`, `research-task`, `write-content`) and
**prompts** for you (`review-board`, `review-research`). Details, rules and the SQL schema are in
[DESIGN.md](DESIGN.md).

## Storage

One SQLite file (built-in `node:sqlite`, no native dependencies), default `./data/content.sqlite`,
configurable with `DB_PATH`. Topics, tasks, research documents, feedback and an event history all live in it,
so a backup is a file copy.

> **Open risk:** this assumes the host keeps the file between calls. Please read the open questions in
> [DESIGN.md](DESIGN.md#8-open-questions-need-a-decision-before-building) before we start building.

## Development

```bash
npm install
npm run call -- say_hello '{"name":"Ada"}'   # run a tool locally
npm run typecheck
npm run package                              # build the zip to upload
```

Tools live in `src/tools/`, prompts in `src/prompts/`, skills in `src/skills/`, and every one is exported
from `src/mcp.ts`. Secrets go in a git-ignored `.env` locally and in the server's **Environment Secrets**
tab on MCP Express. Upload the zip from `npm run package` in the server's **Tools** tab.

This project includes a Claude skill in `.claude/skills/mcpexpress-builder/`; ask Claude Code to
"create a tool that ..." and it follows the project's conventions.
