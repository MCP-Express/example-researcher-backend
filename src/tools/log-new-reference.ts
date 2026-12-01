import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, now, one, run, tx } from "../db.js";

/** Same page, one spelling: lowercase host, no #fragment, no tracking params, no trailing slash. */
function normalizeUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (key.startsWith("utm_")) url.searchParams.delete(key);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

export const logNewReference = defineTool({
  name: "log_new_reference",
  title: "Log a new content reference",
  description:
    "Log content you found elsewhere (a competitor's blog post, an article) as a Content Reference " +
    "for the team to review. If the URL is already logged, nothing is added and the existing " +
    "reference is returned with created: false, so just move on to the next one.",
  input: z.object({
    title: z.string().min(1).max(300).describe("Title of the original content, e.g. 'How we cut our build times by 80%'"),
    url: z.string().url().describe("Where the content lives, e.g. 'https://example.com/blog/faster-builds'"),
    note: z.string().max(2000).optional().describe("Why it is interesting, in one or two sentences"),
    labels: z
      .array(z.string().min(1).max(40))
      .max(10)
      .default([])
      .describe("Short topic labels used to group references later, e.g. ['ci', 'performance']"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  execute: ({ title, url, note, labels }) =>
    tx(() => {
      const normalized = normalizeUrl(url);
      const existing = one<{ id: number; title: string }>("SELECT id, title FROM reference WHERE url = ?", normalized);
      if (existing) {
        return { created: false, id: existing.id, message: `We already have this post: "${existing.title}" (#${existing.id}).` };
      }
      const id = Number(
        run(
          "INSERT INTO reference (title, url, note, created_by, created_at) VALUES (?, ?, ?, 'scout', ?)",
          title,
          normalized,
          note ?? null,
          now(),
        ).lastInsertRowid,
      );
      const clean = [...new Set(labels.map((l) => l.trim().toLowerCase()).filter(Boolean))];
      for (const label of clean) run("INSERT INTO reference_label (reference_id, label) VALUES (?, ?)", id, label);
      logEvent("reference", id, "reference.created", "scout", { url: normalized, labels: clean });
      return { created: true, id, labels: clean, message: `Logged reference #${id}.` };
    }),
});
