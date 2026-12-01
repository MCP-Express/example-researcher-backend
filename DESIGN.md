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
Reference ──(human, in UI)──► Idea
Idea:  research_todo → researching → research_review → writing_todo → writing → pr_review → done
                                         ▲ changes          rework ◄──┘ (feedback)
```

MCP tools are for **agents only**. Humans do their steps in the UI (not built here yet), which writes to
the same SQLite file. The tools only allow the status changes an agent may make.

| Phase    | Agent tools (MCP)                                | Human step (UI)                             |
| -------- | ------------------------------------------------ | ------------------------------------------- |
| Scout    | `log_new_reference`                              | label, dismiss, create idea from references |
| Research | `get_task`, `add_research_document`, `research_complete` | review research, approve angle or send back |
| Writing  | `get_task`, `writing_complete`                   | review PR, give feedback, approve           |
| Both     | `resolve_feedback`                               |                                             |

Six tools in total.

- `log_new_reference`: files a reference (title, url, note, labels). If the URL already exists it
  returns "we already have this" with the existing id instead of an error or a duplicate.
- `get_task({ role })`, role is `researcher` or `writer`: returns the role's **current** task, or if it
  has none, claims the next waiting idea (`research_todo`; `writing_todo` or `rework`). It returns
  `null` when nothing is waiting. A role holds **one task at a time**, so there's no release tool; an
  unfinished claim expires after 2h. The result includes the idea's references, documents and open
  feedback for that stage.
- `add_research_document`: attaches a document to the current idea.
- `research_complete`: summary + proposed angles, moves the idea to `research_review`.
- `writing_complete`: PR link, moves the idea to `pr_review`.
- `resolve_feedback`: marks feedback comments addressed, with an optional reply.
- Every status change goes through one checked function and is written to `event`.

## Feedback

One `feedback` table, one row per comment, tagged with the `stage` it belongs to (`research` or `pr`).

1. **Human (UI)** adds comments, then sends the idea back: research stage → `research_todo`,
   PR stage → `rework`. (Approving instead moves it forward.)
2. **Agent** calls `get_task`; the result includes that idea's **open** feedback
   for its own stage only.
3. Agent does the work, calls `resolve_feedback({ ids })` for each comment it addressed (optionally
   with a short reply), then `research_complete` / `writing_complete`.
4. Human sees resolved vs open comments in the UI and approves or sends it back again.

Completing with open feedback left is rejected, so nothing gets silently skipped.

## Data (one SQLite file)

```sql
CREATE TABLE reference (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, url TEXT UNIQUE, note TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','dismissed')),
  created_by TEXT NOT NULL, created_at TEXT NOT NULL  -- created_by: scout | human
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
  author TEXT NOT NULL, resolved_at TEXT, reply TEXT, created_at TEXT NOT NULL
);
CREATE TABLE event (                   -- append-only history
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL,
  type TEXT NOT NULL, actor TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL
);
```

Storage: built-in `node:sqlite`, file at `/data/content-writer/content.sqlite` (the persistent folder on MCP Express;
override with `DB_PATH` locally). Skills for the scout, researcher and writer roles come after the tools.

## Open questions

1. **Target repo:** one global repo, or set per idea?
2. **UI access:** the UI (MCP Express Pages) must read and write the same SQLite file. Can a Page open files in `/data`, or does it only reach the server through tools?
