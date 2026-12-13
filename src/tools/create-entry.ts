import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { tx } from "../db.js";
import { contentByUrl, FIELDS, find, insert, researchFor, setStatus, TYPES, validate } from "../entries.js";

export const createEntry = defineTool({
  name: "create_entry",
  title: "Create an entry",
  description:
    "Create a signal, post idea or research. Required fields by type (optional in brackets): " +
    "analytics: period_start, period_end, summary [key_numbers, source]. " +
    "content: url, content_type, summary [why_it_matters, published_date]. " +
    "trend: summary, period_start, period_end [source]. " +
    "note: note [period_start with period_end, source]. " +
    "idea: title, why [signal_ids]. " +
    "research: idea_id, summary [references]; the idea must be needs_research. " +
    "Every type also takes added_by. Never invent a value: ask for a missing one.",
  input: z
    .strictObject(FIELDS)
    .partial()
    .extend({
      type: z.enum(TYPES).describe("What to create"),
      added_by: z.string().trim().min(1).max(100).optional().describe("Who is adding it, only if known"),
    }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ type, added_by, ...input }) =>
    tx(() => {
      const fields = validate(type, input);
      if (type === "content") {
        const existing = contentByUrl(fields.url);
        if (existing) {
          return { created: false, id: existing.id, message: `That URL is already entry #${existing.id}. Nothing was added; use update_entry to change it.` };
        }
      }
      if (type === "research") {
        const idea = find(fields.idea_id);
        if (idea?.type !== "idea") throw new Error(`Entry ${fields.idea_id} is not an idea.`);
        const existing = researchFor(idea.id);
        if (existing) throw new Error(`Idea ${idea.id} already has research (#${existing.id}). Change it with update_entry.`);
        if (idea.status !== "needs_research") {
          throw new Error(`Idea ${idea.id} is ${idea.status}. A person has to mark it needs_research first.`);
        }
        setStatus(idea.id, "research_ready");
      }
      return { created: true, id: insert(type, fields, added_by) };
    }),
});
