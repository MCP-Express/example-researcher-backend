// Queue logic shared by the tools: which idea is in progress, starting the next one, and the
// context an agent needs to do its work.
import { all, logEvent, now, one, type Row, run, transition, tx } from "./db.js";

export type Role = "researcher" | "writer";

const PHASE = {
  researcher: { active: "researching", waiting: ["research_todo"], stage: "research" },
  writer: { active: "writing", waiting: ["rework", "writing_todo"], stage: "pr" },
} as const;

const intFromEnv = (name: string, fallback: number) => {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return n > 0 ? n : fallback;
};
export const maxActive = () => intFromEnv("MAX_ACTIVE_TASKS", 1);
export const leaseMinutes = () => intFromEnv("TASK_LEASE_MINUTES", 120);
export const leaseUntil = () => new Date(Date.now() + leaseMinutes() * 60_000).toISOString();

/** Put abandoned in-progress ideas back in their waiting column. Call inside `tx`. */
function releaseExpired() {
  const expired = all<{ id: number; status: string; pr_url: string | null }>(
    "SELECT id, status, pr_url FROM idea WHERE status IN ('researching','writing') AND lease_expires_at < ?",
    now(),
  );
  for (const idea of expired) {
    const back = idea.status === "researching" ? "research_todo" : idea.pr_url ? "rework" : "writing_todo";
    transition(idea.id, back, "system", { claimed_by: null, started_at: null, lease_expires_at: null });
    logEvent("idea", idea.id, "idea.lease_expired", "system");
  }
}

/** Everything the agent needs for its phase of the idea. */
function context(idea: Row, fresh: boolean) {
  const researching = idea.status === "researching";
  const references = all(
    `SELECT r.id, r.title, r.url, r.note, r.reviewed_at FROM reference r
     JOIN idea_reference ir ON ir.reference_id = r.id WHERE ir.idea_id = ? ORDER BY r.id`,
    idea.id,
  ).map(({ reviewed_at, ...r }) => ({
    ...r,
    reviewed: Boolean(reviewed_at),
    labels: all<{ label: string }>("SELECT label FROM reference_label WHERE reference_id = ? ORDER BY label", r.id).map(
      (l) => l.label,
    ),
  }));
  const documents = all(
    `SELECT id, kind, title, url, mime_type, length(content) AS chars, length(blob) AS blob_bytes,
            created_by, created_at, COALESCE(updated_at, created_at) AS updated_at
     FROM document WHERE idea_id = ? ORDER BY id`,
    idea.id,
  );
  const openFeedback = all(
    "SELECT id, body, author, created_at FROM feedback WHERE idea_id = ? AND stage = ? AND resolved_at IS NULL ORDER BY id",
    idea.id,
    researching ? "research" : "pr",
  );
  const startedAt = Date.parse(idea.started_at ?? idea.updated_at);
  return {
    fresh,
    phase: researching ? "research" : "writing",
    in_progress_minutes: Math.max(0, Math.round((Date.now() - startedAt) / 60_000)),
    idea: {
      id: idea.id,
      title: idea.title,
      status: idea.status,
      direction: idea.direction,
      proposed_angles: idea.proposed_angles ? JSON.parse(idea.proposed_angles) : null,
      angle: idea.angle,
      slug: idea.slug,
      pr_url: idea.pr_url,
    },
    references,
    documents,
    open_feedback: openFeedback,
    next: researching
      ? "Read earlier work with get_document (see documents), research the idea, add_research_document or update_document for what you find, resolve_feedback for each open comment, then research_complete."
      : "Read the research summary and sources with get_document, write the content for the approved slug in the content repo, resolve_feedback for each open comment, then writing_complete with the PR link.",
  };
}

/**
 * The current in-progress idea, or the next waiting one (which is started). Returns null with a
 * reason when there is nothing to do. `role` only filters which phase the caller wants.
 */
export function getTask(role?: Role) {
  return tx(() => {
    releaseExpired();
    const active = all("SELECT * FROM idea WHERE status IN ('researching','writing') ORDER BY started_at, id");
    if (active.length >= maxActive()) {
      const mine = active.find((a) => !role || a.status === PHASE[role].active);
      if (mine) return context(mine, false);
      const busy = active.map((a) => `#${a.id} (${a.status})`).join(", ");
      return { task: null, reason: `The team is busy with ${busy}; nothing new is started.` };
    }
    const statuses = role ? [...PHASE[role].waiting] : ["rework", "writing_todo", "research_todo"];
    for (const status of statuses) {
      const next = one("SELECT * FROM idea WHERE status = ? ORDER BY id LIMIT 1", status);
      if (!next) continue;
      const researching = status === "research_todo";
      transition(next.id, researching ? "researching" : "writing", researching ? "researcher" : "writer", {
        claimed_by: researching ? "researcher" : "writer",
        started_at: now(),
        lease_expires_at: leaseUntil(),
      });
      return context(one("SELECT * FROM idea WHERE id = ?", next.id)!, true);
    }
    return { task: null, reason: "Nothing is waiting." };
  });
}

/** The single idea that is currently in `status`; throws a message the agent can act on. */
export function currentIdea(status: "researching" | "writing"): Row {
  const idea = one("SELECT * FROM idea WHERE status = ? ORDER BY started_at, id LIMIT 1", status);
  if (!idea) {
    const tool = status === "researching" ? "researcher" : "writer";
    throw new Error(`No idea is currently ${status}. Call get_task with role "${tool}" first.`);
  }
  return idea;
}

/** The idea currently in progress (researching or writing); throws a message the agent can act on. */
export function activeIdea(): Row {
  const idea = one("SELECT * FROM idea WHERE status IN ('researching','writing') ORDER BY started_at, id LIMIT 1");
  if (!idea) throw new Error('No task is in progress, so there is nothing to link to. Call get_task first, or leave to_current_task off.');
  return idea;
}

/** Extend the lease while an agent is actively working. */
export function touch(ideaId: number) {
  run("UPDATE idea SET lease_expires_at = ?, updated_at = ? WHERE id = ?", leaseUntil(), now(), ideaId);
}

/** Throw if the idea still has unresolved feedback for this stage. */
export function assertFeedbackResolved(ideaId: number, stage: "research" | "pr") {
  const open = all<{ id: number }>(
    "SELECT id FROM feedback WHERE idea_id = ? AND stage = ? AND resolved_at IS NULL",
    ideaId,
    stage,
  );
  if (open.length > 0) {
    throw new Error(
      `${open.length} feedback comment(s) are still open (ids: ${open.map((f) => f.id).join(", ")}). ` +
        "Address each one and call resolve_feedback for it first.",
    );
  }
}
