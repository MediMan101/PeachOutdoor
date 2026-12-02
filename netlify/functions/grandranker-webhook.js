// TRIAL receiver for GrandRanker webhooks (Phase 0).
//
// CAPTURE ONLY. This function verifies the Bearer token, logs the payload to
// the Netlify function log so we can see the real format, and returns 200.
// It stores nothing in the repo and publishes nothing to the site.
// Replace it with the real receiver (see docs/grandranker-blog-integration.md)
// once the payload format and event names are confirmed.
//
// Environment variable required: GRANDRANKER_WEBHOOK_TOKEN
// (the Access Token shown when the webhook is created in GrandRanker).

const crypto = require('crypto');

const MAX_BODY_BYTES = 1000000; // 1 MB

function json(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

function bearerMatches(headerValue, expected) {
  const m = /^Bearer\s+(.+)$/i.exec(headerValue || '');
  if (!m) return false;
  const given = Buffer.from(m[1].trim());
  const want = Buffer.from(expected);
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return json(405, { error: 'Method not allowed' });
  }

  const expected = process.env.GRANDRANKER_WEBHOOK_TOKEN;
  if (!expected) {
    console.error('GRANDRANKER_WEBHOOK_TOKEN is not set; refusing all requests');
    return json(500, { error: 'Webhook not configured' });
  }

  const headers = event.headers || {};
  const auth = headers.authorization || headers.Authorization;
  if (!bearerMatches(auth, expected)) {
    return json(401, { error: 'Unauthorized' });
  }

  const rawBody = event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event.body || '');

  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    return json(413, { error: 'Payload too large' });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch (err) {
    return json(400, { error: 'Invalid JSON' });
  }

  const articles = Array.isArray(payload && payload.data && payload.data.articles)
    ? payload.data.articles
    : [];

  // TRIAL ONLY: full payload goes to the Netlify function log for review.
  // Remove this line once the real receiver is in place.
  console.log('GRANDRANKER TRIAL PAYLOAD', JSON.stringify(payload));

  return json(200, {
    ok: true,
    capture: true,
    event_type: payload && payload.event_type,
    articles: articles.length,
  });
};
