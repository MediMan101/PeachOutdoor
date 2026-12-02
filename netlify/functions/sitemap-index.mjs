// GET /sitemap.xml — sitemap index. Points at the inventory/site sitemap that
// build.js writes at deploy time, and at the live blog sitemap.
//
// Served as a dynamic function so it is never swallowed by a catch-all route.
// The static sitemap.xml is no longer written by build.js (see build.js).

import { getDatabase } from '@netlify/database';
import { listSitemapRows, SITE_URL } from '../lib/articles.mjs';

export const config = { path: '/sitemap.xml' };

const XML_HEADERS = {
  'Content-Type': 'application/xml; charset=utf-8',
  'Cache-Control': 'public, max-age=300, must-revalidate',
};

export function renderSitemapIndex(blogLastmod) {
  const blog = blogLastmod
    ? `\n  <sitemap>\n    <loc>${SITE_URL}/sitemap-blog.xml</loc>\n    <lastmod>${blogLastmod}</lastmod>\n  </sitemap>`
    : `\n  <sitemap>\n    <loc>${SITE_URL}/sitemap-blog.xml</loc>\n  </sitemap>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap>
    <loc>${SITE_URL}/sitemap-site.xml</loc>
  </sitemap>${blog}
</sitemapindex>
`;
}

export async function handleSitemapIndex({ db }) {
  const rows = await listSitemapRows(db);
  const newest = rows.length ? new Date(rows[0].updated_at).toISOString() : null;
  return new Response(renderSitemapIndex(newest), { status: 200, headers: XML_HEADERS });
}

export default async () => {
  try {
    return await handleSitemapIndex({ db: getDatabase() });
  } catch (err) {
    console.error('sitemap-index failed:', err && err.message);
    // Still valid XML without the blog entry, so search engines keep the site sitemap.
    return new Response(renderSitemapIndex(null), { status: 200, headers: XML_HEADERS });
  }
};
