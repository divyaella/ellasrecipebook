// Vercel serverless function behind the Confirm buttons on /admin/costing.
//
// POST { slug, action: 'confirm' | 'remove', key }
//   confirm: snapshots the recipe's current cost from content/costing/review-data.json
//            into content/costing/confirmed.json and commits it to main. Vercel redeploys,
//            and the cost shows on the recipe page about a minute later.
//   remove:  takes the recipe out of confirmed.json, so the site stops showing a cost.
// GET  -> { ready: bool } so the admin page can tell whether the two settings below are in place.
//
// Needs two Environment Variables in Vercel (Project > Settings > Environment Variables):
//   ADMIN_KEY     any password you choose; the admin page asks for it once per browser
//   GITHUB_TOKEN  a fine-grained GitHub token for divyaella/ellasrecipebook with Contents: read and write

const REPO = 'divyaella/ellasrecipebook';
const BRANCH = 'main';
const CONFIRMED = 'content/costing/confirmed.json';
const REVIEW = 'content/costing/review-data.json';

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

const today = () =>
  new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' });

export default async function handler(req, res) {
  const ready = Boolean(process.env.ADMIN_KEY && process.env.GITHUB_TOKEN);
  if (req.method === 'GET') return res.status(200).json({ ready });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!ready) return res.status(503).json({ error: 'ADMIN_KEY and GITHUB_TOKEN are not set in Vercel yet' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { slug, action, key } = body;
  if (key !== process.env.ADMIN_KEY) return res.status(401).json({ error: 'Wrong admin key' });
  if (!slug || !['confirm', 'remove'].includes(action)) return res.status(400).json({ error: 'slug and action needed' });

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const [{ data: confirmed, sha }, { data: review }] = await Promise.all([readJson(CONFIRMED), readJson(REVIEW)]);
      const rec = review.recipes[slug];
      let message;
      if (action === 'confirm') {
        if (!rec || !rec.for_two) return res.status(400).json({ error: 'This recipe has no cost in the sheet yet' });
        confirmed[slug] = {
          for_two: Math.round(rec.for_two),
          per_serve: Math.round(rec.per_serve),
          total: Math.round(rec.total),
          serves: rec.serves,
          confirmed_at: today(),
          prices_synced: review.synced_at,
        };
        message = `Confirm cost: ${rec.title} (₹${Math.round(rec.for_two)} for two)`;
      } else {
        delete confirmed[slug];
        message = `Remove cost from site: ${rec ? rec.title : slug}`;
      }
      const sorted = Object.fromEntries(Object.entries(confirmed).sort(([a], [b]) => a.localeCompare(b)));
      const put = await gh(CONFIRMED, {
        method: 'PUT',
        headers: { Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          branch: BRANCH,
          sha,
          content: Buffer.from(JSON.stringify(sorted, null, 1) + '\n').toString('base64'),
          committer: { name: "Ella's Recipe Book admin", email: 'admin@ellasrecipebook.com' },
        }),
      });
      if (put.status === 409 || put.status === 422) continue; // someone else committed first: re-read and retry once
      if (!put.ok) throw new Error(`GitHub write: ${put.status} ${await put.text()}`);
      return res.status(200).json({ ok: true, slug, entry: sorted[slug] || null });
    }
    return res.status(409).json({ error: 'The file changed while saving. Try again.' });
  } catch (e) {
    return res.status(500).json({ error: String(e.message || e) });
  }
}
