// What each entry type holds, and the reading and writing shared by the tools.
import { z } from "zod";
import { all, now, one, run } from "./db.js";

export const TYPES = ["analytics", "content", "trend", "note", "idea", "research"] as const;
export const SIGNAL_TYPES: readonly string[] = ["analytics", "content", "trend", "note"];
export const STATUSES = ["open", "needs_research", "research_ready", "written", "rejected"] as const;
export type Type = (typeof TYPES)[number];
export type Status = (typeof STATUSES)[number];
export type Fields = Record<string, any>;

const text = (max = 5000) => z.string().trim().min(1).max(max);
const date = z.iso.date();
const link = z.url({ protocol: /^https?$/ });
const reference = z.strictObject({ link, title: text(300), what_we_used: text(500).optional() });

/** Every field a tool accepts. The per-type schemas below say which belong to which type. */
export const FIELDS = {
  title: text(300).describe("idea: working title. e.g. 'How to set up an MCP server'"),
  why: text().describe("idea: what makes it worth writing"),
  signal_ids: z.array(z.number().int()).max(100).describe("idea: ids of the signals behind it, e.g. [3, 7]"),
  idea_id: z.number().int().describe("research: id of the idea it belongs to"),
  summary: text(100_000).describe(
    "analytics: what happened and why it matters. content: what the piece says. trend: what is gaining attention. " +
      "research: the full research, in markdown",
  ),
  references: z
    .array(reference)
    .max(100)
    .describe("research: what was used, e.g. [{link:'https://example.com/post', title:'Pricing post', what_we_used:'pricing figures'}]"),
  note: text(20_000).describe("note: free text"),
  key_numbers: text(2000).describe("analytics: e.g. '1,200 visits, up from 400 in October'"),
  url: link.describe("content: where the piece is, e.g. 'https://example.com/post'"),
  content_type: z.enum(["competitor", "industry"]).describe("content: who published it"),
  why_it_matters: text().describe("content: what it suggests for our own posts"),
  published_date: date.describe("content: when the piece came out, e.g. '2026-11-20'"),
  period_start: date.describe("analytics, trend, note: first day covered, e.g. '2026-11-01'"),
  period_end: date.describe("analytics, trend, note: last day covered, e.g. '2026-11-30'"),
  source: link.describe("analytics, trend, note: link to the report or page it came from"),
};

const F = FIELDS;
const SCHEMAS = {
  analytics: z.strictObject({
    period_start: F.period_start,
    period_end: F.period_end,
    summary: F.summary,
    key_numbers: F.key_numbers.optional(),
    source: F.source.optional(),
  }),
  content: z.strictObject({
    url: F.url,
    content_type: F.content_type,
    summary: F.summary,
    why_it_matters: F.why_it_matters.optional(),
    published_date: F.published_date.optional(),
  }),
  trend: z.strictObject({ summary: F.summary, period_start: F.period_start, period_end: F.period_end, source: F.source.optional() }),
  note: z.strictObject({
    note: F.note,
    period_start: F.period_start.optional(),
    period_end: F.period_end.optional(),
    source: F.source.optional(),
  }),
  idea: z.strictObject({ title: F.title, why: F.why, signal_ids: F.signal_ids.default([]) }),
  // revision_note is written by a person, so it is not in FIELDS and no tool accepts it.
  research: z.strictObject({ idea_id: F.idea_id, summary: F.summary, references: F.references.default([]), revision_note: text().optional() }),
} satisfies Record<Type, z.ZodType>;

/** Same page, one spelling: lowercase host, no #fragment, no tracking params, no trailing slash. */
function normalizeUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (key.startsWith("utm_")) url.searchParams.delete(key);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

/** Check the fields of one entry. Throws a message that says what to fix. */
export function validate(type: Type, input: Fields): Fields {
  const parsed = SCHEMAS[type].safeParse(input);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => {
      if (issue.code === "unrecognized_keys") return `\`${type}\` has no field ${issue.keys.join(", ")}`;
      const name = issue.path.join(".");
      return issue.path.length === 1 && input[name] === undefined ? `\`${type}\` needs ${name}` : `${name}: ${issue.message}`;
    });
    throw new Error(`${problems.join("; ")}.`);
  }
  const fields: Fields = parsed.data;
  if (Boolean(fields.period_start) !== Boolean(fields.period_end)) throw new Error("Give period_start and period_end together.");
  if (fields.period_start > fields.period_end) throw new Error("period_end is before period_start.");
  if (type === "content") fields.url = normalizeUrl(fields.url);
  if (type === "idea") {
    fields.signal_ids = [...new Set<number>(fields.signal_ids)];
    const bad = (fields.signal_ids as number[]).filter((id) => !SIGNAL_TYPES.includes(find(id)?.type ?? ""));
    if (bad.length) throw new Error(`Not a signal: ${bad.join(", ")}. signal_ids takes analytics, content, trend or note entries.`);
  }
  return fields;
}

export type Entry = {
  id: number;
  type: Type;
  fields: Fields;
  status: Status | null;
  added_by: string | null;
  added_at: string;
  updated_at: string;
};

const fromRow = (row: any): Entry => ({ ...row, fields: JSON.parse(row.fields) });

export const find = (id: number) => {
  const row = one("SELECT * FROM entry WHERE id = ?", id);
  return row ? fromRow(row) : undefined;
};

export function get(id: number): Entry {
  const entry = find(id);
  if (!entry) throw new Error(`Entry ${id} does not exist.`);
  return entry;
}

export const contentByUrl = (url: string) => {
  const row = one("SELECT * FROM entry WHERE type = 'content' AND json_extract(fields, '$.url') = ?", url);
  return row ? fromRow(row) : undefined;
};

export const researchFor = (ideaId: number) => {
  const row = one("SELECT * FROM entry WHERE type = 'research' AND json_extract(fields, '$.idea_id') = ?", ideaId);
  return row ? fromRow(row) : undefined;
};

export const ideasUsing = (signalId: number) =>
  all<{ id: number; title: string; status: Status }>(
    `SELECT id, json_extract(fields, '$.title') AS title, status FROM entry
     WHERE type = 'idea' AND EXISTS (SELECT 1 FROM json_each(entry.fields, '$.signal_ids') WHERE value = ?) ORDER BY id`,
    signalId,
  );

export function insert(type: Type, fields: Fields, addedBy?: string): number {
  const time = now();
  return Number(
    run(
      "INSERT INTO entry (type, fields, status, added_by, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      type,
      JSON.stringify(fields),
      type === "idea" ? "open" : null,
      addedBy ?? null,
      time,
      time,
    ).lastInsertRowid,
  );
}

export const save = (id: number, fields: Fields, addedBy: string | null) =>
  run("UPDATE entry SET fields = ?, added_by = ?, updated_at = ? WHERE id = ?", JSON.stringify(fields), addedBy, now(), id);

export const setStatus = (id: number, status: Status) =>
  run("UPDATE entry SET status = ?, updated_at = ? WHERE id = ? AND type = 'idea'", status, now(), id);

/** The flat shape tools return. */
export const present = ({ fields, status, added_by, ...entry }: Entry) => ({
  ...entry,
  ...(status && { status }),
  ...fields,
  ...(added_by && { added_by }),
});
