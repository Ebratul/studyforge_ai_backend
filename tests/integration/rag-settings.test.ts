import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../../src/lib/db.js";
import { effectiveRagSettings } from "../../src/modules/rag-settings/service.js";
import { ingestHandlers } from "../../src/modules/jobs/ingest.js";
import { runDueJobs } from "../../src/modules/jobs/worker.js";
import { client, makeApp, readSse, setupAi, type TestApp } from "../helpers/http.js";
import { createUser } from "../helpers/users.js";

/** docs/RAG_SETTINGS_SPEC.md: site-wide chunking/retrieval values edited in the admin area instead of .env. */
let t: TestApp;
beforeEach(async () => {
  t = makeApp();
  await db.ragSettings.deleteMany();
  await db.job.deleteMany({ where: { type: "ingest", status: { in: ["PENDING", "RUNNING"] } } });
});
afterAll(async () => {
  await db.ragSettings.deleteMany();
});

const asRole = async (role: "ADMIN" | "SUPPORT" | "USER") => {
  const u = await createUser();
  if (role !== "USER") await db.user.update({ where: { id: u.id }, data: { role } });
  return u;
};
const view = async (u: Awaited<ReturnType<typeof createUser>>) => (await (await client(t, u).get("/api/admin/rag-settings")).json()).settings;

describe("admin RAG settings", () => {
  it("shows the deployment defaults until an admin saves values", async () => {
    const s = await view(await asRole("ADMIN"));
    expect(s.values).toEqual({ chunkTargetChars: 3200, chunkOverlapChars: 400, retrievalTopK: 6, retrievalMinSimilarity: 0.3, retrievalMaxContextChars: 12000 });
    expect(Object.values(s.overridden).every((v) => v === false)).toBe(true);
    expect(s.limits.retrievalTopK).toEqual({ min: 1, max: 20 });
    expect(s.updatedAt).toBeNull();
  });

  it("saves, audits, merges partial updates and resets a field with null", async () => {
    const a = await asRole("ADMIN");
    const c = client(t, a);
    const r1 = await c.put("/api/admin/rag-settings", { chunkTargetChars: 1500, chunkOverlapChars: 150, retrievalTopK: 8 });
    expect(r1.status).toBe(200);
    expect((await r1.json()).settings.values).toMatchObject({ chunkTargetChars: 1500, chunkOverlapChars: 150, retrievalTopK: 8, retrievalMinSimilarity: 0.3 });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: "admin.rag_settings_updated", actorId: a.id } });
    expect(audit.metadata).toMatchObject({ changed: ["chunkTargetChars", "chunkOverlapChars", "retrievalTopK"], retrievalTopK: 8 });

    const r2 = await c.put("/api/admin/rag-settings", { retrievalMinSimilarity: 0.45, retrievalTopK: null });
    const s = (await r2.json()).settings;
    expect(s.values).toMatchObject({ chunkTargetChars: 1500, retrievalTopK: 6, retrievalMinSimilarity: 0.45 });
    expect(s.overridden).toMatchObject({ chunkTargetChars: true, retrievalTopK: false, retrievalMinSimilarity: true });
  });

  it("rejects out-of-range values, unknown fields and an overlap that is not smaller than the chunk", async () => {
    const c = client(t, await asRole("ADMIN"));
    expect((await c.put("/api/admin/rag-settings", { retrievalTopK: 99 })).status).toBe(422);
    expect((await c.put("/api/admin/rag-settings", { chunkTargetChars: 50 })).status).toBe(422);
    expect((await c.put("/api/admin/rag-settings", { retrievalMinSimilarity: 1.5 })).status).toBe(422);
    expect((await c.put("/api/admin/rag-settings", { maxUploadBytes: 1 })).status).toBe(422);
    const bad = await c.put("/api/admin/rag-settings", { chunkTargetChars: 1000, chunkOverlapChars: 1000 });
    expect(bad.status).toBe(422);
    expect(await db.ragSettings.count()).toBe(0);
  });

  it("is hidden from SUPPORT and regular users", async () => {
    for (const role of ["SUPPORT", "USER"] as const) {
      const c = client(t, await asRole(role));
      expect((await c.get("/api/admin/rag-settings")).status).toBe(404);
      expect((await c.put("/api/admin/rag-settings", { retrievalTopK: 3 })).status).toBe(404);
    }
    expect(await db.ragSettings.count()).toBe(0);
  });
});

describe("the saved values reach rag_agent", () => {
  it("ingest sends the chunk sizes and chat sends the retrieval values", async () => {
    const a = await asRole("ADMIN");
    expect((await client(t, a).put("/api/admin/rag-settings", { chunkTargetChars: 2000, chunkOverlapChars: 100, retrievalTopK: 4, retrievalMinSimilarity: 0.5, retrievalMaxContextChars: 8000 })).status).toBe(200);

    const u = await createUser();
    await setupAi(t, u);
    const form = new FormData();
    form.set("files", new Blob(["Cells are the unit of life."], { type: "text/plain" }), "cells.txt");
    expect((await client(t, u).raw("POST", "/api/documents", form)).status).toBeLessThan(300);
    await runDueJobs(ingestHandlers(t.rag, t.storage));
    expect(t.rag.ingestCalls.at(-1)?.params.chunking).toEqual({ target_chars: 2000, overlap_chars: 100 });

    const conv = (await (await client(t, u).post("/api/conversations", {})).json()).conversation;
    const headers = new Headers(u.headers);
    headers.set("origin", "http://localhost:3100");
    headers.set("content-type", "application/json");
    await readSse(await t.app.request(`/api/conversations/${conv.id}/messages`, { method: "POST", headers, body: JSON.stringify({ content: "What is a cell?" }) }));
    expect(t.rag.chatCalls.at(-1)?.retrieval).toEqual({ top_k: 4, min_similarity: 0.5, max_context_chars: 8000 });
  });

  it("without saved values the deployment defaults are sent", async () => {
    const u = await createUser();
    await setupAi(t, u);
    const form = new FormData();
    form.set("files", new Blob(["Mitochondria make energy."], { type: "text/plain" }), "m.txt");
    await client(t, u).raw("POST", "/api/documents", form);
    await runDueJobs(ingestHandlers(t.rag, t.storage));
    expect(t.rag.ingestCalls.at(-1)?.params.chunking).toEqual({ target_chars: 3200, overlap_chars: 400 });
  });
});

describe("resilience", () => {
  it("if the settings table cannot be read (migration not yet applied), chat and ingest use the defaults instead of failing", async () => {
    const spy = vi.spyOn(db.ragSettings, "findUnique").mockRejectedValueOnce(new Error('relation "RagSettings" does not exist'));
    expect(await effectiveRagSettings()).toEqual({ chunkTargetChars: 3200, chunkOverlapChars: 400, retrievalTopK: 6, retrievalMinSimilarity: 0.3, retrievalMaxContextChars: 12000 });
    spy.mockRestore();
  });
});
