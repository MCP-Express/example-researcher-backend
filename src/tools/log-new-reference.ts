import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, run, tx } from "../db.js";
import { addReference } from "../references.js";
import { activeIdea, touch } from "../workflow.js";

export const logNewReference = defineTool({
  name: "log_new_reference",
  title: "Log a new content reference",
  description:
    "Log content you found elsewhere (a competitor's blog post, an article) as a Content Reference " +
    "for the team to review. If the URL is already logged, nothing is added and the existing " +
    "reference is returned with created: false, so just move on to the next one. By default the " +
    "reference stands on its own. While you work on a task (after get_task), set to_current_task to " +
    "true to also link it to that task; this works for references that already exist too.",
  input: z.object({
    title: z.string().min(1).max(300).describe("Title of the original content, e.g. 'How we cut our build times by 80%'"),
    url: z.string().url().describe("Where the content lives, e.g. 'https://example.com/blog/faster-builds'"),
    note: z.string().max(2000).optional().describe("Why it is interesting, in one or two sentences"),
    labels: z
      .array(z.string().min(1).max(40))
      .max(10)
      .default([])
      .describe("Short topic labels used to group references later, e.g. ['ci', 'performance']"),
    to_current_task: z
      .boolean()
      .default(false)
      .describe("true = also link this reference to the task you are working on (default false: independent)"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  execute: ({ title, url, note, labels, to_current_task }) =>
    tx(() => {
      const idea = to_current_task ? activeIdea() : undefined;
      const actor = idea ? (idea.status === "researching" ? "researcher" : "writer") : "scout";
      const ref = addReference({ title, url, note, labels }, actor);
      let linked = false;
      if (idea) {
        linked = run("INSERT OR IGNORE INTO idea_reference (idea_id, reference_id) VALUES (?, ?)", idea.id, ref.id).changes > 0;
        if (linked) logEvent("idea", idea.id, "idea.references_linked", actor, { linked: [ref.id], created: ref.created ? [ref.id] : [] });
        touch(idea.id);
      }
      const where = idea ? ` ${linked ? "Linked to" : "Already linked to"} idea #${idea.id}.` : "";
      return ref.created
        ? { created: true, id: ref.id, labels: ref.labels, linked_to_idea: idea?.id ?? null, message: `Logged reference #${ref.id}.${where}` }
        : { created: false, id: ref.id, linked_to_idea: idea?.id ?? null, message: `We already have this post: "${ref.title}" (#${ref.id}).${where}` };
    }),
});
