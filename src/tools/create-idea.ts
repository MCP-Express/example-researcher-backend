import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { all, logEvent, now, run, tx } from "../db.js";

export const createIdea = defineTool({
  name: "create_idea",
  title: "Create a content idea",
  description:
    "Create a Content Idea (a task) that starts in the research queue. Use it when the user asks you " +
    "to add one, or when you see content worth writing about. Give a clear research direction, and " +
    "link the Content References it is based on if there are any. It is recorded as created by an " +
    "agent. Check the references first so you do not create the same idea twice.",
  input: z.object({
    title: z.string().min(1).max(300).describe("Working title of the content, e.g. 'How to cut CI build times'"),
    direction: z
      .string()
      .min(1)
      .max(5000)
      .describe("What the researcher should look into, e.g. 'Compare caching strategies and show typical savings'"),
    reference_ids: z
      .array(z.number().int())
      .max(50)
      .default([])
      .describe("Ids of the Content References this idea is based on, e.g. [3, 7]"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ title, direction, reference_ids }) =>
    tx(() => {
      const ids = [...new Set(reference_ids)];
      const found = ids.length
        ? all<{ id: number }>(`SELECT id FROM reference WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)
        : [];
      const missing = ids.filter((id) => !found.some((f) => f.id === id));
      if (missing.length) throw new Error(`Unknown reference id(s): ${missing.join(", ")}.`);
      const id = Number(
        run(
          "INSERT INTO idea (title, direction, created_by, created_at, updated_at) VALUES (?, ?, 'agent', ?, ?)",
          title,
          direction,
          now(),
          now(),
        ).lastInsertRowid,
      );
      for (const ref of ids) run("INSERT INTO idea_reference (idea_id, reference_id) VALUES (?, ?)", id, ref);
      logEvent("idea", id, "idea.created", "agent", { reference_ids: ids });
      return { id, status: "research_todo", message: `Created idea #${id}; it is waiting for research.` };
    }),
});
