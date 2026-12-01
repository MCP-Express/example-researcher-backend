import { defineSkill } from "@mcpexpress/core";

export const writeArticle = defineSkill({
  name: "write-article",
  description:
    "Write the approved content idea in the content repo and open a pull request, or rework it on " +
    "feedback. Use when asked to do the writing step or when a scheduled job starts the writer.",
  instructions: `# Write an article

1. Call \`get_task\` with role \`writer\`. If \`task\` is null, stop: there is nothing to do.
2. Read the approved \`angle\` and \`slug\`, the research \`documents\` (the summary first) and \`references\`.
3. Write the article in the content repo, using the slug, following that repo's conventions.
   If \`pr_url\` is set this is a rework: update the existing branch and pull request.
4. Address every comment in \`open_feedback\`, then call \`resolve_feedback\` for each with a short reply.
5. Push the changes and make sure the pull request exists.
6. Call \`writing_complete\` with the pull request link.
7. Stop. A human reviews the pull request. Never merge it yourself.
`,
});
