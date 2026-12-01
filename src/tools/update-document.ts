import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { logEvent, now, one, run, tx } from "../db.js";
import { currentIdea, touch } from "../workflow.js";

export const updateDocument = defineTool({
  name: "update_document",
  title: "Update a research document",
  description:
    "Replace the text and/or title of a document on the idea you are researching, for example to " +
    "extend your notes after feedback. Read it first with get_document, since content replaces the " +
    "whole text. The research summary cannot be changed here: pass the new one to research_complete.",
  input: z
    .object({
      id: z.number().int().describe("Document id from get_task, e.g. 4"),
      content: z.string().min(1).max(200_000).optional().describe("The new full text, in markdown"),
      title: z.string().min(1).max(300).optional().describe("The new title, e.g. 'Stripe: scaling notes'"),
    })
    .refine((v) => v.content !== undefined || v.title !== undefined, { message: "Give content, title or both" }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  execute: ({ id, content, title }) =>
    tx(() => {
      const idea = currentIdea("researching");
      const doc = one<{ idea_id: number; kind: string; content: string | null }>(
        "SELECT idea_id, kind, content FROM document WHERE id = ?",
        id,
      );
      if (!doc) throw new Error(`Document ${id} does not exist.`);
      if (doc.idea_id !== idea.id) throw new Error(`Document ${id} belongs to idea #${doc.idea_id}, not the idea you are researching (#${idea.id}).`);
      if (doc.kind === "summary") throw new Error("The research summary cannot be edited here. Pass the new summary to research_complete.");
      if (content !== undefined && doc.content === null) throw new Error(`Document ${id} is binary; its content cannot be replaced.`);
      run(
        "UPDATE document SET content = COALESCE(?, content), title = COALESCE(?, title), updated_at = ? WHERE id = ?",
        content ?? null,
        title ?? null,
        now(),
        id,
      );
      logEvent("document", id, "document.updated", "researcher", { idea_id: idea.id });
      touch(idea.id);
      return { id, idea_id: idea.id, updated: [content !== undefined && "content", title !== undefined && "title"].filter(Boolean) };
    }),
});
