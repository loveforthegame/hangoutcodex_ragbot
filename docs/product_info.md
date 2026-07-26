# Product Info — Codex Bot

A self-hosted RAG (Retrieval-Augmented Generation) system that lets a Discord community's mods build a private knowledge base and have a bot answer member questions from it — with zero API keys ever touching the browser or the Discord bot, and a built-in feedback loop so wrong/missing answers get fixed permanently.

## What it does, in one line
Member asks a question in Discord → bot finds the closest-meaning passages in a Supabase knowledge base → GPT answers using only those passages → if nothing matches, it says so instead of guessing → a mod can correct it once and it's fixed forever.

## Architecture (3 pieces, 1 file each)
- **`codex - worker/worker.js`** — the entire backend. One Cloudflare Worker file, ~420 lines, zero dependencies, zero build step. Holds every secret (OpenAI key, Supabase key, admin secret). This is the only piece that talks to OpenAI and Supabase.
- **`codex dashboard/codex dashboard v2/dashboard.html`** — the entire admin UI. One static HTML file (~980 lines), no framework, no bundler. Runs 100% client-side; can be opened straight from disk or hosted on any static host (Netlify/Pages). Talks to the Worker only, never to OpenAI/Supabase directly.
- **Supabase (Postgres + pgvector)** — the knowledge base. Stores text chunks + their embeddings, and does the similarity search via a Postgres RPC function (`search_knowledge`). Not in this repo — provisioned separately.
- **Discord bot** — the front door that posts member questions to the Worker's `/chat` endpoint. Lives outside this repo; the Worker doesn't care what calls it as long as it hits `/chat`.

## The clever bits (what makes this good, not just "another CRUD app")

1. **Secrets never leave the server.** Dashboard and Discord bot are both "dumb" clients — they hold a Worker URL and an admin password, nothing else. Every OpenAI/Supabase call happens inside the Worker (`worker.js:72-159`). This means the dashboard.html can be a public static file with zero security risk.

2. **Semantic search, not keyword search.** Every chunk of knowledge is turned into a 1536-dimension embedding (`text-embedding-ada-002`) and compared by *meaning* via Postgres pgvector (`semanticSearch`, `worker.js:140-159`), with a similarity threshold (0.35) so unrelated content never gets pulled in. This is why the bot can answer "how do I get the trader role" even if the doc says "verified trader requirements."

3. **Grounded answers, not hallucinations.** The system prompt sent to GPT explicitly says "use ONLY this context" (`worker.js:244-250`). If semantic search returns zero matches, the prompt is rewritten on the fly to force the exact fallback line ("I don't have that info...") instead of letting the model improvise. This is the single most important trust mechanism in the whole product — it's what stops the bot from making things up in front of the whole server.

4. **Self-healing knowledge base (the "auto-learn" loop).** Every question + answer + hit/miss is logged (`question_log` table). When a mod issues `!correct` in Discord (or clicks "+ Add to KB" in the dashboard on any unanswered question), the correction is stored as a normal KB document (`handleIngestCorrection`, `worker.js:301-312`). Next time anyone asks something similar, semantic search finds the correction like any other doc. The bot never forgets a fix — the KB is a living, growing thing, not a static FAQ someone has to remember to update.

5. **Overlapping chunking so answers don't get cut mid-sentence.** Long text is split into ~400-word chunks with a 60-word overlap (`chunkText`, `worker.js:56-66`) — cheap but effective: a sentence that straddles a chunk boundary still appears whole in at least one chunk.

6. **Three ways to add knowledge, one path underneath.** Paste text, drop a PDF, or paste a published Notion link — all three funnel into the same `ingestText()` pipeline (`worker.js:172-188`). PDF text extraction happens entirely in the browser via PDF.js before it's sent to the Worker (`dashboard.html:684-702`) — the Worker never touches binary PDF data, keeping it simple and fast. Notion pages are fetched server-side and stripped of HTML tags with a handful of regexes (`fetchNotionPageText`, `worker.js:192-220`) — no scraping library needed.

7. **One doc, many chunks, presented as one row.** The KB is stored as many small chunks per document, but `handleGetKB` (`worker.js:315-338`) groups them back by title before sending to the dashboard, so mods manage "documents" (Trading Rules, Server Guide, etc.) even though the underlying storage and search unit is the chunk.

8. **Dashboard is a control room, not just a form.** Single HTML file gives: live stats (docs indexed / answered / needs attention), an unanswered-questions inbox with one-click "add to KB," a searchable/filterable KB list with delete, an editable system prompt with a live preview of exactly what GPT will receive, and a live chat tester that hits the same `/chat` endpoint Discord uses — so a mod can verify a fix works before members ever see it. Fully responsive (desktop sidebar collapses to a mobile bottom nav under 768px).

9. **Deliberately boring tech choices.** No frontend framework, no backend framework, no ORM, no build pipeline. A Cloudflare Worker and a static HTML file are both free-tier-friendly, deploy in seconds, and have almost nothing to break. This is the whole product philosophy: the interesting part is the RAG pipeline and the learning loop, not the plumbing around it.

## Data flow summary
```
Discord msg ──▶ POST /chat ──▶ embed question ──▶ pgvector similarity search (Supabase)
                                   │                          │
                                   └──────────── matches ─────┘
                                             ▼
                       build grounded prompt (context OR forced fallback)
                                             ▼
                              GPT-4o-mini generates answer
                                             ▼
                         log question+answer to question_log
                                             ▼
                                 reply back to Discord
```

## Models used
- `text-embedding-ada-002` for all embeddings (questions + KB chunks) — must stay the same model everywhere, since embeddings from different models aren't comparable.
- `gpt-4o-mini` for answer generation — chosen for cost (~20x cheaper than gpt-4o) since FAQ-style answers don't need frontier reasoning.

## Security model
- All write/read-admin endpoints (`/ingest/*`, `/kb`, `/questions`, `/settings`) require an `X-Admin-Secret` header checked against `env.ADMIN_SECRET`.
- `/chat` is the only public endpoint — Discord bot calls it with no auth, by design.
- CORS is locked to `ALLOWED_ORIGIN` env var (defaults to `*` if unset).
- All three secrets (OpenAI key, Supabase key, admin secret) live only in Cloudflare env vars, marked as encrypted Secrets — never in any file in this repo.
