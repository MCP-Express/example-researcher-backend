import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, now, one, run, transition, tx } from "../db.js";
import { assertFeedbackResolved, currentIdea } from "../workflow.js";

export const researchComplete = defineTool({
  name: "research_complete",
  title: "Research complete",
  description:
    "Hand the research on the current idea to the human for review. Provide a summary, one to five " +
    "proposed angles for the article, and a slug for it. The human then approves an angle and the " +
    "slug, or sends it back. Fails if feedback comments are still unresolved or the slug is taken.",
  input: z.object({
    summary: z.string().min(1).max(100_000).describe("Markdown summary of the research: findings, key sources, gaps"),
    angles: z
      .array(z.string().min(1).max(500))
      .min(1)
      .max(5)
      .describe("Possible angles for the article, best first, e.g. ['A practical guide to cutting CI time']"),
    slug: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "lowercase letters, digits and single hyphens, e.g. 'cut-ci-build-times'")
      .max(100)
      .describe("URL slug for the article: lowercase words joined by hyphens, e.g. 'cut-ci-build-times'"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ summary, angles, slug }) =>
    tx(() => {
      const idea = currentIdea("researching");
      assertFeedbackResolved(idea.id, "research");
      const taken = one<{ id: number }>("SELECT id FROM idea WHERE slug = ? AND id != ?", slug, idea.id);
      if (taken) throw new Error(`The slug "${slug}" is already used by idea #${taken.id}. Choose a different slug.`);
      run("DELETE FROM document WHERE idea_id = ? AND kind = 'summary'", idea.id);
      run(
        `INSERT INTO document (idea_id, kind, title, content, created_by, created_at)
         VALUES (?, 'summary', 'Research summary', ?, 'researcher', ?)`,
        idea.id,
        summary,
        now(),
      );
      transition(idea.id, "research_review", "researcher", {
        proposed_angles: JSON.stringify(angles),
        slug,
        claimed_by: null,
        started_at: null,
        lease_expires_at: null,
      });
      logEvent("idea", idea.id, "idea.research_submitted", "researcher", { slug });
      return { idea_id: idea.id, status: "research_review", message: "Sent to the human for review." };
    }),
});
