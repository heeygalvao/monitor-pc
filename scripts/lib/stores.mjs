// Leitura de preço por loja. Cada função devolve:
// { title, pix, card, installments: {n, value} | null, available, seller, coupon, image }
// pix  = valor à vista (Pix/boleto)   card = valor total no cartão
import { fetchText, fetchJson, parseBRL, htmlToText, jsonLdProduct, storeOf, norm } from './util.mjs';

const KABUM_API = 'https://servicespub.prod.api.aws.grupokabum.com.br';

// ---------------- KaBuM (API pública que o próprio site usa) ----------------
export async function kabum(url) {
  const id = url.match(/produto\/(\d+)/)?.[1];
  if (!id) throw new Error('link da KaBuM sem /produto/<id>');
  const d = await fetchJson(`${KABUM_API}/descricao/v1/descricao/produto/${id}`);
  if (!d || d.sucesso === false || !d.nome) throw new Error('produto não encontrado na API da KaBuM');
  // Durante "Oferta Ninja" os preços vêm dentro de `oferta`
  const o = d.oferta && typeof d.oferta === 'object' ? d.oferta : null;
  const card = parseBRL(o?.preco ?? d.preco);
  const pix = parseBRL(o?.preco_desconto ?? d.preco_desconto) || card;
  return {
    title: d.nome,
    pix,
    card,
    installments: card ? { n: 10, value: +(card / 10).toFixed(2) } : null, // KaBuM: até 10x sem juros
    available: !!d.disponibilidade,
    seller: d.vendedor_nome || 'KaBuM!',
    coupon: o ? { text: 'Oferta Ninja ativa' } : null,
    image: Array.isArray(d.fotos) ? d.fotos[0] : null,
  };
}

// ---------------- Pichau (Cloudflare: costuma bloquear servidores) ----------------
export async function pichau(url) {
  let html;
  try {
    html = await fetchText(url);
  } catch (e) {
    if (e.status === 403) throw new Error('Pichau bloqueou o robô (403) — use ✏️ preço manual');
    throw e;
  }
  if (/Site em Manuten|Just a moment|cf-chl/i.test(html) && !/application\/ld\+json/.test(html))
    throw new Error('bloqueado pela proteção anti-robô da Pichau');
  const p = jsonLdProduct(html);
  const text = htmlToText(html);
  const card = parseBRL(p?.offers?.price ?? (Array.isArray(p?.offers) ? p.offers[0]?.price : null));
  const pixM = text.match(/R\$\s*([\d.]+,\d{2})\s*no PIX/i);
  const instM = text.match(/em até\s*(\d+)x\s*de\s*R\$\s*([\d.]+,\d{2})/i);
  const pix = parseBRL(pixM?.[1]) || (card ? +(card * 0.85).toFixed(2) : null);
  if (!card && !pix) throw new Error('preço não encontrado na página da Pichau');
  return {
    title: p?.name || text.match(/^(.{10,160})$/m)?.[1],
    pix,
    card: card || pix,
    installments: instM ? { n: +instM[1], value: parseBRL(instM[2]) } : null,
    available: !/OutOfStock|Indispon[ií]vel|Avise-me/i.test(JSON.stringify(p?.offers || '') + text.slice(0, 4000)),
    seller: 'Pichau',
    coupon: null,
    image: Array.isArray(p?.image) ? p.image[0] : p?.image,
  };
}

