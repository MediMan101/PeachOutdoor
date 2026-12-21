// Commits a set of file writes and deletes to one branch in one commit, using
// the GitHub Git Data API. Used by the GrandRanker receiver so every webhook
// event lands as a single commit in the repo (Netlify then deploys it).
//
// Needs a fine-grained GitHub token limited to this repo with
// "Contents: read and write". Pass fetchImpl in tests.

const API = 'https://api.github.com';

function headersFor(token) {
  return {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'peach-blog-receiver',
    'Content-Type': 'application/json',
  };
}

// Returns { ok, status, body }. Throws only on network failure.
async function call(fetchImpl, token, method, path, body) {
  const res = await fetchImpl(API + path, {
    method,
    headers: headersFor(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, body: data };
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

// writes: [{ path, content }]   deletes: [path]
// Returns { commit, written, deleted } or null when nothing changed.
// Throws on a GitHub error so the caller can return a 500 and let GrandRanker retry.
export async function commitFiles({ token, repo, branch, message, writes = [], deletes = [] }, fetchImpl = fetch) {
  if (!token) throw new Error('GITHUB_TOKEN is not set');

  // A ref update can fail if someone else pushed between our read and write.
  // Retry the whole sequence once from a fresh head.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const ref = await call(fetchImpl, token, 'GET', `/repos/${repo}/git/ref/heads/${encodePath(branch)}`);
    if (!ref.ok) throw new Error('read branch failed: HTTP ' + ref.status);
    const headSha = ref.body.object.sha;

    const head = await call(fetchImpl, token, 'GET', `/repos/${repo}/git/commits/${headSha}`);
    if (!head.ok) throw new Error('read head commit failed: HTTP ' + head.status);
    const baseTree = head.body.tree.sha;

    // Only delete paths that exist, so the tree update never refers to a missing file.
    const deleting = [];
    for (const p of deletes) {
      const existing = await call(fetchImpl, token, 'GET', `/repos/${repo}/contents/${encodePath(p)}?ref=${encodeURIComponent(branch)}`);
      if (existing.ok) deleting.push(p);
      else if (existing.status !== 404) throw new Error('check ' + p + ' failed: HTTP ' + existing.status);
    }

    if (!writes.length && !deleting.length) return null;

    const entries = [];
    for (const w of writes) {
      const blob = await call(fetchImpl, token, 'POST', `/repos/${repo}/git/blobs`, { content: w.content, encoding: 'utf-8' });
      if (!blob.ok) throw new Error('create blob failed: HTTP ' + blob.status);
      entries.push({ path: w.path, mode: '100644', type: 'blob', sha: blob.body.sha });
    }
    for (const p of deleting) {
      entries.push({ path: p, mode: '100644', type: 'blob', sha: null });
    }

    const tree = await call(fetchImpl, token, 'POST', `/repos/${repo}/git/trees`, { base_tree: baseTree, tree: entries });
    if (!tree.ok) throw new Error('create tree failed: HTTP ' + tree.status);

    const commit = await call(fetchImpl, token, 'POST', `/repos/${repo}/git/commits`, {
      message,
      tree: tree.body.sha,
      parents: [headSha],
    });
    if (!commit.ok) throw new Error('create commit failed: HTTP ' + commit.status);

    const update = await call(fetchImpl, token, 'PATCH', `/repos/${repo}/git/refs/heads/${encodePath(branch)}`, {
      sha: commit.body.sha,
      force: false,
    });
    if (update.ok) {
      return { commit: commit.body.sha, written: writes.map(w => w.path), deleted: deleting };
    }
    if (attempt === 2) throw new Error('update branch failed: HTTP ' + update.status);
  }
  return null;
}
