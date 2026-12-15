// Vercel serverless function behind the Save button on /admin/homepage.
//
// POST { picks: { featured: "<slug>", popular: ["<slug>", ...], quick: [...], budget: [...], protein: [...], light: [...], prep: [...] }, key }
//   Rewrites content/homepage.json in ONE commit to main; Vercel redeploys and the home page updates about a minute later.
// GET  -> { ready: bool }
// Uses the same two Vercel Environment Variables as /api/confirm and /api/tags: ADMIN_KEY and GITHUB_TOKEN.

const REPO = 'divyaella/ellasrecipebook';
const BRANCH = 'main';
const FILE = 'content/homepage.json';
const LISTS = ['popular', 'quick', 'breakfast', 'budget', 'protein', 'light', 'prep'];
const SLUG = /^[a-z0-9-]{1,120}$/;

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
  if (meta.content && meta.encoding === 'base64') text = Buffer.from(meta.content, 'base64').toString('utf8');
  else {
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
  const { picks, key } = body;
  if (key !== process.env.ADMIN_KEY) return res.status(401).json({ error: 'Wrong admin key' });
  if (!picks || typeof picks !== 'object') return res.status(400).json({ error: 'No picks sent' });
  if (picks.featured !== undefined && picks.featured !== '' && !SLUG.test(picks.featured)) return res.status(400).json({ error: 'Bad featured recipe' });
  for (const k of LISTS) {
    const v = picks[k];
    if (v === undefined) continue;
    if (!Array.isArray(v) || v.length > 12 || !v.every((s) => typeof s === 'string' && SLUG.test(s))) return res.status(400).json({ error: `Bad list: ${k}` });
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: current, sha } = await readJson(FILE);
      if (picks.featured !== undefined) current.featured = picks.featured;
      for (const k of LISTS) if (picks[k] !== undefined) current[k] = [...new Set(picks[k])];
      const put = await gh(FILE, {
        method: 'PUT',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Homepage: update picks',
          branch: BRANCH,
          sha,
          content: Buffer.from(JSON.stringify(current, null, 2) + '\n').toString('base64'),
          committer: { name: "Ella's Recipe Book admin", email: 'admin@ellasrecipebook.com' },
        }),
      });
      if (put.status === 409 || put.status === 422) continue;
      if (!put.ok) throw new Error(`GitHub write: ${put.status} ${await put.text()}`);
      return res.status(200).json({ ok: true });
    }
    return res.status(409).json({ error: 'The file changed while saving. Try again.' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}
