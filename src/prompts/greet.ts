import { definePrompt } from "@mcpexpress/core";
import { z } from "zod";

export const greet = definePrompt({
  name: "greet",
  title: "Greet someone",
  description: "Have the assistant greet someone by name and welcome them.",
  args: z.object({
    name: z.string().min(1).describe("Who to greet, e.g. 'Ada'"),
  }),
  render: ({ name }) => `Use the say_hello tool to greet ${name}, then add one friendly sentence welcoming them.`,
});
