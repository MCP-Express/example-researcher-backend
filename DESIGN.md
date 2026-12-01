# Design: AI-assisted content research & writing board

Status: **draft for review**. Nothing below is implemented yet. The goal of this document is to agree
on the model, the workflow and the tool surface before writing code. Open questions are at the end.

## 1. Goals and non-goals

**Goals**

- One kanban board that humans and AI agents share through MCP tools.
- Three agent roles (scout, researcher, writer) plus the human reviewer, each with a clear job.
- Humans stay in control: an agent can never move work past a review gate.
- All state (topics, tasks, research documents, feedback, history) lives in **one SQLite file**.

**Non-goals (for v1)**

- No web UI. The "board" is whatever the MCP client renders from `get_board`; a UI can be added later
  on top of the same tools.
- No user accounts or auth beyond what MCP Express provides.
- The server does not call GitHub or do web research itself. Agents use their own tools (web search,
  `git`, `gh`) and report results back through ours.

## 2. Roles

| Role           | Who                  | Responsibility                                                                 |
| -------------- | -------------------- | ------------------------------------------------------------------------------ |
| **scout**      | AI agent *or* human  | Finds interesting content (competitor posts, trends) and files **topics**.     |
| **researcher** | AI agent             | Researches an approved task, attaches documents, proposes angles.              |
| **writer**     | AI agent             | Writes the content in the target repo, opens a PR, reworks on feedback.        |
| **reviewer**   | Human                | Approves topics, approves the research angle, reviews the PR and gives feedback. |

Every write tool takes an `actor` string (`"scout"`, `"researcher"`, `"writer"`, or `"human:<name>"`)
that is stored in the event log. See open question 3 on how strictly this can be enforced.

## 3. Concepts

- **Topic**: a cheap lead. Scouts may file many; most get rejected. Has a title, optional source URL and
  a short pitch. Lives in the *Inbox*, outside the task pipeline.
- **Task**: committed work. Created when a topic is approved (or directly by a human). Carries the
  *research direction*, later the approved *angle*, and finally the *PR link*. Moves through the board.
- **Document**: anything the researcher attaches to a task: a source article snapshot, notes, a data
  file, and the final research summary. Stored inside the SQLite file.
- **Feedback**: a human comment on a task, tied to a stage (research or PR). Unresolved feedback is what
  triggers rework.
- **Event**: an append-only log entry for every change (who, what, when). Gives history and an audit trail.

Topics and tasks are separate on purpose: scouts can be noisy without polluting the board, and a task
always represents a human decision to invest effort.

## 4. Workflow

```mermaid
flowchart LR
    subgraph Inbox
      T[topic: proposed]
    end
    T -- "human approves (+direction)" --> RT
    T -- "human rejects" --> X1[topic: rejected]

    subgraph Board
      RT[research_todo] -- "researcher claims" --> R[researching]
      R -- "submit_research" --> RR[research_review]
      RR -- "human approves angle" --> WT[writing_todo]
      RR -- "human requests changes" --> RT
      WT -- "writer claims" --> W[writing]
      W -- "submit_draft (PR link)" --> PR[pr_review]
      PR -- "human leaves feedback" --> RW[rework]
      RW -- "writer claims" --> W
      PR -- "human approves" --> D[done]
    end
    RT & WT & RW -. "human cancels" .-> C[cancelled]
```

Kanban columns = task `status`, in this order:
`research_todo → researching → research_review → writing_todo → writing → pr_review → (rework) → done`.
`cancelled` exists but is hidden from the default board.

### Human gates (agents must not pass these)

| Gate                  | Moves                                   | Tool                       |
| --------------------- | --------------------------------------- | -------------------------- |
| Topic approval        | topic `proposed` → task `research_todo` | `approve_topic`            |
| Angle approval        | `research_review` → `writing_todo`      | `approve_research`         |
| Research rejected     | `research_review` → `research_todo`     | `request_research_changes` |
| PR feedback           | `pr_review` → `rework`                  | `request_pr_changes`       |
| PR approval           | `pr_review` → `done`                    | `approve_pr`               |

Agent-driven transitions: `claim_task` (todo → in progress), `submit_research`, `submit_draft`.

### How agents learn there is work

MCP is request/response: the server cannot push to an agent. Agents therefore **pull**: each role
calls `claim_task({ role })`, which atomically returns the oldest task waiting for that role
(`research_todo` for researcher; `writing_todo` or `rework` for writer) or `null`. Agents run on a
schedule or when the user asks them to ("check the board"). The scout role needs no queue; it just
creates topics.

Claiming sets `claimed_by` and a lease (`lease_expires_at`, default 2h). An expired lease makes the task
claimable again, so a crashed agent never blocks the board. `release_task` hands it back voluntarily.

### Rework loop

