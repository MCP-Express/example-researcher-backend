import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { all } from "../db.js";

/** LIKE pattern for a literal term (escapes % _ and the escape character itself). */
const like = (term: string) => `%${term.replace(/[\\%_]/g, "\\$&")}%`;

export const search = defineTool({
  name: "search",
  title: "Search ideas or references",
  description:
    "Search Content Ideas or Content References by words. Use it before logging a reference or creating " +
    "an idea, to see if something similar already exists. Every word must match somewhere: in the " +
    "title, note or direction, URL, slug or a label. Returns the newest matches first.",
  input: z.object({
    type: z.enum(["idea", "reference"]).describe("What to search: 'idea' for Content Ideas, 'reference' for Content References"),
    query: z.string().min(1).max(200).describe("Words to look for, e.g. 'ci caching'"),
    limit: z.number().int().min(1).max(50).default(10).describe("Maximum results, e.g. 10"),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  execute: ({ type, query, limit }) => {
    const terms = query.split(/\s+/).filter(Boolean).map(like);
    if (type === "idea") {
      const where = terms
        .map(() => "(title LIKE ? ESCAPE '\\' OR direction LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\' OR angle LIKE ? ESCAPE '\\')")
        .join(" AND ");
      const results = all(
        `SELECT id, title, status, slug, angle, direction, pr_url, created_by FROM idea
         WHERE ${where} ORDER BY id DESC LIMIT ?`,
        ...terms.flatMap((t) => [t, t, t, t]),
        limit,
      );
      return { type, count: results.length, results };
    }
    const where = terms
      .map(
        () =>
          `(r.title LIKE ? ESCAPE '\\' OR r.note LIKE ? ESCAPE '\\' OR r.url LIKE ? ESCAPE '\\'
            OR EXISTS (SELECT 1 FROM reference_label l WHERE l.reference_id = r.id AND l.label LIKE ? ESCAPE '\\'))`,
      )
      .join(" AND ");
    const rows = all(
      `SELECT r.id, r.title, r.url, r.note, r.status, r.reviewed_at, r.created_by FROM reference r
       WHERE ${where} ORDER BY r.id DESC LIMIT ?`,
      ...terms.flatMap((t) => [t, t, t, t]),
      limit,
    );
    const results = rows.map(({ reviewed_at, ...r }) => ({
      ...r,
      reviewed: Boolean(reviewed_at),
      labels: all<{ label: string }>("SELECT label FROM reference_label WHERE reference_id = ? ORDER BY label", r.id).map(
        (l) => l.label,
      ),
    }));
    return { type, count: results.length, results };
  },
});
