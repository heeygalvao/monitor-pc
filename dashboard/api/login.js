// POST {password} → cria sessão (cookie HttpOnly). DELETE → sai. GET → diz se está logado.
import { checkPassword, sessionCookie, clearCookie, isAuthed, configured } from './_lib.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'GET') return res.status(200).json({ authed: isAuthed(req), configured: configured() });
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', clearCookie());
    return res.status(200).json({ ok: true });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'método não permitido' });
  if (!configured()) return res.status(503).json({ error: 'Faltam as variáveis GITHUB_TOKEN e DASHBOARD_PASSWORD na Vercel.' });
  const pw = (typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {}).password;
  if (!checkPassword(pw)) {
    await new Promise((r) => setTimeout(r, 1200)); // atrasa tentativas de adivinhar a senha
    return res.status(401).json({ error: 'senha incorreta' });
  }
  res.setHeader('Set-Cookie', sessionCookie());
  return res.status(200).json({ ok: true });
}
