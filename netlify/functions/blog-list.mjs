// GET /blog — newest first list of articles, rendered on the server.

import { getDatabase } from '@netlify/database';
import { listArticles, renderBlogList } from '../lib/articles.mjs';

export const config = { path: '/blog' };

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'public, max-age=60, s-maxage=300',
};

export async function handleBlogList({ db }) {
  const rows = await listArticles(db);
  return new Response(renderBlogList(rows), { status: 200, headers: HTML_HEADERS });
}

export default async () => {
  try {
    return await handleBlogList({ db: getDatabase() });
  } catch (err) {
    console.error('blog-list failed:', err && err.message);
    return new Response('<!DOCTYPE html><title>Blog</title><p>The blog is unavailable right now.</p>',
      { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
};
