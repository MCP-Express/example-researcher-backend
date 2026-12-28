# Example Researcher Backend

An MCP server for building the base of blog posts: collect **signals** (analytics, content, trends, notes), turn them
into **post ideas** and keep the **research** behind them. See [DESIGN.md](DESIGN.md) for the concept and data objects.

## What the server offers

| Kind  | Name                   | Does                                                  |
| ----- | ---------------------- | ----------------------------------------------------- |
| Tool  | `create_entry`         | Creates a signal, idea or research                    |
| Tool  | `update_entry`         | Changes only the fields sent                          |
| Tool  | `search_entries`       | Finds entries by type, status, date range or words    |
| Tool  | `get_entry`            | Reads one entry in full, with what is linked to it    |
| Skill | `working-with-entries` | How to choose a type, write research and update safely |

Only people mark an idea `needs_research`, `written` or `rejected`. No tool does that, and no tool deletes anything.
To send research back, a person also writes a revision note on it. No tool writes one.

## Develop

```bash
npm install
cp .env.example .env                  # DB_PATH for local runs
npm run typecheck
npm run call -- create_entry '{"type":"note","note":"Readers ask about setup"}'
npm run call -- search_entries '{}'
npm run human -- 3 needs_research     # a person's decision on idea 3, until there is a UI
npm run package                       # zip to upload in MCP Express
```

The database is one SQLite file, `DB_PATH` (default `/data/content-base/content.sqlite`).

Code: `src/entries.ts` (fields and rules per type), `src/db.ts` (schema), `src/tools/`, `src/skills/`.

## Not done yet

- **UI.** The pages in `pages/` belong to the earlier design and do not work with this database.
- **First draft.** Part of the concept, but not defined yet.
