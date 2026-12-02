// Shared helpers for the articles table: validation, sanitising, SQL and
// server-rendered HTML. Used by the webhook and blog functions.
//
// Not in netlify/functions/ on purpose: Netlify treats files there as
// functions. esbuild bundles this file into each function that imports it.

import sanitizeHtml from 'sanitize-html';

export const SITE_URL = 'https://peachoutdoor.com';
export const FALLBACK_IMAGE = SITE_URL + '/PeachOutdoorLogo.png';

// ─── Escaping and sanitising ──────────────────────────────────────────────

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// GrandRanker sends full article HTML from a third party. It is sanitised
// before it is stored, so the pages can output it as-is.
const ARTICLE_TAGS = [
  ...sanitizeHtml.defaults.allowedTags,
  'img', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

export function sanitizeArticleHtml(html) {
  return sanitizeHtml(String(html ?? ''), {
    allowedTags: ARTICLE_TAGS,
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel', 'title'],
      img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
  });
}

// ─── Field helpers ────────────────────────────────────────────────────────

export function parseTimestamp(value) {
  if (!value) return null;
  // Bare dates such as "January 15, 2025" are read as UTC, not server-local
  // time, so the stored day does not shift with the machine's timezone.
  const text = String(value).trim();
  const hasTime = /\d:\d/.test(text) || /(Z|[+-]\d{2}:?\d{2})$/i.test(text);
  const d = new Date(hasTime ? text : text + ' UTC');
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function toInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null;
}

export function toJsonText(value) {
  if (value === undefined || value === null || value === '') return null;
  return JSON.stringify(value);
}

export function slugify(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
}

// ─── Row building ─────────────────────────────────────────────────────────

// Builds one row from a GrandRanker article. Only the columns in the articles
// table are copied; every other payload field is ignored (for example
// author_initials and hreflang_tags). Throws on a row that cannot be stored.
export function buildArticleRow(item, now = new Date().toISOString()) {
  const externalId = String(item?.id ?? '').trim();
  if (!externalId) throw new Error('article has no id');

  const title = String(item.title ?? '').trim();
  if (!title) throw new Error('article ' + externalId + ' has no title');

  const slug = slugify(item.slug) || slugify(title);
  if (!slug) throw new Error('article ' + externalId + ' has no usable slug');

  return {
    external_id: externalId,
    title,
    slug,
    content_html: sanitizeArticleHtml(item.content_html),
    content_markdown: item.content_markdown ?? null,
    meta_title: item.meta_title ?? null,
    meta_description: item.meta_description ?? null,
    subtitle: item.subtitle ?? null,
    category: item.category ?? null,
    author_name: item.author_name ?? null,
    image_url: item.image_url ?? null,
    read_time: item.read_time ?? null,
    word_count: toInt(item.word_count),
    tags: toJsonText(item.tags),
    faqs: toJsonText(item.faqs),
    json_ld_schema: toJsonText(item.json_ld_schema),
    language_code: item.language_code ?? null,
    published_at: parseTimestamp(item.publish_date),
    updated_at: parseTimestamp(item.updated_at) || now,
  };
}

// ─── Database access (db is an object with a pg-style pool.query) ─────────

const UPSERT_SQL = `
  INSERT INTO articles (
    external_id, title, slug, content_html, content_markdown, meta_title,
    meta_description, subtitle, category, author_name, image_url, read_time,
    word_count, tags, faqs, json_ld_schema, language_code, published_at, updated_at
  ) VALUES (
    $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
    $14::json, $15::json, $16::json, $17, $18, $19
  )
  ON CONFLICT (external_id) DO UPDATE SET
    title = EXCLUDED.title,
    slug = EXCLUDED.slug,
    content_html = EXCLUDED.content_html,
    content_markdown = EXCLUDED.content_markdown,
    meta_title = EXCLUDED.meta_title,
    meta_description = EXCLUDED.meta_description,
    subtitle = EXCLUDED.subtitle,
    category = EXCLUDED.category,
    author_name = EXCLUDED.author_name,
    image_url = EXCLUDED.image_url,
    read_time = EXCLUDED.read_time,
    word_count = EXCLUDED.word_count,
    tags = EXCLUDED.tags,
    faqs = EXCLUDED.faqs,
    json_ld_schema = EXCLUDED.json_ld_schema,
    language_code = EXCLUDED.language_code,
    published_at = EXCLUDED.published_at,
    updated_at = EXCLUDED.updated_at
`;

export async function upsertArticle(db, row) {
  // slug is unique. If another article already uses this slug, add a short
  // suffix from the id rather than failing the whole delivery.
  const clash = await db.pool.query(
    'SELECT 1 FROM articles WHERE slug = $1 AND external_id <> $2 LIMIT 1',
    [row.slug, row.external_id]
  );
  if (clash.rows.length) {
    const suffix = row.external_id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
    row = { ...row, slug: row.slug + '-' + suffix };
  }

  await db.pool.query(UPSERT_SQL, [
    row.external_id, row.title, row.slug, row.content_html, row.content_markdown,
    row.meta_title, row.meta_description, row.subtitle, row.category, row.author_name,
    row.image_url, row.read_time, row.word_count, row.tags, row.faqs,
    row.json_ld_schema, row.language_code, row.published_at, row.updated_at,
  ]);
  return row.slug;
}

export async function deleteArticle(db, externalId) {
  const result = await db.pool.query('DELETE FROM articles WHERE external_id = $1', [String(externalId)]);
  return result.rowCount ?? 0;
}

export async function listArticles(db) {
  const result = await db.pool.query(`
    SELECT slug, title, meta_description, category, image_url, published_at, updated_at
    FROM articles
    ORDER BY published_at DESC NULLS LAST, updated_at DESC`);
  return result.rows;
}

export async function getArticleBySlug(db, slug) {
  const result = await db.pool.query('SELECT * FROM articles WHERE slug = $1 LIMIT 1', [slug]);
  return result.rows[0] || null;
}

export async function listSitemapRows(db) {
  const result = await db.pool.query(
    'SELECT slug, updated_at FROM articles ORDER BY updated_at DESC');
  return result.rows;
}

// ─── HTML output ──────────────────────────────────────────────────────────

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

// Serialises JSON-LD safely inside a <script> tag: "<" is escaped so the
// content cannot close the script element.
function jsonLdScript(value) {
  let obj = value;
  if (typeof obj === 'string') {
    try { obj = JSON.parse(obj); } catch { return ''; }
  }
  if (!obj || typeof obj !== 'object') return '';
  const text = JSON.stringify(obj).replace(/</g, '\\u003c');
  return '<script type="application/ld+json">' + text + '</script>';
}

export function renderPage({ title, description, canonical, ogImage, ogType = 'website', robots, jsonLd, body }) {
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>' + escapeHtml(title) + '</title>',
    description ? '<meta name="description" content="' + escapeHtml(description) + '">' : '',
    robots ? '<meta name="robots" content="' + escapeHtml(robots) + '">' : '',
    canonical ? '<link rel="canonical" href="' + escapeHtml(canonical) + '">' : '',
    '<meta property="og:title" content="' + escapeHtml(title) + '">',
    description ? '<meta property="og:description" content="' + escapeHtml(description) + '">' : '',
    '<meta property="og:type" content="' + escapeHtml(ogType) + '">',
    '<meta property="og:image" content="' + escapeHtml(ogImage || FALLBACK_IMAGE) + '">',
    canonical ? '<meta property="og:url" content="' + escapeHtml(canonical) + '">' : '',
    '<meta property="og:site_name" content="Peach Outdoor">',
    jsonLd ? jsonLdScript(jsonLd) : '',
  ].filter(Boolean).join('\n  ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  ${head}
  <style>
    body { font-family: system-ui, Arial, sans-serif; color: #222; margin: 0; background: #fafafa; }
    header, main, footer { max-width: 820px; margin: 0 auto; padding: 0 20px; }
    header { padding-top: 20px; }
    header a { color: #2a7d2e; text-decoration: none; font-weight: 600; }
    main { background: #fff; padding: 28px 32px; margin-top: 16px; border-radius: 8px; line-height: 1.6; }
    h1 { line-height: 1.2; }
    .meta { color: #666; font-size: 14px; }
    .subtitle { font-size: 18px; color: #444; }
    .post-list { list-style: none; padding: 0; }
    .post-list li { border-bottom: 1px solid #eee; padding: 16px 0; }
    .post-list a { color: #2a7d2e; font-weight: 600; font-size: 18px; text-decoration: none; }
    img { max-width: 100%; height: auto; }
    footer { padding: 20px; color: #777; font-size: 14px; }
  </style>
</head>
<body>
  <header><a href="/">Peach Outdoor</a></header>
  <main>
${body}
  </main>
  <footer>Peach Outdoor &middot; Clanton, AL</footer>
</body>
</html>
`;
}

export function renderBlogList(rows) {
  const items = rows.map(r => {
    const date = formatDate(r.published_at || r.updated_at);
    return `      <li>
        <a href="/blog/${encodeURIComponent(r.slug)}">${escapeHtml(r.title)}</a>
        <div class="meta">${escapeHtml(date)}${r.category ? ' &middot; ' + escapeHtml(r.category) : ''}</div>
        ${r.meta_description ? '<p>' + escapeHtml(r.meta_description) + '</p>' : ''}
      </li>`;
  }).join('\n');

  const body = `    <h1>Blog</h1>
    ${rows.length
      ? '<ul class="post-list">\n' + items + '\n    </ul>'
      : '<p>Articles are coming soon. In the meantime, <a href="/inventory.html">browse our inventory</a>.</p>'}`;

  return renderPage({
    title: 'Blog | Peach Outdoor',
    description: 'Articles and guides from Peach Outdoor, Clanton, AL.',
    canonical: SITE_URL + '/blog',
    body,
  });
}

export function renderArticle(row) {
  const canonical = SITE_URL + '/blog/' + encodeURIComponent(row.slug);
  const title = row.meta_title || row.title;
  const description = row.meta_description || row.subtitle || '';

  let faqBlock = '';
  let faqs = row.faqs;
  if (typeof faqs === 'string') { try { faqs = JSON.parse(faqs); } catch { faqs = null; } }
  if (Array.isArray(faqs) && faqs.length) {
    faqBlock = '\n    <section class="faqs"><h2>Frequently asked questions</h2>' +
      faqs.map(f => `<h3>${escapeHtml(f.name)}</h3><p>${escapeHtml(f.answer)}</p>`).join('') +
      '</section>';
  }

  const meta = [formatDate(row.published_at), row.author_name ? 'By ' + row.author_name : '', row.read_time || '']
    .filter(Boolean).map(escapeHtml).join(' &middot; ');

  const body = `    <article>
    <h1>${escapeHtml(row.title)}</h1>
    ${row.subtitle ? '<p class="subtitle">' + escapeHtml(row.subtitle) + '</p>' : ''}
    ${meta ? '<p class="meta">' + meta + '</p>' : ''}
    ${row.content_html || ''}${faqBlock}
    </article>`;

  return renderPage({
    title,
    description,
    canonical,
    ogImage: row.image_url || FALLBACK_IMAGE,
    ogType: 'article',
    jsonLd: row.json_ld_schema,
    body,
  });
}

export function renderNotFound() {
  return renderPage({
    title: 'Article not found | Peach Outdoor',
    robots: 'noindex',
    body: `    <h1>Article not found</h1>
    <p>That article is not here. <a href="/blog">Back to the blog</a>.</p>`,
  });
}
