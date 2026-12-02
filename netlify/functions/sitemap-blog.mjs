// GET /sitemap-blog.xml — the blog page and every article, from the articles
// table on each request. Linked from /sitemap.xml.

import { getDatabase } from '@netlify/database';
import { listSitemapRows, SITE_URL } from '../lib/articles.mjs';

export const config = { path: '/sitemap-blog.xml' };

const XML_HEADERS = {
  'Content-Type': 'application/xml; charset=utf-8',
  'Cache-Control': 'public, max-age=300, must-revalidate',
};

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function renderBlogSitemap(rows) {
  const urls = [];
  const newest = rows.length ? new Date(rows[0].updated_at).toISOString() : null;
  urls.push(`  <url>\n    <loc>${SITE_URL}/blog</loc>${newest ? `\n    <lastmod>${newest}</lastmod>` : ''}\n  </url>`);
  for (const r of rows) {
    const lastmod = r.updated_at ? new Date(r.updated_at).toISOString() : null;
    urls.push(`  <url>\n    <loc>${xmlEscape(SITE_URL + '/blog/' + r.slug)}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ''}\n  </url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}

export async function handleBlogSitemap({ db }) {
  const rows = await listSitemapRows(db);
  return new Response(renderBlogSitemap(rows), { status: 200, headers: XML_HEADERS });
}

export default async () => {
  try {
    return await handleBlogSitemap({ db: getDatabase() });
  } catch (err) {
    console.error('sitemap-blog failed:', err && err.message);
    return new Response('Service unavailable', { status: 503, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' } });
  }
};
