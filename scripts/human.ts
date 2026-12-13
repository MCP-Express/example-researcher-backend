// The decisions only people make, until there is a UI: npm run human -- <idea id> <open|needs_research|rejected>
// Uses the same database (DB_PATH) as the tools.
import { find, setStatus, STATUSES, type Status } from "../src/entries.js";

try {
  process.loadEnvFile();
} catch {
  // no .env: fine
}

const [id, status] = process.argv.slice(2);
const allowed: readonly string[] = STATUSES.filter((s) => s !== "research_ready");
const idea = find(Number(id));

if (idea?.type !== "idea" || !allowed.includes(status ?? "")) {
  console.error(`Usage: npm run human -- <idea id> <${allowed.join("|")}>`);
  process.exit(1);
}
setStatus(idea.id, status as Status);
console.log(`Idea ${idea.id} is now ${status}.`);
