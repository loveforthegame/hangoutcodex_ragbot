/**
 * CODEX BOT — Cloudflare Worker (worker.js)
 *
 * All backend logic lives here. No API keys in the frontend ever.
 *
 * ENDPOINTS:
 *   POST /chat               Ask a question, get an AI answer
 *   POST /ingest/text        Add plain text to the knowledge base
 *   POST /ingest/notion      Fetch a public Notion page and index it
 *   POST /ingest/correction  Save a mod correction to the KB (auto-learn)
 *   GET  /kb                 List all documents in the knowledge base
 *   DELETE /kb/:title        Delete all chunks for a document by title
 *   GET  /questions          Get last 50 questions from the log
 *   GET  /settings           Get current bot settings (name, system prompt)
 *   POST /settings           Update bot settings
 *
 * NOTE ON PDF:
 *   PDFs are processed client-side in the dashboard using PDF.js.
 *   The dashboard extracts the text and sends it to /ingest/text.
 *   No PDF logic needed here.
 *
 * SECURITY:
 *   All write endpoints require X-Admin-Secret header.
 *   /chat is public (Discord bot calls it without a secret).
 *   API keys are only in Cloudflare environment variables — never in code.
 */

// ─── CORS + RESPONSE HELPERS ──────────────────────────────────────────────────

function getCorsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
  };
}

function respond(data, status = 200, env = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...getCorsHeaders(env),
    },
  });
}

function isAdmin(request, env) {
  return request.headers.get('X-Admin-Secret') === env.ADMIN_SECRET;
}

// ─── TEXT CHUNKING ────────────────────────────────────────────────────────────

// Splits a long text into overlapping ~400-word chunks
// Overlap ensures a sentence at a chunk boundary isn't lost
function chunkText(text, wordsPerChunk = 400, overlapWords = 60) {
  const words = text.split(/\s+/).filter(w => w.length > 0);
  const chunks = [];
  let i = 0;
  while (i < words.length) {
    const chunk = words.slice(i, i + wordsPerChunk).join(' ').trim();
    if (chunk.length > 80) chunks.push(chunk); // skip tiny chunks
    i += wordsPerChunk - overlapWords;
  }
  return chunks;
}

// ─── OPENAI HELPERS ───────────────────────────────────────────────────────────

// Converts text into a 1536-number vector (embedding)
// Similar texts produce similar vectors — this is how semantic search works
async function getEmbedding(text, apiKey) {
  const res = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'text-embedding-ada-002',
      input: text.slice(0, 8000), // ada-002 max is 8191 tokens
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`OpenAI embedding error: ${err}`);
  }
  const data = await res.json();
  return data.data[0].embedding; // array of 1536 floats
}

// Generates an answer using GPT-4o-mini
// Using mini by default — 20x cheaper than gpt-4o, accurate enough for FAQ
async function generateAnswer(messages, apiKey) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini',     // swap to 'gpt-4o' here if you want higher quality
      max_tokens: 600,
      temperature: 0.3,         // lower = more factual, less creative
      messages,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`OpenAI chat error: ${err}`);
  }
  const data = await res.json();
  return data.choices[0].message.content;
}

// ─── SUPABASE HELPERS ─────────────────────────────────────────────────────────

async function supabaseRequest(env, path, method = 'GET', body = null) {
  const headers = {
    'Content-Type': 'application/json',
    'apikey': env.SUPABASE_KEY,
    'Authorization': `Bearer ${env.SUPABASE_KEY}`,
  };
  if (method === 'POST') headers['Prefer'] = 'return=minimal';
  if (method === 'DELETE') headers['Prefer'] = 'return=minimal';

  const opts = { method, headers };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(`${env.SUPABASE_URL}/rest/v1${path}`, opts);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Supabase error on ${path}: ${err}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Calls the search_knowledge Postgres function via Supabase RPC
async function semanticSearch(env, queryEmbedding) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/search_knowledge`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apikey': env.SUPABASE_KEY,
      'Authorization': `Bearer ${env.SUPABASE_KEY}`,
    },
    body: JSON.stringify({
      query_embedding: queryEmbedding,
      match_count: 5,
      similarity_threshold: 0.35,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Semantic search failed: ${err}`);
  }
  return res.json(); // array of matching chunks with similarity scores
}

