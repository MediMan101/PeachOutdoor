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

// Same menu as the site's pages, so the blog reads as part of the site.
// Keep in step with the menu in index.html when items change.
const MENU = [
  ['Home', '/'],
  ['Inventory', '/inventory.html'],
  ['Lineup', '/lineup.html'],
  ['Packages', '/packages.html'],
  ['Financing', '/financing.html'],
  ['Contact', '/contact.html'],
  ['About Us', '/about.html'],
  ['Reviews', '/reviews.html'],
  ['Blog', '/blog'],
];

function navHtml(active) {
  const links = MENU.map(([label, href]) =>
    `<li><a href="${href}"${label === active ? ' class="active" aria-current="page"' : ''}>${label}</a></li>`
  ).join('');
  return `<nav class="site-nav" aria-label="Main"><ul class="nav-links">${links}</ul></nav>`;
}

function footerHtml() {
  return `<footer class="site-footer">
    <div class="footer-content">
      <div class="footer-section">
        <h4>Peach Outdoor</h4>
        <p>Your trusted partner for tractors, implements, zero-turns, mowers and trailers in Central Alabama.</p>
      </div>
      <div class="footer-section">
        <h4>Quick Links</h4>
        <a href="/inventory.html">View Inventory</a>
        <a href="/packages.html">Packages</a>
        <a href="/financing.html">Apply for Financing</a>
        <a href="/contact.html">Contact Us</a>
        <a href="/blog">Blog</a>
      </div>
    </div>
    <div class="footer-bottom">&copy; Peach Outdoor &middot; Clanton, AL</div>
  </footer>`;
}

const SITE_CSS = `
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, sans-serif; margin: 0; background: #fff; color: #222; line-height: 1.6; }
  .site-header { background: #fff; padding: 14px 40px; border-bottom: 1px solid #eee; display: flex; align-items: center; }
  .logo { display: flex; align-items: center; text-decoration: none; }
  .logo img { height: 80px; width: auto; }
  .site-nav { background: rgba(20, 20, 20, 0.92); }
  .nav-links { display: flex; flex-wrap: wrap; justify-content: center; list-style: none; margin: 0; padding: 0; }
  .nav-links a { color: #fff; text-decoration: none; font-size: 0.95em; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; padding: 14px 20px; display: block; }
  .nav-links a:hover { background: #FFDAB9; color: #333; }
  .nav-links a.active { background: #ff6b35; color: #fff; }
  .page { max-width: 1000px; margin: 0 auto; padding: 40px 24px 56px; }
  .page h1 { font-size: 2.1em; line-height: 1.2; color: #1a1a1a; margin: 0 0 8px; }
  .page h1::after { content: ""; display: block; width: 56px; height: 4px; background: #ff6b35; margin-top: 12px; border-radius: 2px; }
  .page h2 { color: #1a1a1a; margin-top: 1.6em; }
  .page h3 { color: #1a1a1a; }
  .page a { color: #e85d2a; }
  .meta { color: #777; font-size: 0.95em; margin: 12px 0 0; }
  .subtitle { font-size: 1.15em; color: #444; margin: 10px 0 0; }
  .lede { color: #555; font-size: 1.05em; }
  .post-list { list-style: none; padding: 0; margin: 28px 0 0; display: grid; gap: 18px; }
  .post-list li { background: #fff; border: 1px solid #eee; border-left: 5px solid #ff6b35; border-radius: 8px; padding: 20px 24px; box-shadow: 0 1px 3px rgba(0,0,0,0.04); transition: box-shadow 0.2s; }
  .post-list li:hover { box-shadow: 0 6px 18px rgba(0,0,0,0.08); }
  .post-list a.post-title { color: #1a1a1a; font-weight: 700; font-size: 1.25em; text-decoration: none; }
  .post-list a.post-title:hover { color: #e85d2a; }
  .post-list p { margin: 8px 0 0; color: #444; }
  .empty { background: #fff7f2; border: 1px solid #ffd9c7; border-radius: 8px; padding: 20px 24px; margin-top: 28px; }
  .hero-image { width: 100%; height: auto; border-radius: 10px; margin: 20px 0 8px; }
  .article-body { font-size: 1.05em; }
  .article-body img { max-width: 100%; height: auto; border-radius: 6px; }
  .faqs { margin-top: 36px; border-top: 3px solid #ff6b35; padding-top: 8px; }
  .site-footer { background: #1a1a1a; color: #fff; padding: 56px 40px 28px; }
  .footer-content { max-width: 1000px; margin: 0 auto; display: grid; grid-template-columns: 2fr 1fr; gap: 40px; margin-bottom: 32px; }
  .footer-section h4 { font-size: 1.2em; margin: 0 0 16px; color: #ff6b35; }
  .footer-section p, .footer-section a { color: #ccc; text-decoration: none; line-height: 2; display: block; }
  .footer-section a:hover { color: #ff6b35; }
  .footer-bottom { text-align: center; padding-top: 24px; border-top: 1px solid #333; color: #999; font-size: 0.9em; }
  @media (max-width: 700px) {
    .site-header { padding: 10px 16px; }
    .logo img { height: 60px; }
    .nav-links a { padding: 12px 12px; font-size: 0.85em; }
    .footer-content { grid-template-columns: 1fr; }
    .page { padding: 28px 18px 40px; }
  }
`;

export function renderPage({ title, description, canonical, ogImage, ogType = 'website', robots, jsonLd, body }) {
  const head = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<script async src="https://www.googletagmanager.com/gtag/js?id=G-JXXW7SXKZT"></script>',
    '<script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag(\'js\', new Date()); gtag(\'config\', \'G-JXXW7SXKZT\');</script>',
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
  <style>${SITE_CSS}</style>
</head>
<body>
  <header class="site-header"><a class="logo" href="/"><img src="/PeachOutdoorLogo.png" alt="Peach Outdoor" height="80"></a></header>
  ${navHtml('Blog')}
  <main class="page">
${body}
  </main>
  ${footerHtml()}
</body>
</html>
`;
}

export function renderBlogList(rows) {
  const items = rows.map(r => {
    const date = formatDate(r.published_at || r.updated_at);
    return `      <li>
        <a class="post-title" href="/blog/${encodeURIComponent(r.slug)}">${escapeHtml(r.title)}</a>
        <div class="meta">${escapeHtml(date)}${r.category ? ' &middot; ' + escapeHtml(r.category) : ''}</div>
        ${r.meta_description ? '<p>' + escapeHtml(r.meta_description) + '</p>' : ''}
      </li>`;
  }).join('\n');

  const body = `    <h1>Blog</h1>
    <p class="lede">Buying guides and tips for tractors, mowers and equipment from Peach Outdoor in Clanton, Alabama.</p>
    ${rows.length
      ? '<ul class="post-list">\n' + items + '\n    </ul>'
      : '<div class="empty"><p>Articles are coming soon. In the meantime, <a href="/inventory.html">browse our inventory</a>.</p></div>'}`;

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

  const hero = row.image_url
    ? `<img class="hero-image" src="${escapeHtml(row.image_url)}" alt="${escapeHtml(row.title)}">`
    : '';

  const body = `    <article>
    <h1>${escapeHtml(row.title)}</h1>
    ${row.subtitle ? '<p class="subtitle">' + escapeHtml(row.subtitle) + '</p>' : ''}
    ${meta ? '<p class="meta">' + meta + '</p>' : ''}
    ${hero}
    <div class="article-body">${row.content_html || ''}</div>${faqBlock}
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
