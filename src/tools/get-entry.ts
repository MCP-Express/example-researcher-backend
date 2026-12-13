import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { find, get, ideasUsing, present, researchFor, SIGNAL_TYPES } from "../entries.js";

export const getEntry = defineTool({
  name: "get_entry",
  title: "Read an entry",
  description:
    "Read one entry in full. An idea comes with its signals and research (with references), a signal with the " +
    "ideas that use it, and research with its idea.",
  input: z.strictObject({ id: z.number().int().describe("Entry id, e.g. 12") }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  execute: ({ id }) => {
    const entry = get(id);
    const result = present(entry);
    if (entry.type === "idea") {
      const research = researchFor(id);
      return {
        ...result,
        signals: (entry.fields.signal_ids as number[]).map((signalId) => present(get(signalId))),
        research: research ? present(research) : null,
      };
    }
    if (SIGNAL_TYPES.includes(entry.type)) return { ...result, used_by_ideas: ideasUsing(id) };
    return { ...result, idea: present(find(entry.fields.idea_id)!) };
  },
});
