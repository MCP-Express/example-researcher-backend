# Design

Implemented: `src/db.ts` (schema, status changes), `src/workflow.ts` (queue), `src/tools/` (ten tools).

## Concepts

- **Content Reference**: something we picked up elsewhere (a competitor post, an article). Has a URL,
  a short note, **labels** and a **reviewed** flag. Filed by a scout agent, a researcher or a human.
- **Content Idea**: where content creation starts. Built from one or more references (merged by label
  or picked by hand) plus a human's research direction. This is the card on the board.
- **Document**: research material the researcher attaches to an idea.
- **Feedback**: a human comment on an idea, written in the UI, that an agent must address.

References are cheap and noisy; ideas are a human decision to invest effort.

## Flow

```
Reference ──(human, in UI)──► Idea
Idea:  research_todo → researching → research_review → writing_todo → writing → pr_review → done
           ▲                              │                  ▲                      │
           └──── human: send back ────────┘                  └─ human: send back ───┘
                 (feedback, stage research)                      (feedback, stage pr)
```

At `research_review` the human approves (→ `writing_todo`) or sends it back (→ `research_todo`). At `pr_review`
the human approves (→ `done`) or sends it back (→ `writing_todo`). An idea can also be `cancelled` from any
non-final status.

MCP tools are for **agents only**. Humans do their steps in the UI (not built here yet), which writes to
the same SQLite file. The tools only allow the status changes an agent may make.

| Phase    | Agent tools (MCP)                                | Human step (UI)                             |
| -------- | ------------------------------------------------ | ------------------------------------------- |
| Scout    | `log_new_reference`                              | review references (mark reviewed), label, dismiss, create idea from them |
| Research | `get_task`, `add_research_document`, `update_document`, `research_complete` | review research, approve angle **and slug** (editable) or send back |
| Writing  | `get_task`, `writing_complete`                   | review PR, give feedback, approve           |
| Any      | `create_idea`, `search`, `get_document`, `resolve_feedback` |                                             |

Ten tools in total. The team works on **one task at a time** by default.

- `log_new_reference`: files a reference (title, url, note, labels). If the URL already exists it
  returns "we already have this" with the existing id instead of an error or a duplicate. By default a reference
  stands on its own. With `to_current_task: true` (researcher or writer, after `get_task`) it is also linked to the task in
  progress, including when the URL already exists; it fails with a clear message if nothing is in progress. New
  references start **unreviewed**.
