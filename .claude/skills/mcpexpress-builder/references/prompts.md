# Prompts

A prompt is a reusable message template. The **user** picks it in the client (often from a
slash-command menu) and fills in the arguments; MCP Express renders the messages and the client
sends them to the model. Use a prompt for a request people make often, e.g. "brief me on
today's rates" or "review this code", especially to steer the model towards this server's tools.

## Adding a prompt

1. Create `src/prompts/<kebab-name>.ts` exporting a camelCase const from `definePrompt`.
2. Add `export { myPrompt } from "./prompts/<kebab-name>.js";` to `src/mcp.ts`.
3. Check it: `npm run typecheck`. `definePrompt` validates the config when the module is
   imported, so also run `npm run call` with no arguments: printing the usage line and the
   tool list means `src/mcp.ts` loaded; a `TypeError` names the prompt and the bad field.

Lay out each prompt file in this order: args schema, render function, `definePrompt`.

## Template

```ts
import { definePrompt } from "@mcpexpress/core";
import { z } from "zod";

// 1. Args. Clients send every argument as a string, so each field must accept a string.
const ArgsSchema = z.object({
  city: z.string().min(1).describe("City to brief on, e.g. 'Paris, FR'"),
  days: z
    .string()
    .regex(/^\d+$/, "A whole number, e.g. 3")
    .default("1")
    .transform(Number)
    .describe("How many days to cover, e.g. 3"),
});

// 2. Render. A plain string becomes a single user message.
const render = ({ city, days }: z.infer<typeof ArgsSchema>) =>
  `Use the get_weather tool to get the weather in ${city}. ` +
  `Then write a short briefing for the next ${days} day(s): what to wear and what to plan for.`;

// 3. Define the prompt.
export const weatherBriefing = definePrompt({
  name: "weather_briefing",
  title: "Weather briefing",
  description: "Get a short briefing on the weather in a city: what to wear and plan for.",
  args: ArgsSchema,
  render: (args) => render(args),
});
```

To send several messages, return an array of `PromptMessage`s. An `assistant` message at the
end "prefills" the start of the model's reply, which fixes its tone and format:

```ts
import { definePrompt, type PromptMessage } from "@mcpexpress/core";

const render = ({ topic }: z.infer<typeof ArgsSchema>): PromptMessage[] => [
  { role: "user", content: { type: "text", text: `Explain "${topic}" in under 200 words.` } },
  { role: "assistant", content: { type: "text", text: `Here is ${topic}, in a nutshell:` } },
];
```

## Rules for each field

- **`name`**: snake_case (`review_code`, `currency_briefing`), unique among the prompts,
  1-128 characters of letters, digits, `_`, `-`, `.`. Don't rename existing prompts.
- **`title`**: short display name for people.
- **`description`**: written for **people**, not the model: the user reads it in a menu. One
  sentence saying what they get.
- **`args`** (optional): a `z.object({ ... })`. Every field must accept a string:
  `z.string()`, `z.enum([...])`, `.optional()`, `.default("...")`. Never `z.number()` or
  `z.boolean()`; use `z.string().regex(...).transform(...)` to turn the string into another
  type. `.describe()` every field with an example; clients show it. Fields with `.optional()`
  or `.default()` are listed as not required. Leave `args` out for a prompt with no arguments.
- **`env`** (optional): environment variables the prompt can't render without, like a tool's
  `env`.
- **`render(args, { signal })`**: return a string (one user message) or an array of
  `PromptMessage`s (`role: "user" | "assistant"`, `content` of type `text`, `image`, `audio`,
  `resource_link` or embedded `resource`). Keep it fast and usually pure; if it fetches
  anything, pass `signal`. On failure, `throw new Error("...")` with a message the user can act
  on.
- Name this server's tools in the text (e.g. "Use the get_weather tool") when the prompt should
  use them.

## Checklist

- [ ] `npm run call` with no arguments loads `src/mcp.ts` without a `TypeError`.
- [ ] Every arg accepts a string and has `.describe()`.
- [ ] Every tool the prompt mentions exists in this project under that exact name.