// ---------------- Amazon ----------------
export async function amazon(url) {
  const asin = url.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})/i)?.[1];
  const clean = asin ? `https://www.amazon.com.br/dp/${asin}` : url;
  const html = await fetchText(clean, { retries: 2 });
  if (/validateCaptcha|Digite os caracteres|api-services-support@amazon/i.test(html))
    throw new Error('Amazon pediu captcha (tenta de novo na próxima rodada)');
  const title = htmlToText(html.match(/<span[^>]*id="productTitle"[^>]*>([\s\S]*?)<\/span>/)?.[1] || '');
  const priceStr =
    html.match(/id="apex-pricetopay-accessibility-label"[^>]*>\s*([^<]+)</)?.[1] ||
    html.match(/id="corePrice(?:Display_desktop)?_feature_div"[\s\S]{0,3000}?a-offscreen">\s*([^<]+)</)?.[1];
  const price = parseBRL(priceStr);
  const text = htmlToText(html);
  // maior parcelamento sem juros
  let installments = null;
  for (const m of text.matchAll(/(\d{1,2})x de R\$\s*([\d.]+,\d{2})\s*sem juros/g)) {
    if (!installments || +m[1] > installments.n) installments = { n: +m[1], value: parseBRL(m[2]) };
  }
  const availTxt = htmlToText(html.match(/id="availability"[\s\S]{0,800}?<\/div>/)?.[0] || '');
  const available = !!price && !/Não disponível|Indisponível|Currently unavailable/i.test(availTxt);
  const seller = text.match(/Vendido por\s+(.{2,60}?)(?:\s+e\s+envi|\.|\n)/)?.[1]?.trim() || null;
  // Cupom "clipável" da Amazon (ex.: "Aplicar cupom de 10%", "Economize R$ 50 com cupom")
  let coupon = null;
  const cm =
    text.match(/Aplicar (?:o )?cupom de\s*(R\$\s*[\d.,]+|\d+\s*%)/i) ||
    text.match(/Economize\s*(R\$\s*[\d.,]+|\d+\s*%)\s*com (?:o )?cupom/i);
  if (cm && price) {
    const v = cm[1];
    const off = v.includes('%') ? price * (parseFloat(v) / 100) : parseBRL(v);
    coupon = { text: `Cupom Amazon de ${v.replace(/\s+/g, ' ')} (marcar na página)`, priceWithCoupon: +(price - off).toFixed(2) };
  }
  // Desconto extra no Pix, quando a Amazon mostra
  const pixM = text.match(/R\$\s*([\d.]+,\d{2})\s*(?:no|via|com)\s*Pix/i);
  const pix = parseBRL(pixM?.[1]);
  if (!price) throw new Error('preço não encontrado (produto sem oferta ativa?)');
  return {
    title,
    pix: pix && pix < price ? pix : price,
    card: price,
    installments,
    available,
    seller,
    coupon,
    image: html.match(/"hiRes":"(https:[^"]+)"/)?.[1] || null,
  };
}

// ---------------- Mercado Livre (API oficial; exige credenciais de app grátis) ----------------
// O site do Mercado Livre manda robôs pra uma tela de verificação, e a API pública passou a exigir
// token em 2025. Com ML_CLIENT_ID/ML_CLIENT_SECRET (app de desenvolvedor, grátis) o robô pega um
// token de aplicativo (client_credentials), sem login de usuário.
const ML_API = 'https://api.mercadolibre.com';
let mlToken = null;
async function mlFetch(path) {
  if (!mlToken) {
    const { ML_CLIENT_ID: id, ML_CLIENT_SECRET: secret } = process.env;
    if (!id || !secret) throw new Error('Mercado Livre precisa das credenciais ML_CLIENT_ID/ML_CLIENT_SECRET (veja o README) — enquanto isso use ✏️ preço manual');
    const r = await fetch(`${ML_API}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(`Mercado Livre recusou as credenciais (${j.error || r.status})`);
    mlToken = j.access_token;
  }
  const r = await fetch(`${ML_API}${path}`, { headers: { Authorization: `Bearer ${mlToken}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`API do Mercado Livre respondeu ${r.status} (${j.message || j.error || 'erro'})`), { status: r.status });
  return j;
}

/** MLB do anúncio (item) ou do produto de catálogo (/p/MLB…) a partir do link */
export function mlIds(url) {
  const u = new URL(url);
  const catalog = u.pathname.match(/\/p\/(MLB\d+)/i)?.[1]?.toUpperCase() || null;
  const fromQuery = (u.searchParams.get('item_id') || u.searchParams.get('wid') || '').match(/MLB-?(\d+)/i);
  const fromPath = u.pathname.match(/MLB-?(\d{6,})/i);
  const item = fromQuery ? `MLB${fromQuery[1]}` : !catalog && fromPath ? `MLB${fromPath[1]}` : null;
  return { item, catalog };
}

export async function mercadolivre(url) {
  const { item, catalog } = mlIds(url);
  if (!item && !catalog) throw new Error('link do Mercado Livre sem código MLB');
  let it = null, title = null;
  if (item) it = await mlFetch(`/items/${item}`);
  else {
    const p = await mlFetch(`/products/${catalog}`);
    title = p.name;
    if (p.buy_box_winner?.item_id) it = await mlFetch(`/items/${p.buy_box_winner.item_id}`).catch(() => ({ ...p.buy_box_winner, title: p.name, status: 'active' }));
    else {
      // sem vencedor na "caixa de compra": pega o anúncio mais barato do produto
      const list = await mlFetch(`/products/${catalog}/items`).catch(() => ({ results: [] }));
      it = (list.results || []).sort((a, b) => a.price - b.price)[0];
      if (!it) return { title: p.name, pix: null, card: null, installments: null, available: false, seller: null, coupon: null, image: p.pictures?.[0]?.url || null };
    }
  }
  const price = +it.price;
  if (!price) throw new Error('preço não encontrado no Mercado Livre');
  const off = it.original_price && it.original_price > price ? Math.round((1 - price / it.original_price) * 100) : 0;
  return {
    title: title || it.title,
    pix: price, // no Mercado Livre o preço anunciado vale pra Pix e cartão (parcelado sem juros quando a loja oferece)
    card: price,
    installments: null,
    available: (it.status || 'active') === 'active' && it.available_quantity !== 0,
    seller: it.seller_id ? `vendedor ${it.seller_id}` : null,
    coupon: off ? { text: `${off}% off sobre ${it.original_price.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}` } : null,
    image: it.thumbnail || it.pictures?.[0]?.url || null,
  };
}