1. Human calls `add_feedback` (one or many comments), then `request_pr_changes`.
2. Task goes to `rework`; `revision` increments.
3. Writer claims it and gets the task **plus all unresolved feedback** in one call.
4. Writer pushes to the same branch/PR, calls `resolve_feedback` for each addressed comment, then
   `submit_draft` again, which returns the task to `pr_review`.

Review comments made directly on GitHub are *not* synced automatically; the human should paste the
gist via `add_feedback`, or the writer agent may read the PR itself (its own tooling) and record that.

## 5. Data model (SQLite)

Timestamps are ISO-8601 UTC strings. IDs are integer autoincrement. Enums are enforced with `CHECK`.

```sql
CREATE TABLE topic (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  source_url  TEXT,                       -- e.g. a competitor blog post
  pitch       TEXT,                       -- why this is interesting
  status      TEXT NOT NULL DEFAULT 'proposed'
              CHECK (status IN ('proposed','approved','rejected')),
  created_by  TEXT NOT NULL,              -- actor
  decided_by  TEXT,
  decision_note TEXT,
  task_id     INTEGER REFERENCES task(id),-- set when approved
  created_at  TEXT NOT NULL,
  decided_at  TEXT
);

CREATE TABLE task (
  id               INTEGER PRIMARY KEY,
  title            TEXT NOT NULL,
  direction        TEXT NOT NULL,         -- human's research direction / brief
  status           TEXT NOT NULL DEFAULT 'research_todo'
                   CHECK (status IN ('research_todo','researching','research_review',
                                     'writing_todo','writing','pr_review','rework',
                                     'done','cancelled')),
  priority         INTEGER NOT NULL DEFAULT 0,   -- higher = claimed first
  proposed_angles  TEXT,                  -- JSON array written by researcher
  angle            TEXT,                  -- the angle the human approved
  repo             TEXT,                  -- "owner/name" where content is written
  branch           TEXT,
  pr_url           TEXT,
  revision         INTEGER NOT NULL DEFAULT 0,
  claimed_by       TEXT,
  lease_expires_at TEXT,
  created_by       TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE document (
  id          INTEGER PRIMARY KEY,
  task_id     INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('source','note','data','summary')),
  title       TEXT NOT NULL,
  url         TEXT,                       -- where it was found, if anywhere
  mime_type   TEXT NOT NULL DEFAULT 'text/markdown',
  content     TEXT,                       -- text documents
  blob        BLOB,                       -- binary documents (size-capped)
  sha256      TEXT NOT NULL,              -- dedupe + integrity
  created_by  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  UNIQUE (task_id, sha256)
);

CREATE TABLE feedback (
  id          INTEGER PRIMARY KEY,
  task_id     INTEGER NOT NULL REFERENCES task(id) ON DELETE CASCADE,
  stage       TEXT NOT NULL CHECK (stage IN ('research','pr')),
  body        TEXT NOT NULL,
  author      TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE event (                      -- append-only
  id          INTEGER PRIMARY KEY,
  entity      TEXT NOT NULL CHECK (entity IN ('topic','task','document','feedback')),
  entity_id   INTEGER NOT NULL,
  type        TEXT NOT NULL,              -- 'task.status_changed', 'document.added', ...
  actor       TEXT NOT NULL,
  data        TEXT,                       -- JSON (e.g. {"from":"researching","to":"research_review"})
  created_at  TEXT NOT NULL
);

CREATE INDEX task_status ON task (status, priority DESC, created_at);
CREATE INDEX document_task ON document (task_id);
CREATE INDEX feedback_open ON feedback (task_id) WHERE resolved_at IS NULL;
CREATE INDEX event_entity ON event (entity, entity_id);
```

Rules:

- Every status change goes through one function that checks the allowed-transition table, writes the
  `event` row and updates the task in a single transaction. Tools never `UPDATE task SET status` directly.
- Schema version is tracked with `PRAGMA user_version`; migrations run lazily on first use.
- `PRAGMA foreign_keys = ON`, `journal_mode = WAL`, `busy_timeout = 5000`.

## 6. Tool surface

All tool names are snake_case verb_noun. Inputs are validated with zod; failures throw errors with a
message the agent can act on (for example "Task 4 is in research_review, not researching").

### Topics (scout, human)

| Tool             | Who          | Purpose                                                            |
| ---------------- | ------------ | ------------------------------------------------------------------ |
| `create_topic`   | scout, human | File a topic: title, optional `source_url`, `pitch`. Dedupes on URL. |
| `list_topics`    | any          | List topics, filter by status (default `proposed`).                |
| `approve_topic`  | **human**    | Creates a task from the topic with a `direction`; optional repo, priority. |
| `reject_topic`   | **human**    | Rejects with an optional note (scouts can read it to learn taste). |

### Board and tasks

