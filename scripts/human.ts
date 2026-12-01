// Stands in for the human UI while developing: npm run human -- <command> '<json>'
// Uses the same database (DB_PATH) and the same checked transitions as the tools.
// Commands: mark-reviewed, create-idea, send-back-research, approve-research, request-pr-changes, approve-pr, show
import { all, logEvent, now, one, run, transition, tx } from "../src/db.js";

try {
  process.loadEnvFile();
} catch {
  // no .env: fine
}

const [command, json = "{}"] = process.argv.slice(2);
const a = JSON.parse(json) as Record<string, any>;

const commands: Record<string, () => unknown> = {
  "mark-reviewed": () => {
    run("UPDATE reference SET reviewed_at = ? WHERE id = ?", now(), a.id);
    return "reviewed";
  },
  "create-idea": () =>
    tx(() => {
      const id = Number(
        run(
          "INSERT INTO idea (title, direction, created_by, created_at, updated_at) VALUES (?, ?, 'human', ?, ?)",
          a.title,
          a.direction,
          now(),
          now(),
        ).lastInsertRowid,
      );
      for (const ref of a.reference_ids ?? []) run("INSERT INTO idea_reference VALUES (?, ?)", id, ref);
      logEvent("idea", id, "idea.created", "human");
      return { id };
    }),
  "send-back-research": () =>
    tx(() => {
      run("INSERT INTO feedback (idea_id, stage, body, author, created_at) VALUES (?, 'research', ?, 'human', ?)", a.id, a.comment, now());
      transition(a.id, "research_todo", "human");
      return "sent back";
    }),
  "approve-research": () =>
    tx(() => {
      run("UPDATE idea SET angle = ?, slug = COALESCE(?, slug) WHERE id = ?", a.angle, a.slug ?? null, a.id);
      transition(a.id, "writing_todo", "human");
      return "approved";
    }),
  "request-pr-changes": () =>
    tx(() => {
      run("INSERT INTO feedback (idea_id, stage, body, author, created_at) VALUES (?, 'pr', ?, 'human', ?)", a.id, a.comment, now());
      transition(a.id, "writing_todo", "human", { revision: (one("SELECT revision FROM idea WHERE id = ?", a.id)!.revision as number) + 1 });
      return "changes requested";
    }),
  "approve-pr": () => tx(() => (transition(a.id, "done", "human"), "done")),
  show: () => ({
    references: all("SELECT r.id, r.title, r.url, r.reviewed_at, group_concat(l.label) AS labels FROM reference r LEFT JOIN reference_label l ON l.reference_id = r.id GROUP BY r.id"),
    ideas: all("SELECT id, title, status, slug, angle, pr_url, claimed_by FROM idea"),
    feedback: all("SELECT id, idea_id, stage, body, resolved_at, reply FROM feedback"),
  }),
};

const fn = commands[command ?? ""];
if (!fn) {
  console.error(`Commands: ${Object.keys(commands).join(", ")}`);
  process.exit(1);
}
console.log(JSON.stringify(fn(), null, 2));
