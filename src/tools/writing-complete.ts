import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, transition, tx } from "../db.js";
import { assertFeedbackResolved, currentIdea } from "../workflow.js";

export const writingComplete = defineTool({
  name: "writing_complete",
  title: "Writing complete",
  description:
    "Hand the written article on the current idea to the human for review. Provide the pull request " +
    "link. Use it again after reworking feedback (with the same or a new link). Fails if feedback " +
    "comments are still unresolved.",
  input: z.object({
    pr_url: z.string().url().describe("Link to the pull request, e.g. 'https://github.com/acme/blog/pull/42'"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ pr_url }) =>
    tx(() => {
      const idea = currentIdea("writing");
      assertFeedbackResolved(idea.id, "pr");
      transition(idea.id, "pr_review", "writer", { pr_url, claimed_by: null, started_at: null, lease_expires_at: null });
      logEvent("idea", idea.id, "idea.draft_submitted", "writer", { pr_url });
      return { idea_id: idea.id, status: "pr_review", message: "Sent to the human for review." };
    }),
});
