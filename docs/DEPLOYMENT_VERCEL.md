# Deploying on Vercel

Each part is its own GitHub repository. Vercel builds each project automatically when its repository's `main` branch is pushed.

| Part | Repository | Vercel project |
|---|---|---|
| frontend (Next.js) | Ebratul/studyforge_ai_frontend | studyforge-ai-frontend-gzix (has `BACKEND_URL`) |
| backend (Hono) | Ebratul/studyforge_ai_backend | studyforge-ai-backend |
| rag_agent (FastAPI) | Ebratul/studyforge_ai_rag_agent | none yet: must be hosted somewhere the backend can reach (`RAG_AGENT_URL`) |

## Backend on Vercel

- **Entry point.** Vercel uses the root `index.ts` as its entry point. That file default-exports the Hono app built by `src/serverless.ts`. `src/index.ts` (a long-lived Node server with a polling worker) is still what local and Docker runs use.
- **Background jobs.** A serverless function has no process that keeps running between requests. Instead, after each request the backend drains up to 10 due jobs with `waitUntil`. This happens at most once every 3 seconds per instance. Job types include document processing, re-indexing, exam expiry and cleanup. While someone is using the site, the frontend polls for status, so queued work starts within seconds. Jobs are claimed with row locks, so instances never run the same job twice.
- **Node version.** `engines.node` is pinned to `24.x`, because Prisma 7 does not support Node 26.
- **Database migrations are not run by the build.** Apply them yourself before (or right after) pushing code that needs them:
  `DATABASE_URL=<production url> pnpm prisma migrate deploy`. Check the status with `pnpm prisma migrate status`.
- **Required environment variables:**
  - `DATABASE_URL`, `BETTER_AUTH_SECRET`, `CREDENTIAL_ENCRYPTION_KEY`, `RAG_AGENT_URL` and `RAG_AGENT_TOKEN`.
  - `APP_URL`: the frontend's public https origin.
  - Storage settings (`STORAGE_DRIVER=cloudinary` and the `CLOUDINARY_*` variables). Vercel's file system is not persistent, so `local` storage loses uploads.
  - Email: `SMTP_URL`, or `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`/`SMTP_FROM`.
  - Google sign-in: `AUTH_GOOGLE_ID`/`AUTH_GOOGLE_SECRET`. In Google Cloud, set the redirect URI to `<APP_URL>/api/auth/callback/google`.

## Frontend on Vercel

The only variable the frontend needs is `BACKEND_URL`, the backend's https URL. No secrets belong in the frontend project.

## CI

Each repository has `.github/workflows/ci.yml`, which runs on every push and pull request:

- **Backend:** lint, typecheck, unit and integration tests, build, a check that the migrations match the schema, a secret scan and a dependency audit.
- **rag_agent:** pytest against PostgreSQL, using the backend repo's migrations, plus a dependency audit.
- **Frontend:** lint, typecheck, unit tests, build and audit. Also the full end-to-end suite, which checks out the backend and rag_agent repos next to the frontend.

CI never deploys; Vercel's Git integration does.
