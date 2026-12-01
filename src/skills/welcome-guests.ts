import { defineSkill } from "@mcpexpress/core";

export const welcomeGuests = defineSkill({
  name: "welcome-guests",
  description:
    "Welcome a list of guests, one greeting each. Use when the user wants to greet or welcome " +
    "several people, e.g. 'say hi to Ada, Grace and Alan'.",
  instructions: `# Welcome guests

1. Collect the guests' names from the request. If there are none, ask for them.
2. Call the \`say_hello\` tool once per guest, with the guest's name as \`name\`.
3. Reply with one greeting per line, in the order the guests were given.
`,
});
