// Lê canais PÚBLICOS de promoção do Telegram pela prévia web (t.me/s/<canal>)
// e cruza os posts com as peças monitoradas (palavras-chave), extraindo preço e cupom.
import { fetchText, decodeEntities, parseBRL, norm } from './util.mjs';

export async function readChannel(channel) {
  const html = await fetchText(`https://t.me/s/${channel}`);
  const posts = [];
  const blocks = html.split('<div class="tgme_widget_message_wrap').slice(1);
  for (const b of blocks) {
    const id = b.match(/data-post="([^"]+)"/)?.[1];
    const raw = b.match(/<div class="tgme_widget_message_text[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!id || !raw) continue;
    const links = [...raw.matchAll(/href="(https?:[^"]+)"/g)].map((m) => decodeEntities(m[1]));
    const text = decodeEntities(raw.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')).trim();
    const date = b.match(/datetime="([^"]+)"/)?.[1] || null;
    posts.push({ id, num: +id.split('/')[1], channel, text, links, date, url: `https://t.me/${id}` });
  }
  return posts;
}

/** matcher = { all: ["rtx","5060"], none: ["ti"] }  (pode ser lista de matchers: basta 1 bater) */
// "a|b" dentro de all = qualquer uma das variações serve (ex.: "branca|branco|white")
export function matches(text, matchers) {
  const t = ' ' + norm(text).replace(/[^a-z0-9]+/g, ' ') + ' ';
  return (matchers || []).some(
    (m) =>
      (m.all || []).length > 0 &&
      m.all.every((w) => norm(w).split('|').some((v) => v.trim() && t.includes(v.trim()))) &&
      // "none" vale como palavra solta ou grudada num número (ex.: "5060ti", "5060 ti")
      !(m.none || []).some((w) => t.includes(' ' + norm(w) + ' ') || new RegExp(`\\d${norm(w)} `).test(t))
  );
}

// Encurtadores que levam direto pra loja. Seguimos só o redirecionamento (cabeçalho Location),
// sem nunca abrir a página da loja.
const STORE_HOST = /(^|\.)(pichau\.com\.br|kabum\.com\.br|amazon\.com\.br|terabyteshop\.com\.br|mercadolivre\.com\.br)$/i;
export const SHORTENER_HOST = /(^|\.)(pruuu\.me|ofertou\.ai|eioferta\.com\.br|amzn\.to|link\.amazon|meli\.la|mercadolivre\.com|bit\.ly|tinyurl\.com)$/i;

function storeUrlInside(u) {
  // links de afiliado costumam carregar o destino num parâmetro (ued=, url=, u=, destination=)
  for (const k of ['ued', 'url', 'u', 'destination', 'dest', 'murl']) {
    const v = u.searchParams.get(k);
    if (v && /^https?:/i.test(v)) {
      try {
        const inner = new URL(v);
        if (STORE_HOST.test(inner.hostname)) return inner;
      } catch {}
    }
  }
  return null;
}

export async function resolveLink(link) {
  let cur;
  try {
    cur = new URL(link);
  } catch {
    return null;
  }
  for (let hop = 0; hop < 4; hop++) {
    if (STORE_HOST.test(cur.hostname)) return cur.href;
    const inner = storeUrlInside(cur);
    if (inner) return inner.href;
    try {
      const r = await fetch(cur.href, { redirect: 'manual', signal: AbortSignal.timeout(10000), headers: { 'User-Agent': 'Mozilla/5.0' } });
      const loc = r.headers.get('location');
      if (!loc) return null;
      cur = new URL(loc, cur);
    } catch {
      return null;
    }
  }
  return STORE_HOST.test(cur.hostname) ? cur.href : null;
}

/** chave pra comparar o mesmo produto: host + caminho (KaBuM: só o id do produto; Amazon: ASIN) */
export function productKey(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const kab = u.pathname.match(/produto\/(\d+)/);
    if (kab) return `kabum:${kab[1]}`;
    const asin = u.pathname.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (asin) return `amazon:${asin[1].toUpperCase()}`;
    if (/mercadoli/.test(host)) {
      const cat = u.pathname.match(/\/p\/(MLB\d+)/i);
      if (cat) return `ml:${cat[1].toUpperCase()}`;
      const it = (u.searchParams.get('item_id') || u.searchParams.get('wid') || u.pathname).match(/MLB-?(\d{6,})/i);
      if (it) return `ml:MLB${it[1]}`;
    }
    return host + u.pathname.replace(/\/+$/, '').toLowerCase();
  } catch {
    return null;
  }
}

const BOILERPLATE = /tempo limitado|enquanto durarem|aproveita|mais grupos|resgate o cupom|^cupom|^link|pruumo|madrugada|^\W*$/i;

export function parsePost(post) {
  const t = post.text;
  const vistaM = t.match(/(?:[àa] vista|no pix|via pix)[^R\n]{0,20}R\$\s*([\d.]+(?:,\d{2})?)/i) || t.match(/R\$\s*([\d.]+(?:,\d{2})?)\s*(?:[àa] vista|no pix)/i);
  const firstM = t.match(/R\$\s*([\d.]+(?:,\d{2})?)/);
  const cardM = t.match(/(?:parcelado|no cart[aã]o|a prazo)[^R\n]{0,20}R\$\s*([\d.]+(?:,\d{2})?)/i);
  const couponM = t.match(/cupo[mn]s?\s*[:：]?\s*([A-Z0-9][A-Z0-9_-]{3,24})\b/i);
  let coupon = couponM?.[1];
  if (coupon && /^(DO|DE|NO|NA|ANUNCIO|ATIVO|APLICADO)$/i.test(coupon)) coupon = null;
  const clipCoupon = /resgate o cupom|cupom (?:do|no) an[uú]ncio|aplique o cupom/i.test(t);
  const all = t + ' ' + post.links.join(' ');
  const store =
    /kabum/i.test(all) ? 'kabum'
    : /amzn|amazon/i.test(all) ? 'amazon'
    : /pichau|pruuu\.me/i.test(all) ? 'pichau'
    : /terabyte/i.test(all) ? 'terabyte'
    : /meli\.la|mercadoli/i.test(all) ? 'mercadolivre'
    : null;
  // título = linha mais "de produto": sem preço, sem link, sem texto de propaganda; a mais longa
  const lines = t.split('\n').map((l) => l.replace(/^[^\p{L}\p{N}]+/u, '').trim());
  const title =
    lines.filter((l) => l.length > 8 && !/R\$|https?:/i.test(l) && !BOILERPLATE.test(l)).sort((a, b) => b.length - a.length)[0] ||
    t.slice(0, 80);
  const pix = parseBRL((vistaM || firstM)?.[1]);
  return {
    title,
    price: pix,
    card: parseBRL(cardM?.[1]) || null,
    coupon: coupon ? coupon.toUpperCase() : clipCoupon ? 'cupom no anúncio' : null,
    store,
    link: post.links.find((l) => !/t\.me|nerdofertas\.com\/t$/.test(l)) || post.url,
  };
}
