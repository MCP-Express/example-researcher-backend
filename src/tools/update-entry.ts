import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { tx } from "../db.js";
import { contentByUrl, FIELDS, find, get, save, setStatus, validate } from "../entries.js";

// Every field may also be null, which removes it (only allowed for optional fields).
const changes = Object.fromEntries(
  Object.entries(FIELDS).map(([name, schema]) => [name, schema.nullable().optional().describe(schema.description ?? name)]),
) as unknown as { [K in keyof typeof FIELDS]: z.ZodOptional<z.ZodNullable<(typeof FIELDS)[K]>> };

export const updateEntry = defineTool({
  name: "update_entry",
  title: "Update an entry",
  description:
    "Change some fields of an entry; fields you leave out keep their value. Send null to remove an optional field. " +
    "A list (references, signal_ids) is replaced as a whole, so read the entry with get_entry first and send the " +
    "existing items too. The type and an idea's status cannot be changed, and research stays with its idea. " +
    "Updating the research of a needs_research idea marks it research_ready and clears its revision_note.",
  input: z
    .strictObject(changes)
    .extend({
      id: z.number().int().describe("Entry id, e.g. 12"),
      added_by: z.string().trim().min(1).max(100).nullable().optional().describe("Who added it, if known"),
    }),
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  execute: ({ id, added_by, ...input }) =>
    tx(() => {
      const entry = get(id);
      const sent = Object.entries(input).filter(([, value]) => value !== undefined);
      if (!sent.length && added_by === undefined) throw new Error("Send at least one field to change.");
      const merged = Object.fromEntries(Object.entries({ ...entry.fields, ...Object.fromEntries(sent) }).filter(([, v]) => v !== null));
      const fields = validate(entry.type, merged);
      if (entry.type === "content") {
        const other = contentByUrl(fields.url);
        if (other && other.id !== id) throw new Error(`That URL is already entry #${other.id}.`);
      }
      if (entry.type === "research") {
        if (fields.idea_id !== entry.fields.idea_id) throw new Error("Research cannot be moved to another idea.");
        // Reworked research: the idea was marked needs_research again and is now done.
        if (find(fields.idea_id)?.status === "needs_research") {
          setStatus(fields.idea_id, "research_ready");
          delete fields.revision_note; // handled, so it is not applied twice
        }
      }
      save(id, fields, added_by === undefined ? entry.added_by : added_by);
      return { id, updated: [...sent.map(([name]) => name), ...(added_by === undefined ? [] : ["added_by"])] };
    }),
});
