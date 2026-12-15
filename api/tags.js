// Vercel serverless function behind the Save button on /admin/tags.
//
// POST { changes: { "<slug>": ["tag", ...] | null, ... }, key }
//   A tag list replaces that recipe's tags; null removes the hand-set tags so the parsed ones apply again.
//   All changes go into content/tag-overrides.json in ONE commit to main, so Vercel redeploys once
//   and the new tags show on the site about a minute later.
// GET  -> { ready: bool }
//
// Uses the same two Vercel Environment Variables as /api/confirm: ADMIN_KEY and GITHUB_TOKEN.

const REPO = 'divyaella/ellasrecipebook';
const BRANCH = 'main';
const FILE = 'content/tag-overrides.json';
const TAG = /^[a-z0-9-]{1,30}$/;

const gh = (path, init = {}) =>
  fetch(`https://api.github.com/repos/${REPO}/contents/${path}${init.method ? '' : `?ref=${BRANCH}`}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ellasrecipebook-admin',
      ...(init.headers || {}),
    },
  });

async function readJson(path) {
  const r = await gh(path, { headers: { Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error(`GitHub read ${path}: ${r.status}`);
  const meta = await r.json();
  let text;
  if (meta.content && meta.encoding === 'base64') {
    text = Buffer.from(meta.content, 'base64').toString('utf8');
  } else {
    const raw = await gh(path, { headers: { Accept: 'application/vnd.github.raw+json' } });
    if (!raw.ok) throw new Error(`GitHub raw ${path}: ${raw.status}`);
    text = await raw.text();
  }
  return { data: JSON.parse(text), sha: meta.sha };
}

export default async function handler(req, res) {
  const ready = Boolean(process.env.ADMIN_KEY && process.env.GITHUB_TOKEN);
  if (req.method === 'GET') return res.status(200).json({ ready });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!ready) return res.status(503).json({ error: 'ADMIN_KEY and GITHUB_TOKEN are not set in Vercel yet' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { changes, key } = body;
  if (key !== process.env.ADMIN_KEY) return res.status(401).json({ error: 'Wrong admin key' });
  const slugs = changes && typeof changes === 'object' ? Object.keys(changes) : [];
  if (!slugs.length) return res.status(400).json({ error: 'No changes to save' });
  for (const s of slugs) {
    const v = changes[s];
    if (!/^[a-z0-9-]+$/.test(s)) return res.status(400).json({ error: `Bad slug: ${s}` });
    if (v !== null && !(Array.isArray(v) && v.every((t) => typeof t === 'string' && TAG.test(t))))
      return res.status(400).json({ error: `Bad tags for ${s}` });
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: current, sha } = await readJson(FILE);
      for (const s of slugs) {
        if (changes[s] === null) delete current[s];
        else current[s] = [...new Set(changes[s])].sort();
      }
      const sorted = Object.fromEntries(Object.entries(current).sort(([a], [b]) => a.localeCompare(b)));
      const put = await gh(FILE, {
        method: 'PUT',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `Tags: update ${slugs.length} recipe${slugs.length === 1 ? '' : 's'} (${slugs.slice(0, 3).join(', ')}${slugs.length > 3 ? ', …' : ''})`,
          branch: BRANCH,
          sha,
          content: Buffer.from(JSON.stringify(sorted, null, 1) + '\n').toString('base64'),
          committer: { name: "Ella's Recipe Book admin", email: 'admin@ellasrecipebook.com' },
        }),
      });
      if (put.status === 409 || put.status === 422) continue;
      if (!put.ok) throw new Error(`GitHub write: ${put.status} ${await put.text()}`);
      return res.status(200).json({ ok: true, saved: slugs.length });
    }
    return res.status(409).json({ error: 'The file changed while saving. Try again.' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}
