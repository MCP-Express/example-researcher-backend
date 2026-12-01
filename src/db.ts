// SQLite access for the whole server. One lazy connection, schema migration, and the single
// function that is allowed to change an idea's status. Keep the schema in sync with DESIGN.md.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export type Status =
  | "research_todo"
  | "researching"
  | "research_review"
  | "writing_todo"
  | "writing"
  | "pr_review"
  | "done"
  | "cancelled";

// Every allowed status change. Agents only trigger the ones their tools perform; the rest are for
// the human UI and for releasing abandoned work.
const TRANSITIONS: Record<Status, Status[]> = {
  research_todo: ["researching", "cancelled"],
  researching: ["research_review", "research_todo", "cancelled"],
  research_review: ["writing_todo", "research_todo", "cancelled"],
  writing_todo: ["writing", "cancelled"],
  writing: ["pr_review", "writing_todo", "cancelled"],
  pr_review: ["done", "writing_todo", "cancelled"],
  done: [],
  cancelled: [],
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reference (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, url TEXT UNIQUE, note TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','dismissed')),
  reviewed_at TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reference_label (
  reference_id INTEGER NOT NULL REFERENCES reference(id) ON DELETE CASCADE,
  label TEXT NOT NULL, PRIMARY KEY (reference_id, label)
);
CREATE TABLE IF NOT EXISTS idea (
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, direction TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'research_todo' CHECK (status IN
    ('research_todo','researching','research_review','writing_todo',
     'writing','pr_review','done','cancelled')),
  proposed_angles TEXT,
  angle TEXT,
  slug TEXT UNIQUE,
  pr_url TEXT, revision INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT, started_at TEXT, lease_expires_at TEXT,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idea_reference (
  idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  reference_id INTEGER NOT NULL REFERENCES reference(id),
  PRIMARY KEY (idea_id, reference_id)
);
CREATE TABLE IF NOT EXISTS document (
  id INTEGER PRIMARY KEY, idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('source','note','data','summary')),
  title TEXT NOT NULL, url TEXT, mime_type TEXT NOT NULL DEFAULT 'text/markdown',
  content TEXT, blob BLOB, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY, idea_id INTEGER NOT NULL REFERENCES idea(id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('research','pr')), body TEXT NOT NULL,
  author TEXT NOT NULL, resolved_at TEXT, reply TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS event (
  id INTEGER PRIMARY KEY, entity TEXT NOT NULL, entity_id INTEGER NOT NULL,
  type TEXT NOT NULL, actor TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idea_status ON idea (status, id);
CREATE INDEX IF NOT EXISTS document_idea ON document (idea_id);
CREATE INDEX IF NOT EXISTS feedback_open ON feedback (idea_id) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS event_entity ON event (entity, entity_id);
`;

export type Row = Record<string, any>;

export const dbPath = () => process.env.DB_PATH || "/data/content-writer/content.sqlite";
export const now = () => new Date().toISOString();

let conn: DatabaseSync | undefined;

/** The shared connection, created on first use (never at import time). A failure is not cached, so the next call retries. */
export function db(): DatabaseSync {
  if (conn) return conn;
  const path = dbPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const d = new DatabaseSync(path);
    d.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");
    const version = (d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version < 1) d.exec(SCHEMA);
    else {
      if (version < 2) d.exec("ALTER TABLE reference ADD COLUMN reviewed_at TEXT");
      if (version < 3) d.exec("ALTER TABLE document ADD COLUMN updated_at TEXT");
    }
    // Version 4 retires the 'rework' status: a writing_todo idea that has a pr_url is a rework.
    if (version < 4) d.exec("UPDATE idea SET status = 'writing_todo' WHERE status = 'rework'; PRAGMA user_version = 4");
    return (conn = d);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Cannot open the database at ${path}: ${reason}. ` +
        "Set the DB_PATH environment variable to a writable file path (e.g. /data/content-writer/content.sqlite).",
    );
  }
}

export const all = <T = Row>(sql: string, ...params: SQLInputValue[]) => db().prepare(sql).all(...params) as T[];
export const one = <T = Row>(sql: string, ...params: SQLInputValue[]) =>
  db().prepare(sql).get(...params) as T | undefined;
export const run = (sql: string, ...params: SQLInputValue[]) => db().prepare(sql).run(...params);

/** Run `fn` in a write transaction, so two callers (agent and UI) can never interleave. */
export function tx<T>(fn: () => T): T {
  const d = db();
  d.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    d.exec("COMMIT");
    return result;
  } catch (error) {
    d.exec("ROLLBACK");
    throw error;
  }
}

export function logEvent(entity: string, entityId: number, type: string, actor: string, data?: unknown) {
  run(
    "INSERT INTO event (entity, entity_id, type, actor, data, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    entity,
    entityId,
    type,
    actor,
    data === undefined ? null : JSON.stringify(data),
    now(),
  );
}

/**
 * The only way to change an idea's status. Checks the transition is allowed, applies `extra` columns
 * (names come from code, values are bound parameters) and writes the event. Call inside `tx`.
 */
export function transition(ideaId: number, to: Status, actor: string, extra: Record<string, SQLInputValue> = {}) {
  const idea = one<{ status: Status }>("SELECT status FROM idea WHERE id = ?", ideaId);
  if (!idea) throw new Error(`Idea ${ideaId} does not exist.`);
  if (!TRANSITIONS[idea.status].includes(to)) {
    throw new Error(`Idea ${ideaId} is ${idea.status}; it cannot move to ${to}.`);
  }
  const columns = Object.keys(extra);
  const sets = ["status = ?", "updated_at = ?", ...columns.map((c) => `${c} = ?`)].join(", ");
  run(`UPDATE idea SET ${sets} WHERE id = ?`, to, now(), ...columns.map((c) => extra[c] as SQLInputValue), ideaId);
  logEvent("idea", ideaId, "idea.status_changed", actor, { from: idea.status, to });
}
