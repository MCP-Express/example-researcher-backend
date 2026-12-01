import { defineSkill } from "@mcpexpress/core";

export const scoutReferences = defineSkill({
  name: "scout-references",
  description:
    "Find interesting content elsewhere (competitor blog posts, articles) and log it for the team " +
    "to review. Use when asked to scout, find or collect content references.",
  instructions: `# Scout content references

1. Find recent content that fits the brief you were given (competitor posts, notable articles).
2. For each one, call \`log_new_reference\` with its title, URL, a one-line note on why it is
   interesting, and a few short topic labels (e.g. \`ci\`, \`performance\`).
3. If the result says \`created: false\`, we already have it: move on, don't retry.
4. Stop after logging. A human decides what becomes a content idea.

Use the same label spelling as before so references group together. Never invent URLs.
`,
});
