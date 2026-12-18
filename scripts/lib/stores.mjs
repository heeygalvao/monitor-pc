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

const HANDLERS = { kabum, pichau, amazon };

export async function scrapeOffer(url) {
  const store = storeOf(url);
  return (HANDLERS[store] || generic)(url);
}

// ---------------- Busca de similares na KaBuM ----------------
// similar = { query, include: [...], exclude: [...], anyOf: [...], menu: "Hardware/SSD", limit }
export async function kabumSearch(similar) {
  const q = encodeURIComponent(similar.query);
  const d = await fetchJson(`${KABUM_API}/catalog/v2/products?query=${q}&page_size=100&page_number=1`);
  const inc = (similar.include || []).map(norm);
  const exc = (similar.exclude || []).map(norm);
  const any = (similar.anyOf || []).map(norm);
  const menu = similar.menu ? norm(similar.menu) : null;
  return (d.data || [])
    .map((x) => x.attributes && { id: x.id, ...x.attributes })
    .filter(Boolean)
    .filter((a) => a.available)
    .filter((a) => {
      const t = norm(a.title);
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
      };
    })
    .sort((a, b) => a.pix - b.pix)
    .slice(0, similar.limit || 8);
}
