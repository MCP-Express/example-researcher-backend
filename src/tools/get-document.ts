import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { one } from "../db.js";

export const getDocument = defineTool({
  name: "get_document",
  title: "Read a document",
  description:
    "Read the full text of a research document by id. get_task lists the idea's documents but cuts " +
    "long ones at 20,000 characters (truncated: true); use this to read the whole thing, for example " +
    "your earlier research when an idea was sent back to you.",
  input: z.object({
    id: z.number().int().describe("Document id from get_task, e.g. 4"),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  execute: ({ id }) => {
    const doc = one<{
      id: number;
      idea_id: number;
      kind: string;
      title: string;
      url: string | null;
      mime_type: string;
      content: string | null;
    }>("SELECT id, idea_id, kind, title, url, mime_type, content FROM document WHERE id = ?", id);
    if (!doc) throw new Error(`Document ${id} does not exist.`);
    if (doc.content === null) throw new Error(`Document ${id} has no text content (it is binary).`);
    return { ...doc, chars: doc.content.length };
  },
});
