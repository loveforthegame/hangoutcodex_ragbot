# PM Translations — Codex Bot

Plain-language explanation of what the tech does. No jargon dumps.

## What the whole thing is
A Discord bot that answers your community's questions from a knowledge base you control, and gets smarter every time a mod corrects it.

## The pipeline (question to answer)
1. A member asks a question in Discord.
2. The question is turned into a list of numbers that captures its meaning (an "embedding").
3. The bot compares those numbers against everything in the knowledge base and pulls the closest matches (semantic search — matches by meaning, not exact words).
4. Those matching passages are pasted into the instructions given to the AI.
5. The AI writes an answer using only those passages. If nothing matches, it says "I don't have that info" instead of guessing.

## The learning loop (why it gets smarter)
- Every question is logged as answered or not answered.
- When the bot doesn't know something, a mod types `!correct` with the right answer in Discord (or adds it from the dashboard).
- That correction is saved into the knowledge base like any other document.
- Next time anyone asks that question, the bot finds the correction and answers it. It never forgets a fix.

## The pieces and what each does
- Cloudflare Worker (`worker.js`): the backend brain. Handles every request, holds all the secret keys, talks to the AI and the database. Nothing sensitive ever lives in the browser.
- Supabase (with pgvector): the knowledge base. Stores each passage plus its "meaning numbers," and does the by-meaning search.
- OpenAI: two jobs — turn text into meaning-numbers (`text-embedding-ada-002`), and write the final answer (`gpt-4o-mini`).
- Dashboard (`dashboard.html`): the control panel. Add knowledge (paste text, upload a PDF, or pull a Notion page), see what's indexed, review the question log, tweak the bot's personality, and test it live.
- Discord bot (described in the worker docs, not in this repo): the front door. Posts member questions to the backend and replies with the answer.

## How knowledge gets in
- Text: paste it, it's split into ~400-word overlapping chunks, each chunk embedded and stored.
- PDF: the text is pulled out in your browser, then sent through the same text path.
- Notion: a published Notion page is fetched, stripped to plain text, then chunked and stored.

## The brag video (this run)
A ~21-second launch video built with HyperFrames: shows the bot answering in Discord, the five-step pipeline, the red-to-green "it just learned" moment, the dashboard, and the outro. Files in `brag-output-2026-07-23-113429/`.
