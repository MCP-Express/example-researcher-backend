import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, now, one, run, tx } from "../db.js";
import { touch } from "../workflow.js";

export const resolveFeedback = defineTool({
  name: "resolve_feedback",
  title: "Resolve feedback",
  description:
    "Mark feedback comments on the current task as addressed, with an optional short reply for the " +
    "human. Use it after you changed the work for each comment (ids come from get_task's " +
    "open_feedback). research_complete and writing_complete fail while comments are open.",
  input: z.object({
    items: z
      .array(
        z.object({
          id: z.number().int().describe("Feedback id from open_feedback, e.g. 12"),
          reply: z.string().max(2000).optional().describe("What you did about it, e.g. 'Added a section on pricing'"),
        }),
      )
      .min(1)
      .describe("The comments you addressed"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  execute: ({ items }) =>
    tx(() => {
      const resolved: number[] = [];
      for (const { id, reply } of items) {
        const fb = one<{ idea_id: number; resolved_at: string | null; status: string }>(
          "SELECT f.idea_id, f.resolved_at, i.status FROM feedback f JOIN idea i ON i.id = f.idea_id WHERE f.id = ?",
          id,
        );
        if (!fb) throw new Error(`Feedback ${id} does not exist.`);
        if (fb.status !== "researching" && fb.status !== "writing") {
          throw new Error(`Feedback ${id} belongs to idea #${fb.idea_id}, which is ${fb.status}, not in progress.`);
        }
        if (fb.resolved_at) continue;
        run("UPDATE feedback SET resolved_at = ?, reply = ? WHERE id = ?", now(), reply ?? null, id);
        logEvent("feedback", id, "feedback.resolved", fb.status === "researching" ? "researcher" : "writer");
        touch(fb.idea_id);
        resolved.push(id);
      }
      return { resolved };
    }),
});
