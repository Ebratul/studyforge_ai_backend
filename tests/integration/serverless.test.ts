import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { db } from "../../src/lib/db.js";
import { createDrainer } from "../../src/serverless.js";
import { FakeRag } from "../helpers/fake-rag.js";

/** docs/DEPLOYMENT_VERCEL.md: on Vercel, background jobs are drained after requests instead of by a polling worker. */
beforeEach(async () => {
  await db.job.deleteMany({ where: { status: { in: ["PENDING", "RUNNING"] } } });
});

describe("serverless job drain", () => {
  it("runs due jobs once, then is throttled until the gap has passed", async () => {
    const job = await db.job.create({ data: { type: "noop-test", payload: {} } });
    const seen: string[] = [];
    const ensureScheduled = vi.fn(async () => undefined);
    const drain = createDrainer({ "noop-test": async (j) => void seen.push(j.id) }, { ensureScheduled });
    await drain();
    expect(seen).toEqual([job.id]);
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("SUCCEEDED");
    expect(drain()).toBeNull(); // throttled
    expect(ensureScheduled).toHaveBeenCalledTimes(1);
  });

  it("a failing handler marks the job failed but never throws out of the drain", async () => {
    const job = await db.job.create({ data: { type: "boom-test", payload: {}, maxAttempts: 1 } });
    const drain = createDrainer({ "boom-test": async () => { throw new Error("kaput"); } });
    await expect(drain()).resolves.toBeUndefined();
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("FAILED");
  });
});

describe("afterResponse hook", () => {
  it("runs after every request, including 404s and errors", async () => {
    const hook = vi.fn();
    const app = createApp({ rag: new FakeRag(), storage: {} as never }, { afterResponse: hook });
    expect((await app.request("/api/health")).status).toBe(200);
    expect((await app.request("/api/does-not-exist")).status).toBe(404);
    expect(hook).toHaveBeenCalledTimes(2);
  });
});
