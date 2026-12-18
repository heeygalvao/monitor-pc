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
export function matches(text, matchers) {
  const t = ' ' + norm(text).replace(/[^a-z0-9]+/g, ' ') + ' ';
  return (matchers || []).some(
    (m) =>
      (m.all || []).length > 0 &&
      m.all.every((w) => t.includes(' ' + norm(w) + ' ') || t.includes(norm(w))) &&
      !(m.none || []).some((w) => t.includes(' ' + norm(w) + ' '))
  );
}

export function parsePost(post) {
  const t = post.text;
  const priceM = t.match(/R\$\s*([\d.]+(?:,\d{2})?)/);
  const couponM = t.match(/cupo[mn]s?\s*[:：]?\s*([A-Z0-9][A-Z0-9_-]{3,24})\b/i);
  let coupon = couponM?.[1];
  if (coupon && /^(DO|DE|NO|NA|ANUNCIO|ATIVO|APLICADO)$/i.test(coupon)) coupon = null;
  const clipCoupon = /resgate o cupom|cupom (?:do|no) an[uú]ncio|aplique o cupom/i.test(t);
  const store =
    /kabum/i.test(t + post.links.join(' ')) ? 'kabum'
    : /amzn|amazon/i.test(t + post.links.join(' ')) ? 'amazon'
    : /pichau/i.test(t + post.links.join(' ')) ? 'pichau'
    : /terabyte/i.test(t + post.links.join(' ')) ? 'terabyte'
    : /meli\.la|mercadoli/i.test(t + post.links.join(' ')) ? 'mercadolivre'
    : null;
  const title = t.split('\n').map((l) => l.replace(/^[^\p{L}\p{N}]+/u, '').trim()).find((l) => l.length > 8) || t.slice(0, 80);
  return {
    title,
    price: parseBRL(priceM?.[1]),
    coupon: coupon ? coupon.toUpperCase() : clipCoupon ? 'cupom no anúncio' : null,
    store,
    link: post.links.find((l) => !/t\.me|nerdofertas\.com\/t$/.test(l)) || post.url,
  };
}
