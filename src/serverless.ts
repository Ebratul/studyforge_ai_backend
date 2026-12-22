import { randomUUID } from "node:crypto";
import { waitUntil } from "@vercel/functions";
import { createApp } from "./app.js";
import { HttpRagAgentClient } from "./clients/rag-agent.js";
import { getEnv } from "./config/env.js";
import { logger } from "./lib/logger.js";
import { ensureOpsScheduled, opsHandlers } from "./modules/admin/jobs.js";
import { reindexHandlers } from "./modules/ai/reindex.js";
import { createStorage } from "./modules/documents/storage/index.js";
import { ensureSweeperScheduled, examHandlers } from "./modules/exams/jobs.js";
import { ingestHandlers } from "./modules/jobs/ingest.js";
import { reapStale } from "./modules/jobs/queue.js";
import { runDueJobs, type Handlers } from "./modules/jobs/worker.js";
import { vectorHandlers } from "./modules/vectors/store.js";

/**
 * Serverless (Vercel) variant of src/index.ts (docs/DEPLOYMENT_VERCEL.md). There is no long-lived process, so the background job
 * worker cannot poll on a timer. Instead every request (throttled per instance) schedules a short drain of due jobs with `waitUntil`,
 * which keeps the function alive after the response is sent. The frontend polls document/exam status, so pending work is picked up
 * within seconds while anyone is using the site. Jobs are claimed with row locks, so concurrent instances never run the same job twice.
 */
const DRAIN_MIN_GAP_MS = 3_000;
const DRAIN_MAX_JOBS = 10;

export function createDrainer(handlers: Handlers, deps: { ensureScheduled?: () => Promise<unknown> } = {}) {
  const workerId = randomUUID();
  let running: Promise<void> | null = null;
  let last = 0;
  let scheduled = false;
  return function drain(): Promise<void> | null {
    if (running || Date.now() - last < DRAIN_MIN_GAP_MS) return null;
    last = Date.now();
    running = (async () => {
      try {
        if (!scheduled) {
          scheduled = true;
          await deps.ensureScheduled?.();
        }
        await reapStale();
        const n = await runDueJobs(handlers, workerId, DRAIN_MAX_JOBS);
        if (n) logger.info("jobs.drained", { count: n });
      } catch (err) {
        logger.error("jobs.drain_failed", { err });
      } finally {
        running = null;
      }
    })();
    return running;
  };
}

export function createServerlessApp() {
  const env = getEnv();
  const rag = new HttpRagAgentClient();
  const storage = createStorage();
  if (!env.JOB_WORKER_ENABLED) return createApp({ rag, storage });
  const drain = createDrainer(
    { ...ingestHandlers(rag, storage), ...reindexHandlers(rag), ...vectorHandlers(rag), ...examHandlers(rag), ...opsHandlers() },
    { ensureScheduled: () => Promise.all([ensureOpsScheduled(), ensureSweeperScheduled()]) },
  );
  return createApp({ rag, storage }, {
    afterResponse: () => {
      const p = drain();
      if (p) waitUntil(p);
    },
  });
}
