// SQLite access for the whole server: one lazy connection and the schema.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

// One table for every entry. Type-specific fields live in `fields` (JSON); see src/entries.ts.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS entry (
  id INTEGER PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('analytics','content','trend','note','idea','research')),
  fields TEXT NOT NULL,
  status TEXT CHECK (status IN ('open','needs_research','research_ready','rejected')),
  added_by TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK ((type = 'idea') = (status IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS entry_content_url ON entry (json_extract(fields, '$.url')) WHERE type = 'content';
CREATE UNIQUE INDEX IF NOT EXISTS entry_research_idea ON entry (json_extract(fields, '$.idea_id')) WHERE type = 'research';
-- Read marks for the content page. UI only: kept out of \`entry\` so the MCP tools never see them.
CREATE TABLE IF NOT EXISTS entry_read (
  entry_id INTEGER PRIMARY KEY,
  read_at TEXT NOT NULL
);
-- SQLite can reuse a deleted id, so a mark must not outlive its entry.
CREATE TRIGGER IF NOT EXISTS entry_read_cleanup AFTER DELETE ON entry
BEGIN
  DELETE FROM entry_read WHERE entry_id = OLD.id;
END;
`;

export const dbPath = () => process.env.DB_PATH || "/data/content-base/content.sqlite";
export const now = () => new Date().toISOString();

let conn: DatabaseSync | undefined;

/** The shared connection, created on first use (never at import time). A failure is not cached, so the next call retries. */
export function db(): DatabaseSync {
  if (conn) return conn;
  const path = dbPath();
  try {
    mkdirSync(dirname(path), { recursive: true });
    const d = new DatabaseSync(path);
    d.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    d.exec(SCHEMA);
    return (conn = d);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot open the database at ${path}: ${reason}. Set DB_PATH to a writable file path.`);
  }
}

export const all = <T>(sql: string, ...params: SQLInputValue[]) => db().prepare(sql).all(...params) as T[];
export const one = <T>(sql: string, ...params: SQLInputValue[]) => db().prepare(sql).get(...params) as T | undefined;
export const run = (sql: string, ...params: SQLInputValue[]) => db().prepare(sql).run(...params);

/** Run `fn` in a write transaction, so two callers can never interleave. */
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