// Loads all bot settings as a key-value object
async function getSettings(env) {
  const rows = await supabaseRequest(env, '/bot_settings?select=key,value');
  const settings = {};
  for (const row of rows || []) settings[row.key] = row.value;
  return settings;
}

// ─── INGEST HELPER ────────────────────────────────────────────────────────────

// Chunks text, embeds each chunk, saves to Supabase
async function ingestText(env, title, content, source = 'manual') {
  const chunks = chunkText(content);
  if (chunks.length === 0) throw new Error('Text is too short to index');

  let saved = 0;
  for (const chunk of chunks) {
    const embedding = await getEmbedding(chunk, env.OPENAI_API_KEY);
    await supabaseRequest(env, '/knowledge_chunks', 'POST', {
      doc_title: title,
      doc_source: source,
      content: chunk,
      embedding,
    });
    saved++;
  }
  return saved;
}

// ─── NOTION FETCH ─────────────────────────────────────────────────────────────

async function fetchNotionPageText(url) {
  // Only works for pages published to web via Notion's Share → Publish feature
  const cleanUrl = url.split('?')[0];
  const res = await fetch(cleanUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; CodexBot/1.0)',
    },
  });
  if (!res.ok) throw new Error(`Could not fetch Notion page (status ${res.status}). Make sure it's published to web.`);

  const html = await res.text();
  // Strip scripts, styles, and HTML tags
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (text.length < 200) {
    throw new Error('Very little text found on this Notion page. Make sure it\'s published to web and has readable content.');
  }
  return text;
}

// ─── ROUTE HANDLERS ───────────────────────────────────────────────────────────

// POST /chat
async function handleChat(req, env) {
  const body = await req.json();
  const { question, history = [], discord_user_id, discord_channel } = body;

  if (!question?.trim()) return respond({ error: 'question is required' }, 400, env);

  // Step 1: embed the question
  const questionEmbedding = await getEmbedding(question, env.OPENAI_API_KEY);

  // Step 2: find relevant chunks from KB
  const matches = await semanticSearch(env, questionEmbedding);
  const hasContext = matches && matches.length > 0;

  // Step 3: load system prompt from settings
  const settings = await getSettings(env);
  const systemPrompt = settings.system_prompt || 'You are a helpful community assistant.';
  const unknownReply = settings.unknown_reply || "I don't have that info — ask in #support.";

  // Step 4: build messages array for GPT
  const contextBlock = hasContext
    ? `\n\nKNOWLEDGE BASE (use ONLY this to answer):\n${matches.map((m, i) => `[${i + 1}] From "${m.doc_title}":\n${m.content}`).join('\n\n')}`
    : '';

  const fullSystemPrompt = hasContext
    ? systemPrompt + contextBlock
    : `${systemPrompt}\n\nThere is nothing in the knowledge base about this question. Respond with exactly: "${unknownReply}"`;

  const messages = [
    { role: 'system', content: fullSystemPrompt },
    ...history.slice(-6), // last 3 turns for context
    { role: 'user', content: question },
  ];

  // Step 5: generate answer
  const answer = await generateAnswer(messages, env.OPENAI_API_KEY);

  // Step 6: log the question (non-blocking — don't fail if logging fails)
  try {
    await supabaseRequest(env, '/question_log', 'POST', {
      question: question.slice(0, 1000),
      answer: answer.slice(0, 2000),
      was_answered: hasContext,
      discord_user_id: discord_user_id || null,
      discord_channel: discord_channel || null,
    });
  } catch (_) { /* logging failure should never break the answer */ }

  return respond({
    answer,
    sources: hasContext ? [...new Set(matches.map(m => m.doc_title))] : [],
    was_answered: hasContext,
  }, 200, env);
}

// POST /ingest/text
async function handleIngestText(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const { title, content } = await req.json();
  if (!title?.trim() || !content?.trim()) return respond({ error: 'title and content are required' }, 400, env);

  const saved = await ingestText(env, title.trim(), content.trim(), 'manual');
  return respond({ ok: true, chunks_saved: saved }, 200, env);
}

// POST /ingest/notion
async function handleIngestNotion(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const { title, notion_url } = await req.json();
  if (!title?.trim() || !notion_url?.trim()) return respond({ error: 'title and notion_url are required' }, 400, env);

  const text = await fetchNotionPageText(notion_url.trim());
  const saved = await ingestText(env, title.trim(), text, 'notion');
  return respond({ ok: true, chunks_saved: saved }, 200, env);
}

