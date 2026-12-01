import { defineTool } from "@mcpexpress/core";
import { z } from "zod";

export const sayHello = defineTool({
  name: "say_hello",
  title: "Say hello",
  description: "Greet someone by name. Returns a one-line greeting.",
  input: z.object({
    name: z.string().min(1).describe("Who to greet, e.g. 'Ada'"),
  }),
  annotations: { readOnlyHint: true, openWorldHint: false },
  execute: ({ name }) => `Hello, ${name}!`,
});
