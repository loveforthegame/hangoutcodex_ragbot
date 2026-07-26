# Codex Bot — RAG knowledge base for a Discord community

Mods build a private knowledge base. The bot answers member questions from it, and says "I don't know" instead of guessing. A mod can correct a wrong answer once and it's fixed forever.

Member asks in Discord → the Worker embeds the question → pgvector finds the closest-meaning passages in Supabase → GPT answers using only those passages → the question and answer get logged.

## Demo

https://gist.github.com/user-attachments/assets/65ba95a3-e909-4180-a25f-7298a1d00811

## Why it's built this way

- **Semantic search, not keyword search.** Questions and knowledge-base entries are compared by meaning (embeddings + pgvector), so a member asking "how do I get the trader role" still matches a doc titled "verified trader requirements."
- **Refusing to answer is a feature.** If nothing in the knowledge base clears a similarity bar, the bot says it doesn't know instead of letting the model improvise — that's what makes members trust it.
- **The correction loop is the actual product.** A mod's one-time correction is stored as just another knowledge-base entry, so the next similar question finds it like anything else. No separate "override" system to maintain.
- **Deliberately boring infrastructure.** A single Cloudflare Worker file and a single static HTML dashboard — no framework, no build step, no server to patch. Free-tier-friendly and almost nothing to break, so the interesting part stays the RAG pipeline and the learning loop, not the plumbing.

## Layout

```
worker/          Cloudflare Worker — the entire backend, one file, no dependencies
  worker.js
  wrangler.toml
dashboard/       Admin UI — one static HTML file, no build step
  index.html
  legacy/dashboard-v1.html    earlier version, kept for reference
docs/            Product notes, PM translations, build log
```

Two pieces live outside this repo: the Supabase project (Postgres + pgvector) and the Discord bot that posts to `/chat`.

## Secrets

Nothing in this repo holds a key. All four values are set in the Cloudflare dashboard under Workers & Pages → codex-bot-worker → Settings → Variables:

| Variable | Notes |
| --- | --- |
| `OPENAI_API_KEY` | mark as Secret |
| `SUPABASE_URL` | plain text |
| `SUPABASE_KEY` | anon/public key, mark as Secret |
| `ADMIN_SECRET` | any long random string you make up, mark as Secret |
| `ALLOWED_ORIGIN` | where the dashboard is hosted; defaults to `*` if unset |

The dashboard holds only the Worker URL and the admin secret, both in `localStorage` on the mod's own machine.

## Deploy

**Worker**

```bash
cd worker
npx wrangler deploy
```

**Dashboard** — open `dashboard/index.html` straight from disk, or drop it on any static host (Netlify, Cloudflare Pages). On first load it asks for the Worker URL and your `ADMIN_SECRET`. PDF text extraction uses PDF.js from cdnjs, so PDF upload needs an internet connection.

## Endpoints

| Method | Path | Auth |
| --- | --- | --- |
| POST | `/chat` | public — the Discord bot calls this |
| POST | `/ingest/text` | `X-Admin-Secret` |
| POST | `/ingest/notion` | `X-Admin-Secret` |
| POST | `/ingest/correction` | `X-Admin-Secret` |
| GET | `/kb` | `X-Admin-Secret` |
| DELETE | `/kb/:title` | `X-Admin-Secret` |
| GET | `/questions` | `X-Admin-Secret` |
| GET / POST | `/settings` | `X-Admin-Secret` |

## What the Worker expects in Supabase

Inferred from the code — the schema itself is not in this repo.

- `knowledge_chunks` — `doc_title`, `doc_source`, `content`, `embedding` (1536 dims, matching `text-embedding-ada-002`), `created_at`
- `question_log` — `question`, `answer`, `was_answered`, `discord_user_id`, `discord_channel`, `created_at`
- `bot_settings` — `key`, `value`, `updated_at`, unique on `key` (the Worker upserts with `on_conflict=key`)
- RPC function `search_knowledge(query_embedding, match_count, similarity_threshold)` returning rows with `doc_title`, `content`, and a similarity score

## Models

`text-embedding-ada-002` for every embedding — questions and KB chunks must use the same model or the vectors aren't comparable. `gpt-4o-mini` for answers.
