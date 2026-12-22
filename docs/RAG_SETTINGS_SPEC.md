# RAG settings (Admin → RAG settings)

Chunking and retrieval values used to be set only in `.env`. An administrator can now change them in the website. No redeploy and no restart are needed.

## What is editable

| Field | Used for | Allowed | Deployment default (env) |
|---|---|---|---|
| Chunk size (`chunkTargetChars`) | splitting new uploads | 400–12 000 | `CHUNK_TARGET_CHARS` (3200) |
| Chunk overlap (`chunkOverlapChars`) | splitting new uploads | 0–4 000, below chunk size | `CHUNK_OVERLAP_CHARS` (400) |
| Passages per answer (`retrievalTopK`) | chat retrieval | 1–20 | `RETRIEVAL_TOP_K` (6) |
| Minimum match score (`retrievalMinSimilarity`) | chat retrieval | 0–0.95 | `RETRIEVAL_MIN_SIMILARITY` (0.3) |
| Maximum context (`retrievalMaxContextChars`) | chat retrieval | 1 000–60 000 | `RETRIEVAL_MAX_CONTEXT_CHARS` (12 000) |

These settings do not cover the following, which are configured elsewhere:

- **Per-user settings.** Each user sets their API key, chat model, embedding model and embedding dimension in Settings → AI connection.
- **Server environment.** Secrets (API keys, `DATABASE_URL`, `RAG_AGENT_TOKEN`, Pinecone keys), security limits (upload size, page count, parse timeouts) and infrastructure (`VECTOR_STORE`, ports) stay in the server environment. They are not editable in the browser, on purpose.

## How it works

- **Storage.** The values are stored in table `RagSettings`, as one row with id `default`, created by migration `20261222090000_rag_settings`. A `NULL` column means the deployment default is used. With no row at all, behaviour is exactly the same as before.
- **API.**
  - `GET /api/admin/rag-settings` requires `admin:config:view`.
  - `PUT /api/admin/rag-settings` requires `admin:config:manage`, which only ADMIN has. SUPPORT and other users get a 404.
  - The PUT body is partial. Sending `null` resets a field to its default.
  - Every change is audited as `admin.rag_settings_updated`.
- **Use at request time.**
  - The backend reads the effective values on every request.
  - Ingest sends them as `chunking: { target_chars, overlap_chars }`.
  - Chat sends them as `retrieval: { top_k, min_similarity, max_context_chars }`.
  - rag_agent's own `CHUNK_*` / `RETRIEVAL_*` env values are used only when a request carries none.
- **Changing the chunk size.** A new chunk size affects documents uploaded or re-processed afterwards. Documents that were already indexed keep their chunks.