| Tool          | Who       | Purpose                                                                          |
| ------------- | --------- | -------------------------------------------------------------------------------- |
| `get_board`   | any       | Tasks grouped by column with counts, claim holder and unresolved-feedback count.  |
| `get_task`    | any       | Full task: fields, documents (metadata only), feedback, recent events.            |
| `create_task` | **human** | Create a task directly, skipping topics.                                          |
| `update_task` | **human** | Edit title, direction, priority, repo; or `cancel` it.                            |

### Working a task (agents)

| Tool                 | Who        | Purpose                                                                  |
| -------------------- | ---------- | ------------------------------------------------------------------------ |
| `claim_task`         | researcher, writer | Atomically claim the next task for the role; returns it with context (direction, angle, documents, unresolved feedback). |
| `release_task`       | researcher, writer | Give a claimed task back without finishing.                       |
| `add_document`       | researcher | Attach a document (text or small binary) to a task.                      |
| `list_documents`     | any        | Document metadata for a task.                                            |
| `get_document`       | any        | Content of one document.                                                 |
| `submit_research`    | researcher | Provide the summary document id and `proposed_angles`; → `research_review`. |
| `submit_draft`       | writer     | Provide `pr_url` (+ branch); → `pr_review`.                              |
| `resolve_feedback`   | writer     | Mark feedback items addressed.                                           |

### Review (human)

| Tool                        | Purpose                                                      |
| --------------------------- | ------------------------------------------------------------ |
| `approve_research`          | Pick/write the `angle`; `research_review` → `writing_todo`.  |
| `request_research_changes`  | Comment + back to `research_todo`.                           |
| `add_feedback`              | Add a comment to a task (stage `research` or `pr`).          |
| `request_pr_changes`        | `pr_review` → `rework`.                                      |
| `approve_pr`                | `pr_review` → `done`.                                        |

### Prompts and skills

- **Skills** (agents load these to follow the workflow): `scout-topics`, `research-task`, `write-content`.
  Each names the exact tools to call, in order, and states that the agent must stop at its gate.
- **Prompts** (humans pick these as slash commands): `review-board` (summarise what needs my attention),
  `review-research` (walk me through a task's research and angles).

## 7. Storage and runtime

- **Engine:** Node's built-in `node:sqlite` (`DatabaseSync`). It needs no npm dependency and no native
  build, which matches MCP Express's rule that native packages such as `better-sqlite3` do not run.
  It prints an `ExperimentalWarning`, and its API may change; we wrap it in `src/db.ts` so only one file
  would need to change.
- **Location:** `process.env.DB_PATH`, default `./data/content.sqlite`. One lazily created connection,
  never at import time (per the MCP Express conventions).
- **Concurrency:** WAL mode + `busy_timeout`; `claim_task` runs `BEGIN IMMEDIATE` so two agents
  cannot claim the same task.
- **Documents in the DB:** keeps the "single file" promise and makes backup a file copy. Binary
  documents are capped (default 5 MB each) so the file stays manageable; large artefacts should be stored
  as a link.

## 8. Open questions (need a decision before building)

1. **Does the file persist on MCP Express?** The whole design assumes a writable, durable filesystem.
   If the hosted runtime resets its disk between deployments or instances, the SQLite file would be lost.
   Options: (a) confirm persistence/volume support; (b) run it self-hosted/local; (c) switch to a hosted
   SQLite-compatible database (for example Turso over HTTP), which breaks the "single file" goal.
   *This is the biggest risk.*
2. **Node version on MCP Express.** `node:sqlite` needs Node 22.5+. If the runtime is older we need a
   WASM build (`sql.js`) that exports to a file after each write.
3. **How strict is the human/agent split?** Without per-caller auth, `actor` is self-declared; the state
   machine prevents skipping steps, and tool descriptions tell agents not to call human tools, but a
   misbehaving agent could. Does MCP Express support separate credentials or tool allow-lists per client?
   If so, we expose the **human** tools to the reviewer's client only.
4. **Target repo(s).** One content repo (set globally in env, for example `CONTENT_REPO`) or chosen per
   task? The design allows `task.repo`; default is per-task with an env fallback.
5. **Document types.** Is text/markdown plus small binaries enough, or do you want to store full-page
   snapshots/PDFs of competitor posts? (Affects size caps.)
6. **Multiple pieces per task?** Currently one task = one article = one PR.
7. **Notifications.** Pull-only for now. Do you want a webhook/Slack ping when a task reaches a human gate?

## 9. Implementation plan (after the design is approved)

1. `src/db.ts` (connection, migrations, transition helper) and tests via `npm run call`.
2. Topic tools, then board/task tools.
3. Claiming + research tools, then writing/review tools.
4. Skills and prompts.
5. Docs pass, `npm run typecheck`, `npm run package`.
