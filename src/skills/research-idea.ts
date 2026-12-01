import { defineSkill } from "@mcpexpress/core";

export const researchIdea = defineSkill({
  name: "research-idea",
  description:
    "Research the current content idea and hand it to the human for review. Use when asked to " +
    "do the research step or when a scheduled job starts the researcher.",
  instructions: `# Research a content idea

1. Call \`get_task\` with role \`researcher\`. If \`task\` is null, stop: there is nothing to do.
2. Read the idea's \`direction\`, its \`references\` and any \`documents\` already attached.
3. If \`open_feedback\` is not empty, the human sent the research back: address each comment.
4. Research the topic. For each useful source or note, call \`add_research_document\`.
5. Call \`resolve_feedback\` for each comment you addressed, with a short reply.
6. Call \`research_complete\` with:
   - \`summary\`: findings, key sources and gaps, in markdown;
   - \`angles\`: one to five possible angles, best first;
   - \`slug\`: lowercase words joined by hyphens, unique, e.g. \`cut-ci-build-times\`.
7. Stop. A human approves the angle and slug. Never write the article yourself.
`,
});