// ---------------- Qualquer outra loja: tenta JSON-LD ----------------
export async function generic(url) {
  const html = await fetchText(url);
  const p = jsonLdProduct(html);
  const offer = Array.isArray(p?.offers) ? p.offers[0] : p?.offers;
  const price = parseBRL(offer?.price ?? offer?.lowPrice);
  if (!price) throw new Error('não consegui ler o preço dessa loja automaticamente');
  return {
    title: p.name,
    pix: price,
    card: price,
    installments: null,
    available: !/OutOfStock/i.test(offer?.availability || ''),
    seller: offer?.seller?.name || null,
    coupon: null,
    image: Array.isArray(p.image) ? p.image[0] : p.image,
  };
}

const HANDLERS = { kabum, pichau, amazon, mercadolivre };

export async function scrapeOffer(url) {
  const store = storeOf(url);
  return (HANDLERS[store] || generic)(url);
}

// ---------------- Busca de similares na KaBuM ----------------
// similar = { query, include: [...], exclude: [...], anyOf: [...], menu: "Hardware/SSD", limit }
// Se a query tiver "branca/branco/white", só entram produtos brancos (ex.: "rtx 5060 branca").
const WHITE_WORD = /\b(branc[oa]s?|white)\b/;
export function isWhite(title) {
  const t = norm(title)
    .replace(/80\s*(plus|\+)\s*white/g, ' ') // selo de eficiência de fonte, não é cor
    .replace(/\bleds?\s+(branc[oa]s?|white)/g, ' '); // cor da luz, não da peça
  // a Gigabyte não escreve "white": as linhas brancas dela são AERO e ICE
  return WHITE_WORD.test(t) || /\bsnow\b/.test(t) || (t.includes('gigabyte') && /\b(aero|ice)\b/.test(t));
}

/** quantas peças vêm no anúncio: "2x16GB" / "2 x 16 GB" = 2 */
export const kitUnits = (title) => +(norm(title).match(/\b([2-4])\s*x\s*\d+\s*gb/)?.[1] || 1);

// similar.also = buscas extras; similar.kits = compara kits pelo preço de cada peça (campo units)
export async function kabumSearch(similar) {
  const white = WHITE_WORD.test(norm(similar.query));
  const base = norm(similar.query).split(/\s+/).filter((w) => !WHITE_WORD.test(w)).join(' ');
  // a busca da KaBuM devolve só 100 por vez: com cor, procura também pelo nome da cor
  const queries = white ? [base, `${base} white`, `${base} branco`] : [similar.query];
  queries.push(...(similar.also || []));
  const found = new Map();
  for (const q of queries) {
    const d = await fetchJson(`${KABUM_API}/catalog/v2/products?query=${encodeURIComponent(q)}&page_size=100&page_number=1`);
    for (const x of d.data || []) if (!found.has(x.id)) found.set(x.id, x);
  }
  const inc = (similar.include || []).map(norm).filter((w) => !WHITE_WORD.test(w));
  const exc = (similar.exclude || []).map(norm);
  const any = (similar.anyOf || []).map(norm);
  const menu = similar.menu ? norm(similar.menu) : null;
  return [...found.values()]
    .map((x) => x.attributes && { id: x.id, ...x.attributes })
    .filter(Boolean)
    .filter((a) => a.available)
    .filter((a) => {
      const t = norm(a.title);
      if (white && !isWhite(a.title)) return false;
      if (menu && !norm(a.menu).startsWith(menu)) return false;
      if (inc.some((w) => !t.includes(w))) return false;
      if (exc.some((w) => new RegExp(`\\b${w}\\b`).test(t))) return false;
      if (any.length && !any.some((w) => t.includes(w))) return false;
      return true;
    })
    .map((a) => {
      const card = a.offer?.price ?? a.price;
      const pix = a.offer?.price_with_discount ?? a.price_with_discount ?? card;
      return {
        store: 'kabum',
        title: a.title,
        pix,
        card,
        url: `https://www.kabum.com.br/produto/${a.id}`,
        ...(similar.kits && kitUnits(a.title) > 1 ? { units: kitUnits(a.title) } : {}),
      };
    })
    .sort((a, b) => a.pix / (a.units || 1) - b.pix / (b.units || 1))
    .slice(0, similar.limit || 8);
}
