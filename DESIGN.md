# Design (draft)

Not implemented yet. Review this, then we build.

## Concepts

- **Content Reference**: something we picked up elsewhere (a competitor post, an article). Has a URL,
  a short note and **labels**. Filed by a scout agent or a human.
- **Content Idea**: where content creation starts. Built from one or more references (merged by label
  or picked by hand) plus a human's research direction. This is the card on the board.
- **Document**: research material the researcher attaches to an idea.
- **Feedback**: a human comment on an idea, to be addressed.

References are cheap and noisy; ideas are a human decision to invest effort.

## Flow

```
Reference ──(human picks refs, writes direction)──► Idea
Idea:  research_todo → researching → research_review → writing_todo → writing → pr_review → done
                                         ▲ changes          rework ◄──┘ (feedback)
```

| Step                  | Who        | Tool                                |
| --------------------- | ---------- | ----------------------------------- |
| File + label refs     | scout/human| `create_reference`, `label_reference` |
| Create idea from refs | **human**  | `create_idea`                       |
| Research              | researcher | `claim_idea`, `add_document`, `submit_research` |
| Approve angle         | **human**  | `approve_research` / `request_research_changes` |
| Write + open PR       | writer     | `claim_idea`, `submit_draft` (PR link) |
| Review                | **human**  | `add_feedback`, `request_pr_changes` / `approve_pr` |
| Rework                | writer     | `claim_idea` (gets open feedback), `resolve_feedback`, `submit_draft` |

Reading: `list_references` (filter by label), `get_board`, `get_idea`, `get_document`.

Rules:
- Agents **pull** work with `claim_idea({ role })`; claims expire after 2h so nothing gets stuck.
- Every status change goes through one checked transition function and is written to an event log.
- Bold steps are human gates; agents never call them (see open question 3).

## Data (one SQLite file)

```sql
CREATE TABLE reference (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, url TEXT UNIQUE, note TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','dismissed')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE reference_label (
  reference_id INTEGER NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  label TEXT NOT NULL, PRIMARY KEY (reference_id, label)
);
CREATE TABLE idea (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, direction TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'research_todo' CHECK (status IN
    ('research_todo','researching','research_review','writing_todo',
     'writing','pr_review','rework','done','cancelled')),
  angle TEXT, repo TEXT, pr_url TEXT, revision INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT, lease_expires_at TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE idea_reference (          -- many-to-many: merge refs into an idea
  idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  reference_id INTEGER NOT NULL REFERENCES reference(id),
  PRIMARY KEY (idea_id, reference_id)
);
CREATE TABLE document (
  id INTEGER PRIMARY KEY, idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('source','note','data','summary')),
  title TEXT NOT NULL, url TEXT, mime_type TEXT NOT NULL DEFAULT 'text/markdown',
  content TEXT, blob BLOB, created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY, idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('research','pr')), body TEXT NOT NULL,
  author TEXT NOT NULL, resolved_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE event (                   -- append-only history
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL,
  type TEXT NOT NULL, actor TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL
);
```

Storage: built-in `node:sqlite` (no native deps), file at `DB_PATH` (default `./data/content.sqlite`).
Skills for each agent role and review prompts for the human come after the tools.

## Open questions

1. **Does the SQLite file persist on MCP Express?** If the host resets its disk, we lose the data. Biggest risk.
2. **Node 22.5+ available?** Needed for `node:sqlite`.
3. **Can agents be blocked from the human tools?** Without per-client credentials, `actor` is self-declared.
4. **Target repo:** one global repo, or set per idea?
