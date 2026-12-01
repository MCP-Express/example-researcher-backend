import { defineTool } from "@mcpexpress/core";
import { z } from "zod";
import { getTask } from "../workflow.js";

export const getTaskTool = defineTool({
  name: "get_task",
  title: "Get the current task",
  description:
    "Get the task the team is working on. If a task is in progress it is returned (fresh: false); " +
    "otherwise the next waiting one is started and returned (fresh: true); otherwise task is null. " +
    "The team works on one task at a time. The result has the idea, its references, documents and " +
    "open feedback, and says which phase (research or writing) it is. Optionally pass role to only " +
    "get tasks for that phase. Call it again to reload the same task.",
  input: z.object({
    role: z
      .enum(["researcher", "writer"])
      .optional()
      .describe("Only handle this phase: 'researcher' for research, 'writer' for writing. Omit for either."),
  }),
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  execute: ({ role }) => getTask(role),
});
