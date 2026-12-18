// GET ?file=config|state|history → conteúdo do arquivo. config vem do main; state/history do branch dados.
import { guard, gh } from './_lib.js';

const FILES = { config: 'config.json', state: 'state.json', history: 'history.json' };

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  if (req.method !== 'GET') return res.status(405).json({ error: 'método não permitido' });
  const name = FILES[req.query.file];
  if (!name) return res.status(400).json({ error: 'arquivo inválido' });
  const r = await gh(`/contents/data/${name}?ref=${name === "config.json" ? "main" : "dados"}`);
  if (r.status === 404) return res.status(404).json({ error: `${name} ainda não existe` });
  if (!r.ok) return res.status(502).json({ error: `GitHub respondeu ${r.status}` });
  const meta = await r.json();
  let text;
  if (meta.content) text = Buffer.from(meta.content, 'base64').toString('utf8');
  else {
    // arquivos > 1 MB vêm sem conteúdo: busca o blob cru
    const raw = await gh(`/contents/data/${name}?ref=${name === "config.json" ? "main" : "dados"}`, { headers: { Accept: 'application/vnd.github.raw+json' } });
    text = await raw.text();
  }
  return res.status(200).json({ sha: meta.sha, data: JSON.parse(text) });
}
