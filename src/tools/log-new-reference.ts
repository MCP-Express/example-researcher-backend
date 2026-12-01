import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { tx } from "../db.js";
import { addReference } from "../references.js";

export const logNewReference = defineTool({
  name: "log_new_reference",
  title: "Log a new content reference",
  description:
    "Log content you found elsewhere (a competitor's blog post, an article) as a Content Reference " +
    "for the team to review. If the URL is already logged, nothing is added and the existing " +
    "reference is returned with created: false, so just move on to the next one.",
  input: z.object({
    title: z.string().min(1).max(300).describe("Title of the original content, e.g. 'How we cut our build times by 80%'"),
    url: z.string().url().describe("Where the content lives, e.g. 'https://example.com/blog/faster-builds'"),
    note: z.string().max(2000).optional().describe("Why it is interesting, in one or two sentences"),
    labels: z
      .array(z.string().min(1).max(40))
      .max(10)
      .default([])
      .describe("Short topic labels used to group references later, e.g. ['ci', 'performance']"),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  execute: ({ title, url, note, labels }) =>
    tx(() => {
      const ref = addReference({ title, url, note, labels }, "scout");
      return ref.created
        ? { created: true, id: ref.id, labels: ref.labels, message: `Logged reference #${ref.id}.` }
        : { created: false, id: ref.id, message: `We already have this post: "${ref.title}" (#${ref.id}).` };
    }),
});
