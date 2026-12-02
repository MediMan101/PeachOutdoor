// POST /api/articles-webhook — receives articles from GrandRanker.
//
// Auth: the shared secret in env var GRANDRANKER_SECRET, sent as X-API-Key
// (per the setup spec) or as Authorization: Bearer (what GrandRanker's docs
// describe). Either header must equal the secret.
//
// Events:
//   publish_articles  -> upsert every item in data.articles (keyed on id)
//   update_article    -> same as publish (added: GrandRanker sends edits this way)
//   unpublish_article -> delete the row with external_id = data.id (per spec)
//   delete_article    -> same as unpublish (added: GrandRanker's documented name)
//   anything else     -> 200, ignored (a non-2xx would count toward auto-disable)
//
// GET and HEAD return 200 with no auth (health check).

import { getDatabase } from '@netlify/database';
import { timingSafeEqual } from 'node:crypto';
import { buildArticleRow, upsertArticle, deleteArticle } from '../lib/articles.mjs';

export const config = { path: '/api/articles-webhook' };

// The spec asks for 10 MB. Netlify's synchronous function limit is 6 MB and
// rejects larger bodies before this code runs, so this is a second check only.
const MAX_BYTES = 10 * 1024 * 1024;

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function secretMatches(given, expected) {
  if (!given || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function handleWebhook(req, { db, env }) {
  if (req.method === 'GET' || req.method === 'HEAD') {
    return new Response(null, { status: 200 });
  }
  if (req.method !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  const expected = env.GRANDRANKER_SECRET;
  if (!expected) {
    console.error('GRANDRANKER_SECRET is not set; refusing all POSTs');
    return json(500, { error: 'Webhook not configured' });
  }

  const apiKey = req.headers.get('x-api-key');
  const bearer = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!secretMatches(apiKey, expected) && !secretMatches(bearer, expected)) {
    return json(401, { error: 'Unauthorized' });
  }

  const text = await req.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) {
    return json(413, { error: 'Payload too large' });
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return json(400, { error: 'Invalid JSON' });
  }

  const eventType = payload && payload.event_type;
  const data = (payload && payload.data) || {};
  const now = new Date().toISOString();

  if (eventType === 'publish_articles' || eventType === 'update_article') {
    const items = Array.isArray(data.articles)
      ? data.articles
      : (data.article ? [data.article] : []);

    let stored = 0;
    const skipped = [];
    for (const item of items) {
      let row;
      try {
        row = buildArticleRow(item, now);
      } catch (err) {
        skipped.push(err.message);
        continue;
      }
      await upsertArticle(db, row);
      stored++;
    }
    return json(200, { ok: true, event_type: eventType, stored, skipped });
  }

  if (eventType === 'unpublish_article' || eventType === 'delete_article') {
    const id = data.id ?? (data.article && data.article.id);
    if (!id) return json(400, { error: 'data.id is required' });
    const deleted = await deleteArticle(db, id);
    return json(200, { ok: true, event_type: eventType, deleted });
  }

  return json(200, { ok: true, ignored: true, event_type: eventType ?? null });
}

export default async (req) => {
  try {
    return await handleWebhook(req, { db: getDatabase(), env: process.env });
  } catch (err) {
    // Message only: never the payload or the connection string.
    console.error('articles-webhook failed:', err && err.message);
    return json(500, { error: 'Internal error' });
  }
};
