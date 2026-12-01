import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { all, logEvent, now, run, tx } from "../db.js";

export const createIdea = defineTool({
  name: "create_idea",
  title: "Create a content idea",
  description:
    "Create a Content Idea (a task). By default it starts in the research queue (research_todo). Use it when " +
    "the user asks you to add one, or when you see content worth writing about. Give a clear research " +
    "direction, and link the Content References it is based on if there are any. It is recorded as created " +
    "by an agent. Check the references first so you do not create the same idea twice. " +
    "When you split a big idea into smaller ones and the research is already done, set initial_status to " +
    "'research_review' and pass the research_summary: the idea then skips the research queue and waits for " +
    "the human to approve an angle and slug. Pass document_ids to give the new idea copies of existing " +
    "documents (sources, notes, data) from the research.",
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
    initial_status: z
      .enum(["research_todo", "research_review"])
      .default("research_todo")
      .describe(
        "Where the idea starts. 'research_todo' (default): research still has to be done. " +
          "'research_review': the research already exists, so it goes straight to the human for review. " +
          "Requires research_summary.",
      ),
    research_summary: z
      .string()
      .min(1)
      .max(100_000)
      .optional()
      .describe(
        "Markdown summary of the research that already exists: findings, key sources, gaps. " +
          "Required with initial_status 'research_review', not allowed with 'research_todo'.",
      ),
    document_ids: z
      .array(z.number().int())
      .max(50)
      .default([])
      .describe(
        "Ids of existing documents to copy onto the new idea, e.g. the sources and notes of the big idea " +
          "this one was split from. The originals stay where they are. A copied 'summary' document becomes a 'note', " +
          "so the new idea has only one summary (research_summary).",
      ),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ title, direction, reference_ids, initial_status, research_summary, document_ids }) =>
    tx(() => {
      if (initial_status === "research_review" && !research_summary) {
        throw new Error("initial_status 'research_review' needs a research_summary: there is nothing for the human to review without it.");
      }
      if (initial_status === "research_todo" && research_summary) {
        throw new Error(
          "research_summary is only used with initial_status 'research_review'. " +
            "Either set initial_status to 'research_review', or add it as a document with document_ids.",
        );
      }

      const ids = [...new Set(reference_ids)];
      const found = ids.length
        ? all<{ id: number }>(`SELECT id FROM reference WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)
        : [];
      const missing = ids.filter((id) => !found.some((f) => f.id === id));
      if (missing.length) throw new Error(`Unknown reference id(s): ${missing.join(", ")}.`);

      const docIds = [...new Set(document_ids)];
      const foundDocs = docIds.length
        ? all<{ id: number }>(`SELECT id FROM document WHERE id IN (${docIds.map(() => "?").join(",")})`, ...docIds)
        : [];
      const missingDocs = docIds.filter((id) => !foundDocs.some((f) => f.id === id));
      if (missingDocs.length) throw new Error(`Unknown document id(s): ${missingDocs.join(", ")}.`);

      const id = Number(
        run(
          "INSERT INTO idea (title, direction, status, created_by, created_at, updated_at) VALUES (?, ?, ?, 'agent', ?, ?)",
          title,
          direction,
          initial_status,
          now(),
          now(),
        ).lastInsertRowid,
      );
      for (const ref of ids) run("INSERT INTO idea_reference (idea_id, reference_id) VALUES (?, ?)", id, ref);

      if (research_summary) {
        run(
          `INSERT INTO document (idea_id, kind, title, content, created_by, created_at)
           VALUES (?, 'summary', 'Research summary', ?, 'agent', ?)`,
          id,
          research_summary,
          now(),
        );
      }
      for (const docId of docIds) {
        run(
          `INSERT INTO document (idea_id, kind, title, url, mime_type, content, blob, created_by, created_at, updated_at)
           SELECT ?, CASE kind WHEN 'summary' THEN 'note' ELSE kind END, title, url, mime_type, content, blob,
                  created_by, created_at, updated_at
             FROM document WHERE id = ?`,
          id,
          docId,
        );
      }

      logEvent("idea", id, "idea.created", "agent", { reference_ids: ids, initial_status, document_ids: docIds });
      return {
        id,
        status: initial_status,
        documents_copied: docIds.length,
        message:
          initial_status === "research_review"
            ? `Created idea #${id}; the research is attached and it is waiting for the human's review.`
            : `Created idea #${id}; it is waiting for research.`,
      };
    }),
});
