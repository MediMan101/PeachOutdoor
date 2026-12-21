// POST /api/articles-webhook — receives articles from GrandRanker.
//
// Articles are committed to the repo as JSON, not stored in a database.
// build-blog.mjs turns those files into pages at deploy time.
//
// Auth: the shared secret in env var GRANDRANKER_SECRET, sent as X-API-Key
// (per the setup spec) or as Authorization: Bearer (what GrandRanker's docs
// describe). Either header must equal the secret.
//
// Env vars:
//   GRANDRANKER_SECRET  shared secret (required)
//   GITHUB_TOKEN        fine-grained token, this repo only, Contents read/write (required)
//   GITHUB_REPO         default MediMan101/PeachOutdoor
//   GITHUB_BRANCH       default main
//   BLOG_MODE           "live" publishes to content/blog/. Anything else (default)
//                       is "hold": files go to content/blog-drafts/ and are not built.
//
// Events:
//   publish_articles  -> write every item in data.articles (keyed on id)
//   update_article    -> same as publish (GrandRanker sends edits this way)
//   unpublish_article -> delete the article's file (per spec)
//   delete_article    -> same as unpublish (GrandRanker's documented name)
//   anything else     -> 200, ignored (a non-2xx would count toward auto-disable)
//
// Each event is one commit. A GitHub failure returns 500 so GrandRanker retries.
//
// GET and HEAD return 200 with no auth (health check).

import { timingSafeEqual } from 'node:crypto';
import { buildArticleRow } from '../lib/articles.mjs';
import { commitFiles } from '../lib/github-commit.mjs';

export const config = { path: '/api/articles-webhook' };

// The spec asks for 10 MB. Netlify's synchronous function limit is 6 MB and
// rejects larger bodies before this code runs, so this is a second check only.
const MAX_BYTES = 10 * 1024 * 1024;

const LIVE_DIR = 'content/blog';
const DRAFT_DIR = 'content/blog-drafts';
// External ids become file names, so only allow characters that are safe in a path.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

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

function dirFor(env) {
  return env.BLOG_MODE === 'live' ? LIVE_DIR : DRAFT_DIR;
}

function commitOptions(env) {
  return {
    token: env.GITHUB_TOKEN,
    repo: env.GITHUB_REPO || 'MediMan101/PeachOutdoor',
    branch: env.GITHUB_BRANCH || 'main',
  };
}

export async function handleWebhook(req, { env, fetchImpl = fetch }) {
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

    const dir = dirFor(env);
    const writes = [];
    const slugs = [];
    const skipped = [];
    for (const item of items) {
      let row;
      try {
        row = buildArticleRow(item, now);
      } catch (err) {
        skipped.push(err.message);
        continue;
      }
      if (!ID_PATTERN.test(row.external_id)) {
        skipped.push('article id is not usable as a file name');
        continue;
      }
      writes.push({ path: `${dir}/${row.external_id}.json`, content: JSON.stringify(row, null, 2) + '\n' });
      slugs.push(row.slug);
    }

    if (writes.length) {
      const verb = eventType === 'update_article' ? 'update' : 'publish';
      const result = await commitFiles({
        ...commitOptions(env),
        message: `blog: ${verb} ${slugs.join(', ')}`.slice(0, 200),
        writes,
      }, fetchImpl);
      return json(200, { ok: true, event_type: eventType, stored: writes.length, skipped, commit: result && result.commit });
    }
    return json(200, { ok: true, event_type: eventType, stored: 0, skipped });
  }

  if (eventType === 'unpublish_article' || eventType === 'delete_article') {
    const id = data.id ?? (data.article && data.article.id);
    if (!id) return json(400, { error: 'data.id is required' });
    const key = String(id).trim();
    if (!ID_PATTERN.test(key)) return json(400, { error: 'data.id is not usable' });

    // Remove the article from both folders, so switching modes cannot leave a stale copy.
    const deletes = [`${LIVE_DIR}/${key}.json`, `${DRAFT_DIR}/${key}.json`];
    const result = await commitFiles({
      ...commitOptions(env),
      message: `blog: remove ${key}`,
      deletes,
    }, fetchImpl);
    const deleted = result ? result.deleted.length : 0;
    return json(200, { ok: true, event_type: eventType, deleted, commit: result && result.commit });
  }

  return json(200, { ok: true, ignored: true, event_type: eventType ?? null });
}

export default async (req) => {
  try {
    return await handleWebhook(req, { env: process.env });
  } catch (err) {
    // Message only: never the payload or the token.
    console.error('articles-webhook failed:', err && err.message);
    return json(500, { error: 'Internal error' });
  }
};
