// PUT {config, sha, message} → grava data/config.json no GitHub (o push dispara o robô).
import { guard, gh } from './_lib.js';

function validate(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.items)) return 'config precisa ter items[]';
  if (c.items.length > 60) return 'peças demais';
  for (const it of c.items) {
    if (!it || typeof it.id !== 'string' || typeof it.name !== 'string') return 'peça sem id/nome';
    if (!Array.isArray(it.offers) || it.offers.length > 30) return `links inválidos em ${it.name}`;
    for (const o of it.offers) {
      try {
        if (!/^https?:$/.test(new URL(o.url).protocol)) throw 0;
      } catch {
        return `link inválido em ${it.name}`;
      }
    }
  }
  return null;
}

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  if (req.method !== 'PUT') return res.status(405).json({ error: 'método não permitido' });
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const err = validate(body.config);
  if (err) return res.status(400).json({ error: err });
  const text = JSON.stringify(body.config, null, 2) + '\n';
  if (text.length > 200_000) return res.status(413).json({ error: 'config grande demais' });
  const r = await gh('/contents/data/config.json', {
    method: 'PUT',
    body: JSON.stringify({
      message: `painel: ${String(body.message || 'alteração').slice(0, 120)}`,
      content: Buffer.from(text, 'utf8').toString('base64'),
      sha: body.sha,
      branch: 'main',
    }),
  });
  if (r.status === 409 || r.status === 422) return res.status(409).json({ error: 'a config mudou nesse meio tempo — tente de novo' });
  if (!r.ok) return res.status(502).json({ error: `GitHub respondeu ${r.status}` });
  const out = await r.json();
  return res.status(200).json({ ok: true, sha: out.content?.sha });
}
