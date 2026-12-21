#!/usr/bin/env node
/**
 * Blog build for Peach Outdoor. Runs after build.js on Netlify (see netlify.toml).
 *
 * Reads content/blog/*.json (written by the GrandRanker receiver) and writes:
 *   blog/index.html        the blog hub (/blog)
 *   blog/<slug>.html       one page per article (/blog/<slug>)
 *   sitemap-blog.xml       the hub and every article
 *   sitemap.xml            the sitemap index (points at sitemap-site.xml and sitemap-blog.xml)
 *
 * Everything under blog/ and the two sitemaps are generated, so they are not
 * committed (see .gitignore). content/blog/ and content/blog-drafts/ are the
 * source and are committed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderBlogList,
  renderArticle,
  renderBlogSitemap,
  renderSitemapIndex,
  sanitizeArticleHtml,
} from './netlify/lib/articles.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.join(ROOT, 'content', 'blog');
const OUT_DIR = path.join(ROOT, 'blog');
const BLOG_SITEMAP = path.join(ROOT, 'sitemap-blog.xml');
const SITEMAP_INDEX = path.join(ROOT, 'sitemap.xml');

// Slugs become file names, so only accept the shape slugify() produces.
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function time(value) {
  const t = Date.parse(value);
  return Number.isNaN(t) ? -Infinity : t;
}

function loadRecords() {
  if (!fs.existsSync(SRC_DIR)) return [];
  const records = [];
  const seenSlugs = new Set();

  for (const file of fs.readdirSync(SRC_DIR).filter(f => f.endsWith('.json')).sort()) {
    let row;
    try {
      row = JSON.parse(fs.readFileSync(path.join(SRC_DIR, file), 'utf8'));
    } catch {
      console.warn('[blog] skipped ' + file + ': not valid JSON');
      continue;
    }
    if (!row || !row.title || !row.slug || !SLUG_PATTERN.test(row.slug)) {
      console.warn('[blog] skipped ' + file + ': missing title or usable slug');
      continue;
    }
    if (seenSlugs.has(row.slug)) {
      // Same rule as the receiver used to apply: add a short suffix from the id.
      const suffix = String(row.external_id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
      row = { ...row, slug: row.slug + '-' + suffix };
      console.warn('[blog] ' + file + ': slug already used, renamed to ' + row.slug);
    }
    seenSlugs.add(row.slug);
    // The receiver already sanitises, but the pages output this HTML as-is, so check again.
    row = { ...row, content_html: sanitizeArticleHtml(row.content_html) };
    records.push(row);
  }

  // Newest published first, then newest updated (same order the database query used).
  records.sort((a, b) =>
    (time(b.published_at) - time(a.published_at)) || (time(b.updated_at) - time(a.updated_at)));
  return records;
}

function main() {
  const records = loadRecords();

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), renderBlogList(records));
  for (const row of records) {
    fs.writeFileSync(path.join(OUT_DIR, row.slug + '.html'), renderArticle(row));
  }

  const byUpdate = [...records].sort((a, b) => time(b.updated_at) - time(a.updated_at));
  fs.writeFileSync(BLOG_SITEMAP, renderBlogSitemap(byUpdate));
  const newest = byUpdate.length && byUpdate[0].updated_at
    ? new Date(byUpdate[0].updated_at).toISOString()
    : null;
  fs.writeFileSync(SITEMAP_INDEX, renderSitemapIndex(newest));

  console.log('[blog] Wrote ' + records.length + ' article page(s), blog/index.html, sitemap-blog.xml and sitemap.xml');
}

main();
