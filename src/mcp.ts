// Entry file: MCP Express bundles it and serves every tool, prompt and skill exported here.
export { logNewReference } from "./tools/log-new-reference.js";
export { getTaskTool } from "./tools/get-task.js";
export { addResearchDocument } from "./tools/add-research-document.js";
export { researchComplete } from "./tools/research-complete.js";
export { writingComplete } from "./tools/writing-complete.js";
export { resolveFeedback } from "./tools/resolve-feedback.js";

export { scoutReferences } from "./skills/scout-references.js";
export { researchIdea } from "./skills/research-idea.js";
export { writeArticle } from "./skills/write-article.js";
