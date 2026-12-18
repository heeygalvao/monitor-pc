// Disparo de reserva: um agendador externo (cron-job.org) chama este endereço a cada 5 min
// e ele manda o GitHub rodar o robô, porque o agendamento do próprio GitHub atrasa ou falha.
// Protegido pela variável TICK_KEY, enviada no cabeçalho "Authorization: Bearer <TICK_KEY>".
import { createHash, timingSafeEqual } from 'node:crypto';
import { gh } from './_lib.js';

const MIN_GAP_MS = 2 * 60 * 1000; // não dispara se o robô começou há menos de 2 min (o agendador atrasa uns segundos)

function keyOk(req) {
  const real = process.env.TICK_KEY || '';
  const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (real.length < 24 || !got) return false;
  const h = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(got), h(real));
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'método não permitido' });
  if (!process.env.TICK_KEY || process.env.TICK_KEY.length < 24 || !process.env.GITHUB_TOKEN)
    return res.status(503).json({ error: 'TICK_KEY (24+ caracteres) ou GITHUB_TOKEN não configurados na Vercel' });
  if (!keyOk(req)) return res.status(401).json({ error: 'chave inválida' });

  const last = await gh('/actions/workflows/monitor.yml/runs?per_page=1');
  if (last.ok) {
    const run = (await last.json()).workflow_runs?.[0];
    if (run && run.status !== 'completed') return res.status(200).json({ skipped: 'robô já está rodando' });
    if (run && Date.now() - new Date(run.created_at) < MIN_GAP_MS) return res.status(200).json({ skipped: 'rodou há pouco' });
  }
  const r = await gh('/actions/workflows/monitor.yml/dispatches', {
    method: 'POST',
    body: JSON.stringify({ ref: 'main', inputs: { resumo: 'false' } }),
  });
  if (!r.ok) return res.status(502).json({ error: `GitHub respondeu ${r.status}` });
  return res.status(200).json({ ok: true });
}
