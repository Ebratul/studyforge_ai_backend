import { z } from "zod";
import type { SessionUser } from "../../auth/types.js";
import { getEnv } from "../../config/env.js";
import { recordAudit } from "../../lib/audit.js";
import { db } from "../../lib/db.js";
import { AppError } from "../../lib/errors.js";
import { logger } from "../../lib/logger.js";

/**
 * Site-wide RAG tuning (docs/RAG_SETTINGS_SPEC.md). An ADMIN edits it in the admin area; NULL means "use the deployment default" (env).
 * The backend owns these values and sends the effective ones to rag_agent with every ingest and chat request, so rag_agent's own
 * CHUNK_* / RETRIEVAL_* env values are only a fallback for callers that send nothing.
 */
export const RAG_LIMITS = {
  chunkTargetChars: { min: 400, max: 12_000 },
  chunkOverlapChars: { min: 0, max: 4_000 },
  retrievalTopK: { min: 1, max: 20 },
  retrievalMinSimilarity: { min: 0, max: 0.95 },
  retrievalMaxContextChars: { min: 1_000, max: 60_000 },
} as const;

export type RagSettingsValues = {
  chunkTargetChars: number;
  chunkOverlapChars: number;
  retrievalTopK: number;
  retrievalMinSimilarity: number;
  retrievalMaxContextChars: number;
};
type Key = keyof RagSettingsValues;
const KEYS: Key[] = ["chunkTargetChars", "chunkOverlapChars", "retrievalTopK", "retrievalMinSimilarity", "retrievalMaxContextChars"];

const intField = (k: "chunkTargetChars" | "chunkOverlapChars" | "retrievalTopK" | "retrievalMaxContextChars") =>
  z.number().int().min(RAG_LIMITS[k].min).max(RAG_LIMITS[k].max).nullable().optional();

/** PUT body: every field optional; `null` resets that field to the deployment default. */
export const ragSettingsBody = z.strictObject({
  chunkTargetChars: intField("chunkTargetChars"),
  chunkOverlapChars: intField("chunkOverlapChars"),
  retrievalTopK: intField("retrievalTopK"),
  retrievalMinSimilarity: z.number().min(RAG_LIMITS.retrievalMinSimilarity.min).max(RAG_LIMITS.retrievalMinSimilarity.max).nullable().optional(),
  retrievalMaxContextChars: intField("retrievalMaxContextChars"),
});
export type RagSettingsInput = z.infer<typeof ragSettingsBody>;

export function ragDefaults(): RagSettingsValues {
  const e = getEnv();
  return {
    chunkTargetChars: e.CHUNK_TARGET_CHARS,
    chunkOverlapChars: e.CHUNK_OVERLAP_CHARS,
    retrievalTopK: e.RETRIEVAL_TOP_K,
    retrievalMinSimilarity: e.RETRIEVAL_MIN_SIMILARITY,
    retrievalMaxContextChars: e.RETRIEVAL_MAX_CONTEXT_CHARS,
  };
}

type Row = { [K in Key]: number | null } & { updatedAt: Date; updatedById: string | null };
/**
 * Chat and ingest must never break because of this optional table: if it cannot be read (e.g. the code is deployed before migration
 * 20261222090000_rag_settings), the deployment defaults are used. Saving still fails loudly, so an admin notices the missing migration.
 */
async function readRow(): Promise<Row | null> {
  try {
    return (await db.ragSettings.findUnique({ where: { id: "default" } })) as Row | null;
  } catch (err) {
    logger.error("rag_settings.read_failed", { err });
    return null;
  }
}

function merge(row: Pick<Row, Key> | null): RagSettingsValues {
  const d = ragDefaults();
  const out = { ...d };
  for (const k of KEYS) if (row && row[k] !== null && row[k] !== undefined) out[k] = row[k] as number;
  // A deployment default can be larger than an admin's chunk size; never send an overlap rag_agent would reject.
  if (out.chunkOverlapChars >= out.chunkTargetChars) out.chunkOverlapChars = Math.floor(out.chunkTargetChars / 8);
  return out;
}

/** The values ingest and chat use right now. */
export async function effectiveRagSettings(): Promise<RagSettingsValues> {
  return merge(await readRow());
}

/** Admin view: effective values, which fields are overridden, the defaults and the allowed ranges. */
export async function ragSettingsView() {
  const row = await readRow();
  const overridden = Object.fromEntries(KEYS.map((k) => [k, Boolean(row && row[k] !== null)])) as Record<Key, boolean>;
  return { values: merge(row), overridden, defaults: ragDefaults(), limits: RAG_LIMITS, updatedAt: row?.updatedAt.toISOString() ?? null };
}

export async function updateRagSettings(actor: SessionUser, input: RagSettingsInput) {
  const row = await readRow();
  const next: Record<Key, number | null> = Object.fromEntries(KEYS.map((k) => [k, input[k] === undefined ? (row?.[k] ?? null) : input[k]])) as Record<Key, number | null>;
  const d = ragDefaults();
  const target = next.chunkTargetChars ?? d.chunkTargetChars;
  const overlap = next.chunkOverlapChars ?? d.chunkOverlapChars;
  if (overlap >= target)
    throw new AppError("VALIDATION", "Chunk overlap must be smaller than the chunk size.", { fields: { chunkOverlapChars: "Must be smaller than the chunk size." } });
  await db.ragSettings.upsert({ where: { id: "default" }, create: { id: "default", ...next, updatedById: actor.id }, update: { ...next, updatedById: actor.id } });
  const changed = KEYS.filter((k) => (row?.[k] ?? null) !== next[k]);
  if (changed.length) await recordAudit({ actorId: actor.id, action: "admin.rag_settings_updated", targetType: "settings", targetId: "rag", metadata: { changed, ...Object.fromEntries(changed.map((k) => [k, next[k]])) } });
  return ragSettingsView();
}