- `create_idea`: an agent can add an idea (title, research direction, optional reference ids) on the user's
  behalf or for itself. It starts in `research_todo` and is recorded as created by `agent`, so the UI can show it.
  Optional, for splitting a big idea whose research is already done: `initial_status: "research_review"` with a
  `research_summary` (stored as the idea's summary document) starts it in `research_review`, so it skips the
  research queue and waits for the human to approve an angle and slug. `document_ids` copies existing documents
  onto the new idea (the originals stay; a copied `summary` becomes a `note`).
- `search({ type, query, limit? })`: `type` is `idea` or `reference`. Every word in `query` must match the
  title, note/direction, URL, slug or a label (reference labels). Newest first. Read-only.
- `get_task({ role? })`: meant to be called by a cron job. `role` (`researcher` or `writer`) is optional and
  only filters which phase the caller wants, so research and writing can run on separate schedules.
  1. If a task is **in progress** (`researching` / `writing`), return it with `fresh: false` and how
     long it has been running. (If a role is given and the busy task is the other phase, return `null`.)
  2. Else, if fewer than `MAX_ACTIVE_TASKS` are in progress (it is exactly 1 by default), **start** the next waiting one and return it
     with `fresh: true`. Order: `writing_todo`, then `research_todo`; within `writing_todo`, ideas that already have a PR (sent back for changes) come first, then oldest first.
  3. Else return `null`.
  The task's `status` tells the cron which agent to run. The result includes the idea (with the `proposed_angles` and `slug` from the last research, and the approved `angle`), its references,
  the document list and open feedback for that stage. A task in progress longer than `TASK_LEASE_MINUTES`
  is considered abandoned and goes back to its waiting status, so a crashed agent never blocks the team.
  The cron should only start an agent when `fresh` is true, otherwise it would double-start one.
  Tip: with one team slot, a research-only cron can keep the slot busy while approved ideas wait to be
  written. Use a single cron without `role` (it finishes `writing_todo` first), or make sure the
  writer cron runs at least as often as the researcher cron.

- `get_document({ id })`: reads the full text of one document. `get_task` lists the idea's documents as
  **metadata only** (`id`, `title`, `kind`, `url`, `mime_type`, `chars`, `created_at`, `updated_at`), never their text, so
  the result stays small. The agent loads only what it needs: its own earlier notes when an idea was sent back, or the
  research summary and sources when writing. Read-only.
- `update_document({ id, content?, title? })`: the researcher replaces the text and/or title of a document on the idea
  it is working on (read it first with `get_document`). The research summary is excluded: it changes only through
  `research_complete`. Sets `updated_at`.
- `add_research_document`: attaches a document to the current idea.
- `research_complete`: summary, proposed angles and a **slug** (lowercase, hyphens, e.g. `how-to-pick-a-vector-db`).
  Rejected if another idea already uses the slug. Moves the idea to `research_review`. A new submission
  **replaces** the previous summary; source, note and data documents are kept.
- `writing_complete`: PR link, moves the idea to `pr_review`.
- `resolve_feedback`: marks feedback comments addressed, with an optional reply.
- Every status change goes through one checked function and is written to `event`.

## Feedback

One `feedback` table, one row per comment, tagged with the `stage` it belongs to (`research` or `pr`).

1. **Human (UI)** adds comments with the matching `stage`, then sends the idea back: research stage →
   `research_todo`, PR stage → `writing_todo`. (Approving instead moves it forward.)
2. **Agent** calls `get_task`. The result has an `open_feedback` list: unresolved comments for the phase it
   is working on (`research` comments for the researcher, `pr` comments for the writer), each with `id`,
   `body`, `author` and `created_at`. Comments from the other stage are never shown.
3. Agent does the work, then calls `resolve_feedback({ items: [{ id, reply? }] })` for each comment it
   addressed, then `research_complete` / `writing_complete`.
4. Human sees resolved vs open comments and replies in the UI and approves or sends it back again.

Completing with open feedback left is rejected, so nothing gets silently skipped.

Things to know:

- Feedback only reaches an agent once the idea is **sent back**. A comment left on an idea that is waiting in
  `research_review` or `pr_review` is not picked up until the status changes.
- Calling `get_task` again reloads the task, so a comment added while an agent is working shows up on its next
  `get_task` call.
- A comment with the wrong `stage` is invisible to the agent that needs it, so the UI must set it correctly.

Every reference has a **reviewed** flag (`reviewed_at`, empty until a human sets it in the UI). Agents can't set it;
`get_task` and `search` show it as `reviewed: true/false`, so you can go through unreviewed references yourself,
including ones the researcher added, before an idea moves forward. It is a signal, not a lock: nothing is blocked
automatically. The schema version is 4; older databases are upgraded on first use (version 4 retires the `rework` status: such ideas become `writing_todo`, and a `writing_todo` idea with a `pr_url` is a rework).

## What the UI writes

The UI (a Page) writes to the same file. It does these, following the status changes in `src/db.ts`
(`TRANSITIONS`) and writing an `event` row for each:

| Human action               | Writes                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| Mark a reference reviewed  | `reference.reviewed_at = now`                                                               |
| Label / dismiss a reference| rows in `reference_label`; `reference.status = 'dismissed'`                                  |
| Create an idea             | `idea` (created_by `human`) + `idea_reference` rows; starts in `research_todo`              |
| Send research back         | `feedback` (stage `research`) + status `research_todo`                                      |
| Approve angle and slug     | `idea.angle`, `idea.slug` (editable), status `writing_todo`                                 |
| Request PR changes         | `feedback` (stage `pr`) + status `writing_todo`, `revision + 1`                             |
| Approve the PR             | status `done`                                                                               |
| Cancel an idea             | status `cancelled`                                                                          |

`npm run human` (`scripts/human.ts`) does these against the same database and is a working reference.

## Data (one SQLite file)

```sql
CREATE TABLE reference (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, url TEXT UNIQUE, note TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','dismissed')),
  reviewed_at TEXT,                    -- NULL until a human has looked at it (set in the UI)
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
     'writing','pr_review','done','cancelled')),
  proposed_angles TEXT,  -- JSON array, from the researcher
  angle TEXT,            -- approved by a human
  slug TEXT UNIQUE,      -- proposed by the researcher, approved by a human
  pr_url TEXT, revision INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT, started_at TEXT, lease_expires_at TEXT,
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
  content TEXT, blob BLOB, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT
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
override with `DB_PATH`; if the file can't be opened, tool calls fail with a message naming the path while the server stays up).

## Configuration (env, all optional)

| Variable            | Default | Meaning                                              |
| ------------------- | ------- | ---------------------------------------------------- |
| `MAX_ACTIVE_TASKS`  | `1`     | Tasks in progress at once, for the whole team.        |
| `TASK_LEASE_MINUTES`| `120`   | After this, an unfinished in-progress task is released. |
| `DB_PATH`           | `/data/content-writer/content.sqlite` | Database file.          |

## Decided

- The SQLite file lives in `/data/content-writer/` and persists; Node 22.5+ is available.
- The UI is an MCP Express Page that opens the same SQLite file directly.
- One content repo; the writer agent already knows how to write into it and only needs the approved slug.

## Not in v1

- `MAX_ACTIVE_TASKS` above 1 works only if `get_task` can tell whose in-progress task is whose (a worker id).
  The default of 1 doesn't need it.

No open questions.