// POST /ingest/correction  (called by Discord bot when mod uses !correct)
async function handleIngestCorrection(req, env) {
  // Corrections use the bot's own internal secret — not the admin secret
  // Both are the same ADMIN_SECRET in practice
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const { question, correction } = await req.json();
  if (!question?.trim() || !correction?.trim()) return respond({ error: 'question and correction are required' }, 400, env);

  // Store as a KB chunk so next time the same question is asked, this answer appears
  const content = `Q: ${question}\nA: ${correction}`;
  const saved = await ingestText(env, `Mod Correction — ${new Date().toLocaleDateString()}`, content, 'correction');
  return respond({ ok: true, chunks_saved: saved }, 200, env);
}

// GET /kb
async function handleGetKB(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);

  const rows = await supabaseRequest(
    env,
    '/knowledge_chunks?select=id,doc_title,doc_source,created_at&order=created_at.desc'
  );

  // Group by doc_title so the dashboard shows one row per document
  const grouped = {};
  for (const row of rows || []) {
    if (!grouped[row.doc_title]) {
      grouped[row.doc_title] = {
        doc_title: row.doc_title,
        doc_source: row.doc_source,
        chunk_count: 0,
        created_at: row.created_at,
      };
    }
    grouped[row.doc_title].chunk_count++;
  }

  return respond(Object.values(grouped), 200, env);
}

// DELETE /kb/:title  — deletes all chunks for a document
async function handleDeleteDoc(req, env, encodedTitle) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const title = decodeURIComponent(encodedTitle);
  await supabaseRequest(
    env,
    `/knowledge_chunks?doc_title=eq.${encodeURIComponent(title)}`,
    'DELETE'
  );
  return respond({ ok: true, deleted: title }, 200, env);
}

// GET /questions
async function handleGetQuestions(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const rows = await supabaseRequest(
    env,
    '/question_log?select=*&order=created_at.desc&limit=50'
  );
  return respond(rows || [], 200, env);
}

// GET /settings
async function handleGetSettings(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const settings = await getSettings(env);
  return respond(settings, 200, env);
}

// POST /settings
async function handleSaveSettings(req, env) {
  if (!isAdmin(req, env)) return respond({ error: 'Unauthorized' }, 401, env);
  const updates = await req.json(); // { bot_name: '...', system_prompt: '...' }

  for (const [key, value] of Object.entries(updates)) {
    if (typeof value !== 'string') continue;
    // Upsert: update if exists, insert if not
    await fetch(`${env.SUPABASE_URL}/rest/v1/bot_settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': env.SUPABASE_KEY,
        'Authorization': `Bearer ${env.SUPABASE_KEY}`,
        'Prefer': 'resolution=merge-duplicates',
        'on_conflict': 'key',
      },
      body: JSON.stringify({ key, value, updated_at: new Date().toISOString() }),
    });
  }

  return respond({ ok: true }, 200, env);
}

// ─── MAIN ROUTER ──────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    // Handle CORS preflight requests from the dashboard
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(env) });
    }

    try {
      if (path === '/chat'                  && request.method === 'POST')   return handleChat(request, env);
      if (path === '/ingest/text'           && request.method === 'POST')   return handleIngestText(request, env);
      if (path === '/ingest/notion'         && request.method === 'POST')   return handleIngestNotion(request, env);
      if (path === '/ingest/correction'     && request.method === 'POST')   return handleIngestCorrection(request, env);
      if (path === '/kb'                    && request.method === 'GET')    return handleGetKB(request, env);
      if (path.startsWith('/kb/')           && request.method === 'DELETE') return handleDeleteDoc(request, env, path.slice(4));
      if (path === '/questions'             && request.method === 'GET')    return handleGetQuestions(request, env);
      if (path === '/settings'              && request.method === 'GET')    return handleGetSettings(request, env);
      if (path === '/settings'              && request.method === 'POST')   return handleSaveSettings(request, env);

      return respond({ error: 'Not found' }, 404, env);
    } catch (err) {
      console.error('Worker error:', err.stack || err.message);
      return respond({ error: err.message || 'Something went wrong' }, 500, env);
    }
  },
};
