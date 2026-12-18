// Funções do servidor (Vercel). O token do GitHub fica SÓ aqui, em variável de ambiente:
//   GITHUB_TOKEN        token fine-grained (Contents + Actions: Read and write, só do monitor-pc)
//   DASHBOARD_PASSWORD  senha pra entrar no painel
//   GITHUB_REPO         opcional, padrão heeygalvao/monitor-pc
import { createHmac, timingSafeEqual } from 'node:crypto';

export const REPO = process.env.GITHUB_REPO || 'heeygalvao/monitor-pc';
const COOKIE = 'monitor_sess';
const SESSION_DAYS = 30;

function secret() {
  const { GITHUB_TOKEN, DASHBOARD_PASSWORD } = process.env;
  if (!GITHUB_TOKEN || !DASHBOARD_PASSWORD) return null;
  // chave da sessão derivada dos dois segredos: trocar a senha ou o token derruba todas as sessões
  return createHmac('sha256', GITHUB_TOKEN).update('sess:' + DASHBOARD_PASSWORD).digest();
}

const sign = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');

export function configured() {
  return !!secret();
}

export function checkPassword(pw) {
  const real = Buffer.from(String(process.env.DASHBOARD_PASSWORD || ''));
  const got = Buffer.from(String(pw || ''));
  return real.length > 0 && got.length === real.length && timingSafeEqual(got, real);
}

export function sessionCookie() {
  const exp = Date.now() + SESSION_DAYS * 864e5;
  const value = `${exp}.${sign(String(exp))}`;
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`;
}

export const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

export function isAuthed(req) {
  if (!secret()) return false;
  const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='));
  if (!raw) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!exp || !sig || Date.now() > +exp) return false;
  const good = Buffer.from(sign(exp));
  const got = Buffer.from(sig);
  return good.length === got.length && timingSafeEqual(good, got);
}

/** Responde 401/503 e devolve false se não estiver logado. */
export function guard(req, res) {
  if (!configured()) {
    res.status(503).json({ error: 'Faltam as variáveis GITHUB_TOKEN e DASHBOARD_PASSWORD na Vercel.' });
    return false;
  }
  if (!isAuthed(req)) {
    res.status(401).json({ error: 'login necessário' });
    return false;
  }
  res.setHeader('Cache-Control', 'no-store');
  return true;
}

export function gh(path, opts = {}) {
  return fetch(`https://api.github.com/repos/${REPO}${path}`, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'monitor-pc-dashboard',
      ...(opts.headers || {}),
    },
  });
}
