// Utilitários compartilhados: fetch com cabeçalhos de navegador, parsing de preço, HTML → texto.

export const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const BROWSER_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.5',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'none',
  'Sec-Fetch-Dest': 'document',
  'Upgrade-Insecure-Requests': '1',
};

export class FetchError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function fetchText(url, { headers = {}, timeoutMs = 25000, retries = 1 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { ...BROWSER_HEADERS, ...headers },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body = await res.text();
      if (!res.ok) throw new FetchError(`HTTP ${res.status}`, res.status);
      return body;
    } catch (e) {
      lastErr = e;
      if (e.status === 403 || e.status === 404) break; // bloqueio/página removida: não adianta repetir
      if (attempt < retries) await sleep(1500 + Math.random() * 1500);
    }
  }
  throw lastErr;
}

export async function fetchJson(url, opts = {}) {
  const txt = await fetchText(url, { ...opts, headers: { Accept: 'application/json', ...(opts.headers || {}) } });
  return JSON.parse(txt);
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** "R$ 4.048,88" | "4.048" | "976.46" → número */
export function parseBRL(s) {
  if (s == null) return null;
  if (typeof s === 'number') return s;
  let t = String(s).replace(/R\$|&#036;|\s|&nbsp;/g, '');
  if (!t) return null;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, ''); // "3.194" = 3194
  const n = parseFloat(t);
  return Number.isFinite(n) ? n : null;
}

export function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

export function htmlToText(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

/** Lê blocos JSON-LD e devolve o primeiro @type Product (inclusive dentro de @graph). */
export function jsonLdProduct(html) {
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const data = JSON.parse(m[1].trim());
      const nodes = [].concat(data, data['@graph'] || []);
      const p = nodes.find((n) => n && (n['@type'] === 'Product' || (Array.isArray(n['@type']) && n['@type'].includes('Product'))));
      if (p) return p;
    } catch {
      /* bloco inválido: ignora */
    }
  }
  return null;
}

export function storeOf(url) {
  const h = new URL(url).hostname.replace(/^www\./, '');
  if (h.includes('kabum')) return 'kabum';
  if (h.includes('pichau')) return 'pichau';
  if (h.includes('amazon')) return 'amazon';
  if (h.includes('terabyte')) return 'terabyte';
  if (h.includes('mercadoli')) return 'mercadolivre';
  return h.split('.')[0];
}

export const STORE_NAMES = {
  kabum: 'KaBuM!',
  pichau: 'Pichau',
  amazon: 'Amazon',
  terabyte: 'Terabyte',
  mercadolivre: 'Mercado Livre',
};

export const brl = (n) =>
  n == null ? '—' : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** normaliza para comparar texto: minúsculas, sem acento */
export const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
