/**
 * Vercel entrypoint (zero-config Hono detection looks for a root index.ts that imports `hono` and default-exports the app).
 * Local and Docker deployments use src/index.ts, which runs a long-lived Node server with the background worker instead.
 * See docs/DEPLOYMENT_VERCEL.md.
 */
import { Hono } from "hono";
import { createServerlessApp } from "./src/serverless.js";

const app = new Hono().route("/", createServerlessApp());

export default app;
