# MCP tools, prompts and skills for MCP Express

Everything is defined with [`@mcpexpress/core`](https://www.npmjs.com/package/@mcpexpress/core).
MCP Express installs your dependencies, bundles `src/mcp.ts` and serves every tool, prompt and
skill it exports:

- **Tools** (`defineTool`, `src/tools/`): the model calls them. Example: `say_hello`.
- **Prompts** (`definePrompt`, `src/prompts/`): the user picks them in the client, often as a
  slash command. Example: `greet`.
- **Skills** (`defineSkill`, `src/skills/`): the agent loads them to follow a multi-step
  workflow. Example: `welcome-guests`.

```bash
npm run call -- say_hello '{"name":"Ada"}'   # run a tool locally
npm run typecheck
npm run package                              # build the zip to upload
```

## Add a tool

1. Create `src/tools/<name>.ts` with `defineTool({ ... })`. Hover `defineTool` in your editor
   for documented examples.
2. Export it from `src/mcp.ts`.
3. Run it with `npm run call -- <tool_name> '<json args>'`.

## Add a prompt

1. Create `src/prompts/<name>.ts` with `definePrompt({ ... })`. Every argument must accept a
   string: clients send them as text.
2. Export it from `src/mcp.ts`.

## Add a skill

1. Create `src/skills/<name>.ts` with `defineSkill({ ... })`: a `description` saying when to use
   it and markdown `instructions` naming the tools to call.
2. Export it from `src/mcp.ts`.

Run `npm run typecheck` after adding either.

## Packages and secrets

Use any npm package your tool needs (`npm install axios`, `npm install pg`, ...).

If a tool needs API keys or other settings, read them from `process.env` inside `execute()` and
list the ones it can't run without in `env: ["MY_API_KEY"]`. Locally, put them in a `.env` file
(`npm run call` loads it). In MCP Express, set them in the server's **Environment Secrets** tab.

## Deploy

Run `npm run package` and upload the zip in your server's **Tools** tab. The zip never contains
`.env`.

## With Claude

This project includes a Claude skill in `.claude/skills/mcpexpress-builder/`. Claude Code picks it up
automatically: ask it to "create a tool that ..." (or a prompt, or a skill) and it follows this project's conventions.
