import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { all } from "../db.js";
import { type Entry, present, STATUSES, TYPES } from "../entries.js";

const PREVIEW = 500;

/** LIKE pattern for a literal term (escapes % _ and the escape character itself). */
const like = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

// The days an entry is about: its period, else its publication date, else the day it was added.
const START = "coalesce(json_extract(fields, '$.period_start'), json_extract(fields, '$.published_date'), substr(added_at, 1, 10))";
const END = "coalesce(json_extract(fields, '$.period_end'), json_extract(fields, '$.published_date'), substr(added_at, 1, 10))";

export const searchEntries = defineTool({
  name: "search_entries",
  title: "Search entries",
  description:
    "Find signals, ideas and research, newest first. All filters are optional; with none, lists the latest entries. " +
    "Long texts are cut short and reference lists left out: read one in full with get_entry.",
  input: z.strictObject({
    types: z.array(z.enum(TYPES)).min(1).optional().describe("e.g. ['trend', 'analytics']"),
    status: z.enum(STATUSES).optional().describe("Only ideas with this status"),
    query: z.string().max(200).optional().describe("Words that must all appear, e.g. 'mcp setup'"),
    from: z.iso.date().optional().describe("Only entries about this day or later, e.g. '2026-11-01'"),
    to: z.iso.date().optional().describe("Only entries about this day or earlier, e.g. '2026-11-30'"),
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0).describe("Results to skip, for the next page"),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  execute: ({ types, status, query, from, to, limit, offset }) => {
    const where: string[] = [];
    const params: string[] = [];
    if (types) {
      where.push(`type IN (${types.map(() => "?").join(",")})`);
      params.push(...types);
    }
    if (status) {
      where.push("status = ?");
      params.push(status);
    }
    for (const term of query?.split(/\s+/).filter(Boolean) ?? []) {
      // json_tree looks at values only, so field names never match.
      where.push("EXISTS (SELECT 1 FROM json_tree(entry.fields) WHERE type = 'text' AND value LIKE ? ESCAPE '\\')");
      params.push(like(term));
    }
    if (from) {
      where.push(`${END} >= ?`);
      params.push(from);
    }
    if (to) {
      where.push(`${START} <= ?`);
      params.push(to);
    }
    const filter = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = all<{ n: number }>(`SELECT count(*) AS n FROM entry ${filter}`, ...params)[0]!.n;
    const rows = all<any>(`SELECT * FROM entry ${filter} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, limit, offset);
    const results = rows.map((row) => {
      const { references: _, ...fields } = JSON.parse(row.fields);
      for (const [name, value] of Object.entries(fields)) {
        if (typeof value === "string" && value.length > PREVIEW) fields[name] = `${value.slice(0, PREVIEW)}…`;
      }
      return present({ ...row, fields } as Entry);
    });
    return { total, results };
  },
});
