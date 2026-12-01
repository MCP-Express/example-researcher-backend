import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { all, logEvent, run, tx } from "../db.js";
import { addReference } from "../references.js";
import { currentIdea, touch } from "../workflow.js";

export const linkReference = defineTool({
  name: "link_reference",
  title: "Link references to the current idea",
  description:
    "Link Content References to the idea you are researching (the one get_task returned). Pass " +
    "reference_ids for references that already exist (find them with search), and new_references " +
    "for sources you just found: they are logged as new references first, or matched to an existing " +
    "one if the URL is already known. New references start unreviewed, so the human can look at them " +
    "before the idea moves forward. Linking the same reference twice is harmless.",
  input: z
    .object({
      reference_ids: z.array(z.number().int()).max(50).default([]).describe("Ids of existing references, e.g. [3, 7]"),
      new_references: z
        .array(
          z.object({
            title: z.string().min(1).max(300).describe("Title of the content, e.g. 'Caching strategies for CI'"),
            url: z.string().url().describe("Where it lives, e.g. 'https://example.com/ci-caching'"),
            note: z.string().max(2000).optional().describe("Why it is relevant, in a sentence"),
            labels: z.array(z.string().min(1).max(40)).max(10).default([]).describe("Topic labels, e.g. ['ci']"),
          }),
        )
        .max(20)
        .default([])
        .describe("Newly found sources to log and link"),
    })
    .refine((v) => v.reference_ids.length + v.new_references.length > 0, {
      message: "Give at least one of reference_ids or new_references",
    }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  execute: ({ reference_ids, new_references }) =>
    tx(() => {
      const idea = currentIdea("researching");
      const ids = [...new Set(reference_ids)];
      const known = ids.length
        ? all<{ id: number }>(`SELECT id FROM reference WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)
        : [];
      const missing = ids.filter((id) => !known.some((k) => k.id === id));
      if (missing.length) throw new Error(`Unknown reference id(s): ${missing.join(", ")}.`);

      const created: number[] = [];
      for (const ref of new_references) {
        const added = addReference(ref, "researcher");
        if (added.created) created.push(added.id);
        ids.push(added.id);
      }

      const linked: number[] = [];
      for (const id of new Set(ids)) {
        const inserted = run("INSERT OR IGNORE INTO idea_reference (idea_id, reference_id) VALUES (?, ?)", idea.id, id);
        if (inserted.changes > 0) linked.push(id);
      }
      if (linked.length) logEvent("idea", idea.id, "idea.references_linked", "researcher", { linked, created });
      touch(idea.id);
      return { idea_id: idea.id, linked, newly_created: created, already_linked: [...new Set(ids)].filter((i) => !linked.includes(i)) };
    }),
});
