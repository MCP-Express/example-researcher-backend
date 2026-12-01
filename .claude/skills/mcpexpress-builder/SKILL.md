---
name: mcpexpress-builder
description: Create, edit or test MCP tools, prompts and skills in an MCP Express project (defineTool, definePrompt, defineSkill from @mcpexpress/core). Use when asked to add a tool, prompt, slash command or skill, change a tool's inputs or behaviour, connect a tool to an API or database, or run, check or package the server.
---

# Building tools, prompts and skills for MCP Express

This project serves an MCP server. It can expose three kinds of things, all from
`@mcpexpress/core` and all exported from `src/mcp.ts`. Before writing one, read its reference:

| Kind   | Define with    | Who uses it                                                 | Reference                                    |
| ------ | -------------- | ----------------------------------------------------------- | -------------------------------------------- |
| Tool   | `defineTool`   | The model calls it, e.g. fetch the weather, create an invoice | [references/tools.md](references/tools.md)     |
| Prompt | `definePrompt` | The user picks it in the client, often as a slash command   | [references/prompts.md](references/prompts.md) |
| Skill  | `defineSkill`  | The agent loads it to follow a multi-step workflow          | [references/skills.md](references/skills.md)   |

MCP Express installs the dependencies, bundles `src/mcp.ts` and serves every exported tool,
prompt and skill to AI clients.

## Project layout

```
src/mcp.ts              entry file: export every tool, prompt and skill from here
src/tools/<name>.ts     one tool per file
src/prompts/<name>.ts   one prompt per file
src/skills/<name>.ts    one skill per file
scripts/call.ts         npm run call -- <tool> '<json>'   runs a tool locally
scripts/package.mjs     npm run package                   builds the zip to upload
```

`src/mcp.ts` looks like this:

```ts
// Entry file: MCP Express bundles it and serves every tool, prompt and skill exported here.
export { getWeather } from "./tools/get-weather.js";

export { weatherBriefing } from "./prompts/weather-briefing.js";

export { planTrip } from "./skills/plan-trip.js";
```

Keep the `.js` extension in every import: the project is ESM.

`definePrompt` and `defineSkill` need `@mcpexpress/core` 0.2.0 or later. If they aren't
exported, run `npm install @mcpexpress/core@latest`.

## Packages

Need a package? `npm install <package>`. Any pure-JavaScript npm package works. Packages with
native binaries (sharp, bcrypt, better-sqlite3, canvas) or an install step (Prisma, Puppeteer)
don't run on MCP Express: pick a pure-JS alternative (jimp, bcryptjs, pg).

## Secrets

- Locally: put values in `.env` (git-ignored); `npm run call` loads it. Keep a `.env.example`
  with the names and empty values.
- On MCP Express: the user sets them in the server's **Environment Secrets** tab. The uploaded
  zip never contains `.env`.

## Before you finish

- [ ] `npm run typecheck` passes.
- [ ] Every new tool, prompt and skill is exported from `src/mcp.ts`.
- [ ] The checklist at the end of each reference you used is done.
- [ ] Tell the user to run `npm run package` and upload the zip in the server's **Tools** tab,
      and to add any new `env` variables in **Environment Secrets**.
