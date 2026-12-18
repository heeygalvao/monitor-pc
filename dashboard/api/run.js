// GET → status da última verificação.  POST {resumo?} → roda o robô agora.
import { guard, gh } from './_lib.js';

export default async function handler(req, res) {
  if (!guard(req, res)) return;
  if (req.method === 'GET') {
    const r = await gh('/actions/workflows/monitor.yml/runs?per_page=1');
    if (!r.ok) return res.status(502).json({ error: `GitHub respondeu ${r.status}` });
    const run = (await r.json()).workflow_runs?.[0];
    return res.status(200).json(run ? { status: run.status, conclusion: run.conclusion, updated_at: run.updated_at, id: run.id } : null);
  }
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const r = await gh('/actions/workflows/monitor.yml/dispatches', {
      method: 'POST',
      body: JSON.stringify({ ref: 'main', inputs: { resumo: body.resumo ? 'true' : 'false' } }),
    });
    if (!r.ok) return res.status(502).json({ error: `GitHub respondeu ${r.status}` });
    return res.status(200).json({ ok: true });
  }
  return res.status(405).json({ error: 'método não permitido' });
}
