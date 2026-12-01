// Shared by the tools that file references. Call inside `tx`.
import { logEvent, now, one, run } from "./db.js";

export type NewReference = { title: string; url: string; note?: string | undefined; labels: string[] };

/** Same page, one spelling: lowercase host, no #fragment, no tracking params, no trailing slash. */
export function normalizeUrl(raw: string): string {
  const url = new URL(raw);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) if (key.startsWith("utm_")) url.searchParams.delete(key);
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString();
}

/** Insert a reference unless its URL is already known. New references start unreviewed. */
export function addReference(ref: NewReference, actor: string) {
  const normalized = normalizeUrl(ref.url);
  const existing = one<{ id: number; title: string }>("SELECT id, title FROM reference WHERE url = ?", normalized);
  if (existing) return { created: false as const, id: existing.id, title: existing.title };
  const id = Number(
    run(
      "INSERT INTO reference (title, url, note, created_by, created_at) VALUES (?, ?, ?, ?, ?)",
      ref.title,
      normalized,
      ref.note ?? null,
      actor,
      now(),
    ).lastInsertRowid,
  );
  const labels = [...new Set(ref.labels.map((l) => l.trim().toLowerCase()).filter(Boolean))];
  for (const label of labels) run("INSERT INTO reference_label (reference_id, label) VALUES (?, ?)", id, label);
  logEvent("reference", id, "reference.created", actor, { url: normalized, labels });
  return { created: true as const, id, title: ref.title, labels };
}
