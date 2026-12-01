# Example Researcher Backend

An [MCP Express](https://mcpexpress.com) server for a kanban-style, AI-assisted content research and
writing workflow. Humans and AI agents share one board through MCP tools; all data lives in a single
SQLite file.

> **Status: design phase.** See [DESIGN.md](DESIGN.md). Only the scaffolded `say_hello` tool exists so far.

## Idea

1. A scout (agent or you) files **Content References**: content found elsewhere, with labels.
2. You turn one or more references into a **Content Idea** and give a research direction.
3. A researcher agent researches it and attaches documents.
4. You approve the angle.
5. A writer agent writes the content, opens a pull request and links it on the idea.
6. You give feedback; the writer reworks it until you approve.

Agents use MCP tools named after each phase (`log_new_reference`, `research_complete`, ...). You work in a
separate UI on the same SQLite file (`/data/content-writer/`), so agents can never approve their own work.

## Develop

```bash
npm install
npm run call -- say_hello '{"name":"Ada"}'   # run a tool locally
npm run typecheck
npm run package                              # zip to upload in MCP Express
```

Tools: `src/tools/`, prompts: `src/prompts/`, skills: `src/skills/`, all exported from `src/mcp.ts`.
