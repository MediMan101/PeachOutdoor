// GET /blog/:slug — one article, rendered on the server with its SEO tags.
// Unknown slugs return a real HTTP 404.

import { getDatabase } from '@netlify/database';
import { getArticleBySlug, renderArticle, renderNotFound } from '../lib/articles.mjs';

export const config = { path: '/blog/:slug' };

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function html(status, body, cache) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': cache,
    },
  });
}

export async function handleArticle(slug, { db }) {
  if (!slug || !SLUG_PATTERN.test(slug)) {
    return html(404, renderNotFound(), 'public, max-age=300');
  }
  const row = await getArticleBySlug(db, slug);
  if (!row) {
    return html(404, renderNotFound(), 'public, max-age=300');
  }
  return html(200, renderArticle(row), 'public, max-age=60, s-maxage=300');
}

export default async (req, context) => {
  try {
    return await handleArticle(context.params && context.params.slug, { db: getDatabase() });
  } catch (err) {
    console.error('blog-article failed:', err && err.message);
    return html(500, '<!DOCTYPE html><title>Blog</title><p>The blog is unavailable right now.</p>', 'no-store');
  }
};
