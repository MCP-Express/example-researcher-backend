# Skills

A skill teaches the agent a **workflow**: step-by-step markdown instructions, plus optional
supporting files such as reference docs and templates. The agent sees only the `description`
until it decides the skill applies, then reads `SKILL.md`, and reads supporting files only when
the instructions point to them. Use a skill when doing a task well takes several steps or
several tools, e.g. "convert currency with get_exchange_rates and round correctly" or "build an
expense report from these tools and this policy".

Skills are served as resources: `skill://<path>/<name>/SKILL.md` (no `path`:
`skill://<name>/SKILL.md`), plus one URI per supporting file. The SKILL.md frontmatter is
generated from the `defineSkill` fields; write only the body.

## Adding a skill

1. Create `src/skills/<name>.ts` exporting a camelCase const from `defineSkill`.
2. Add `export { mySkill } from "./skills/<name>.js";` to `src/mcp.ts`.
3. Check it: `npm run typecheck`, then `npm run call` with no arguments to make sure
   `src/mcp.ts` still loads (`defineSkill` validates the name, description and files when
   imported, and throws a `TypeError` naming the bad field).
4. Make sure every tool the instructions mention exists in this project, with the exact name.

## Template

```ts
import { defineSkill } from "@mcpexpress/core";

// 1. Instructions: the markdown body of SKILL.md. Escape backticks inside the template literal.
const instructions = `# Plan a trip

Use this workflow when the user is planning a trip and wants to know what to pack.

## Steps

1. Work out the destination and the dates. Ask if either is missing.
2. Call the \`get_weather\` tool with the destination as \`city\`.
3. Check the forecast against \`references/packing-list.md\` and pick the items that apply.
4. Fill in \`templates/plan.md\` and return it to the user.

## Notes

- Never guess the weather. If the tool fails, tell the user and stop.
`;

// 2. Supporting files (optional), keyed by path relative to the skill root.
const files = {
  "references/packing-list.md": `# Packing list\n\n- Rain: umbrella, waterproof jacket\n- Below 5 °C: coat, gloves\n`,
  "templates/plan.md": `# Trip to {{destination}}\n\nWeather: {{summary}}\n\nPack: {{items}}\n`,
};

// 3. Define the skill.
// Served at skill://travel/plan-trip/SKILL.md, plus
//   skill://travel/plan-trip/references/packing-list.md
//   skill://travel/plan-trip/templates/plan.md
export const planTrip = defineSkill({
  name: "plan-trip",
  path: "travel",
  description:
    "Plan what to pack for a trip from the weather at the destination. Use when the user " +
    "asks what to pack, what to wear or how to prepare for a trip, e.g. 'going to Oslo next week'.",
  instructions,
  files,
  compatibility: "Needs the get_weather tool from this server",
  metadata: { version: "1.0" },
});
```

The smallest skill needs only `name`, `description` and `instructions`.

## Rules for each field

- **`name`**: kebab-case (`convert-currency`, `trip-expense-report`), 1-64 characters of
  lowercase letters, digits and single hyphens, not starting or ending with a hyphen. It is the
  last segment of the URI; don't rename existing skills. Name the file after it:
  `src/skills/<name>.ts`.
- **`description`**: written for the **agent**, which reads only this to decide whether to load
  the skill. Say what it does and when to use it, with the words a user's request would
  contain and an example request. Up to 1024 characters.
- **`instructions`**: the markdown body of SKILL.md. Start with a `# Title`, say when to use the
  workflow, then numbered steps. Name tools exactly (`` `get_weather` ``) and say which
  arguments to pass. Say what to do when a tool fails or information is missing (ask, or stop;
  never guess). Keep it short; move long reference material into `files`.
- **`files`** (optional): text only, keyed by relative path (`references/policy.md`,
  `templates/report.md`). The MIME type comes from the extension; pass `{ text, mimeType }` to
  set it. Refer to each file from `instructions` by that relative path, or the agent won't
  read it. Up to 511 files and 16 MiB in total.
- **`path`** (optional): groups skills under a URI prefix, lowercase segments separated by
  `/`, e.g. `"finance"` or `"acme/billing"`.
- **`license`**, **`compatibility`** (up to 500 characters, e.g. which tools it needs),
  **`metadata`** (string values only: quote numbers, `version: "1.0"`) and **`allowedTools`**
  (experimental) are optional; most skills leave them out.

## Checklist

- [ ] `npm run call` with no arguments loads `src/mcp.ts` without a `TypeError`.
- [ ] Every supporting file is referenced from `instructions` by its relative path.
- [ ] Every tool the skill mentions exists in this project under that exact name.
