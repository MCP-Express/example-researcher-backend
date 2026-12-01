import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, now, run, tx } from "../db.js";
import { currentIdea, touch } from "../workflow.js";

export const addResearchDocument = defineTool({
  name: "add_research_document",
  title: "Add a research document",
  description:
    "Attach a document you found or wrote to the idea you are researching (the one get_task returned). " +
    "Use it for source articles, notes and data, as text or markdown. Do not use it for the final " +
    "summary: that goes into research_complete. Returns the document id.",
  input: z.object({
    title: z.string().min(1).max(300).describe("Document title, e.g. 'Stripe: how we scaled to 1B requests'"),
    kind: z.enum(["source", "note", "data"]).describe("'source' = a page or article found, 'note' = your own notes, 'data' = numbers or tables"),
    content: z.string().min(1).max(200_000).describe("The text of the document, in markdown"),
    url: z.string().url().optional().describe("Where it was found, e.g. 'https://example.com/post'"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ title, kind, content, url }) =>
    tx(() => {
      const idea = currentIdea("researching");
      const id = Number(
        run(
          `INSERT INTO document (idea_id, kind, title, url, content, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, 'researcher', ?)`,
          idea.id,
          kind,
          title,
          url ?? null,
          content,
          now(),
        ).lastInsertRowid,
      );
      logEvent("document", id, "document.added", "researcher", { idea_id: idea.id, kind });
      touch(idea.id);
      return { id, idea_id: idea.id };
    }),
});
