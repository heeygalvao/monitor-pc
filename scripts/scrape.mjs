#!/usr/bin/env node
// Rodada do monitor: lê preços de todas as ofertas, busca similares, varre canais de promoção,
// manda alertas e grava data/state.json + data/history.json.
//   node scripts/scrape.mjs            (normal)
//   DRY_RUN=1 node scripts/scrape.mjs  (não envia alertas, só imprime)
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { scrapeOffer, kabumSearch } from './lib/stores.mjs';
import { readChannel, matches, parsePost, resolveLink, productKey, SHORTENER_HOST } from './lib/promos.mjs';
import { notify, esc, channelsConfigured } from './lib/notify.mjs';
import { storeOf, STORE_NAMES, brl, sleep } from './lib/util.mjs';

const ROOT = new URL('../', import.meta.url);
const P = (f) => new URL(`data/${f}`, ROOT);
const readJson = async (f, fallback) => {
  try {
    return JSON.parse(await readFile(P(f), 'utf8'));
  } catch {
    return fallback;
  }
};

const now = new Date();
const nowIso = now.toISOString();
const config = await readJson('config.json', { settings: {}, items: [] });
const prev = await readJson('state.json', null);
const firstRun = !prev;
const state = prev || { offers: {}, items: {}, telegram: {}, deals: [], seenSimilar: {} };
state.offers ||= {};
state.items ||= {};
state.telegram ||= {};
state.deals ||= [];
state.seenSimilar ||= {};
const history = await readJson('history.json', { items: {}, offers: {} });

const settings = { minDropPercent: 2, telegramChannels: ['promobit'], alertOnPromoPosts: true, ...(config.settings || {}) };
const dropFactor = 1 - settings.minDropPercent / 100;
const alerts = [];
const storeName = (s) => STORE_NAMES[s] || s;

function pushHistory(bucket, id, pix, card) {
  const h = (history[bucket][id] ||= []);
  const last = h[h.length - 1];
  if (!last || last[1] !== pix || last[2] !== card) h.push([nowIso, pix, card]);
  if (h.length > 600) h.splice(0, h.length - 600);
}

function fmtOffer(o) {
  const parc = o.installments ? ` (${o.installments.n}x de ${brl(o.installments.value)})` : '';
  return `💸 Pix/à vista: <b>${brl(o.pix)}</b>\n💳 Cartão: ${brl(o.card)}${parc}`;
}

// ---------------------------------------------------------------- 0) Canais de promoção (Telegram)
// Lido ANTES das lojas: se um post for exatamente de um produto monitorado (link resolvido),
// o preço do post serve de fonte quando a loja bloqueia o robô (ex.: Pichau).
// Links encurtados colados no painel (amzn.to, meli.la, mercadolivre.com/sec…): resolve só o redirecionamento
for (const item of config.items || []) for (const off of item.offers || []) {
  try {
    if (!SHORTENER_HOST.test(new URL(off.url).hostname)) continue;
    const r = await resolveLink(off.url);
    if (r) { console.log(`↪ ${off.url} → ${r}`); off.url = r; }
  } catch {}
}
const offerByKey = new Map();
for (const item of config.items || []) for (const off of item.offers || []) offerByKey.set(productKey(off.url), { item, off });
const DEAL_TTL_MS = 24 * 3600 * 1000;
const newDeals = []; // { deal, item, alertable }
for (const ch of settings.telegramChannels || []) {
  try {
    const posts = await readChannel(ch);
    const lastSeen = state.telegram[ch] || 0;
    const stats = { tried: 0, resolved: 0 };
    for (const post of posts.filter((p) => p.num > lastSeen)) {
      const kwItems = (config.items || []).filter((it) => matches(post.text, it.keywords));
      const link = post.links.find((l) => !/t\.me\//.test(l));
      let resolved = null;
      let host = '';
      try { host = new URL(link).hostname; } catch {}
      if (link && (kwItems.length || SHORTENER_HOST.test(host))) {
        resolved = await resolveLink(link);
        stats.tried++;
        if (resolved) stats.resolved++;
      }
      const exact = resolved ? offerByKey.get(productKey(resolved)) : null;
      const targets = exact ? [exact.item] : kwItems;
      if (!targets.length) continue;
      const d = parsePost(post);
      if (resolved) d.store = storeOf(resolved);
      for (const item of targets) {
        const deal = {
          itemId: item.id, channel: ch, postUrl: post.url, date: post.date, ...d,
          resolvedUrl: resolved, offerId: exact && exact.item === item ? exact.off.id : null, foundAt: nowIso,
        };
        state.deals.unshift(deal);
        newDeals.push({ deal, item, alertable: lastSeen > 0 });
      }
    }
    if (posts.length) state.telegram[ch] = Math.max(lastSeen, ...posts.map((p) => p.num));
    console.log(`✔ canal @${ch}: ${posts.length} posts lidos, ${stats.resolved}/${stats.tried} links resolvidos`);
  } catch (e) {
    console.log(`✘ canal @${ch}: ${e.message}`);
  }
}

// ---------------------------------------------------------------- 1) Ofertas
const liveOfferIds = new Set();
const lastHit = {};
for (const item of config.items || []) {
  for (const off of item.offers || []) {
    liveOfferIds.add(off.id);
    const store = storeOf(off.url);
    // educação com as lojas: espaça as requisições na mesma loja
    if (lastHit[store]) await sleep(store === 'amazon' ? 3000 + Math.random() * 3000 : 800);
    lastHit[store] = Date.now();

    const old = state.offers[off.id];
    let cur;
    try {
      // SIMULATE_BLOCK=pichau → testa o caminho de "loja bloqueou" sem depender da loja
      if ((process.env.SIMULATE_BLOCK || '').split(',').includes(store)) throw new Error('bloqueio simulado (teste)');
      const r = await scrapeOffer(off.url);
      cur = { ...r, store, url: off.url, itemId: item.id, ok: true, source: 'auto', error: null, fetchedAt: nowIso, lastOkAt: nowIso, errorCount: 0 };
      console.log(`✔ ${item.id} ${store} ${brl(r.pix)} / ${brl(r.card)} ${r.available ? '' : '(indisponível)'}`);
    } catch (e) {
      const manual = off.manual && off.manual.pix ? off.manual : null;
      cur = {
        ...(old || {}),
        store,
        url: off.url,
        itemId: item.id,
        ok: false,
        error: e.message,
        fetchedAt: nowIso,
        errorCount: (old?.errorCount || 0) + 1,
      };
      const tg = state.deals.find((d) => d.offerId === off.id && d.price && now - new Date(d.date || d.foundAt) < DEAL_TTL_MS);
      const cands = [
        manual && { at: manual.at, apply: { pix: manual.pix, card: manual.card || manual.pix, source: 'manual', manualAt: manual.at, installments: manual.installments || null } },
        tg && { at: tg.date || tg.foundAt, apply: { pix: tg.price, card: tg.card || tg.price, source: 'telegram', telegramAt: tg.date, telegramPost: tg.postUrl, telegramChannel: tg.channel, installments: null } },
      ].filter((c) => c && (!old?.lastOkAt || new Date(c.at) > new Date(old.lastOkAt)));
      const pick = cands.sort((x, y) => new Date(y.at) - new Date(x.at))[0];
      if (pick) Object.assign(cur, { available: true, ...pick.apply });
      if (cur.source === 'telegram' && tg?.title && (!cur.title || /^https?:/.test(cur.title))) cur.title = tg.title;
      if (!cur.title || /^https?:/.test(cur.title)) cur.title = off.title || cur.title || off.url;
      const via = { manual: ' (usando preço manual)', telegram: ` (usando preço do @${cur.telegramChannel})` }[cur.source] || '';
      console.log(`✘ ${item.id} ${store}: ${e.message}${via}`);
    }
    if (off.title && !cur.title) cur.title = off.title;
    state.offers[off.id] = cur;

    if (cur.pix != null && (cur.ok || cur.source === 'manual' || cur.source === 'telegram')) pushHistory('offers', off.id, cur.pix, cur.card);

    // alertas por oferta (só se já tínhamos uma leitura anterior boa)
    if (!firstRun && cur.ok && old?.pix != null) {
      const name = `${esc(item.name)} — ${storeName(store)}`;
      if (cur.available && old.available === false) {
        alerts.push(`✅ <b>Voltou ao estoque</b>\n${name}\n${esc(cur.title)}\n${fmtOffer(cur)}\n${off.url}`);
      } else if (cur.available && cur.pix <= old.pix * dropFactor) {
        const pct = (((old.pix - cur.pix) / old.pix) * 100).toFixed(1);
        alerts.push(`📉 <b>Baixou ${pct}%</b>: ${brl(old.pix)} → <b>${brl(cur.pix)}</b>\n${name}\n${esc(cur.title)}\n${fmtOffer(cur)}${cur.coupon ? `\n🏷 ${esc(cur.coupon.text)}` : ''}\n${off.url}`);
      }
      if (cur.coupon && !old.coupon) {
        alerts.push(`🏷 <b>Cupom apareceu</b> — ${name}\n${esc(cur.coupon.text)}${cur.coupon.priceWithCoupon ? `\nCom cupom: <b>${brl(cur.coupon.priceWithCoupon)}</b>` : ''}\n${off.url}`);
      }
    }
  }
}
for (const id of Object.keys(state.offers)) if (!liveOfferIds.has(id)) delete state.offers[id];
for (const id of Object.keys(history.offers)) if (!liveOfferIds.has(id)) delete history.offers[id];

// ---------------------------------------------------------------- 2) Melhor por peça + similares
const effective = (o) => Math.min(o.pix ?? Infinity, o.coupon?.priceWithCoupon ?? Infinity);
for (const item of config.items || []) {
  const is = (state.items[item.id] ||= {});
  const offers = (item.offers || []).map((o) => ({ id: o.id, ...state.offers[o.id] })).filter((o) => o.pix != null && o.available !== false);
  const best = offers.sort((a, b) => effective(a) - effective(b))[0];
  is.best = best ? { offerId: best.id, store: best.store, pix: effective(best), card: best.card } : null;
  if (best) {
    pushHistory('items', item.id, is.best.pix, is.best.card);
    if (!is.lowestEver || is.best.pix < is.lowestEver.pix) {
      if (is.lowestEver && !firstRun)
        alerts.push(`🏆 <b>Menor preço já visto</b> para ${esc(item.name)}: <b>${brl(is.best.pix)}</b> na ${storeName(best.store)} (antes: ${brl(is.lowestEver.pix)})\n${best.url}`);
      is.lowestEver = { pix: is.best.pix, at: nowIso, store: best.store };
    }
    // meta de preço
    if (item.targetPix && is.best.pix <= item.targetPix) {
      if (!is.targetAlerted && !firstRun)
        alerts.push(`🎯 <b>Meta atingida</b>: ${esc(item.name)} por <b>${brl(is.best.pix)}</b> (meta ${brl(item.targetPix)}) na ${storeName(best.store)}\n${best.url}`);
      is.targetAlerted = true;
    } else is.targetAlerted = false;
  }

  if (item.similar?.query) {
    try {
      const tracked = new Set((item.offers || []).map((o) => o.url.match(/produto\/(\d+)/)?.[1]).filter(Boolean));
      const found = (await kabumSearch(item.similar)).filter((s) => !tracked.has(s.url.match(/produto\/(\d+)/)?.[1]));
      is.similar = found;
      is.similarAt = nowIso;
      is.similarError = null;
      const cheaper = found.filter((s) => is.best && s.pix / (s.units || 1) <= is.best.pix * dropFactor);
      for (const s of cheaper.slice(0, 2)) {
        const key = `${s.url}@${s.pix}`;
        if (state.seenSimilar[key]) continue;
        state.seenSimilar[key] = nowIso;
        if (!firstRun)
          alerts.push(`🔎 <b>Similar mais barato</b> para ${esc(item.name)}\n${esc(s.title)}\n💸 Pix: <b>${brl(s.pix)}</b> · 💳 ${brl(s.card)} (KaBuM!)${s.units ? `\n📦 Kit com ${s.units}: <b>${brl(s.pix / s.units)}</b> cada` : ''}\nAtual melhor: ${brl(is.best.pix)}\n${s.url}`);
      }
    } catch (e) {
      is.similarError = e.message;
      console.log(`✘ similares ${item.id}: ${e.message}`);
    }
  } else delete is.similar;
}
for (const id of Object.keys(state.items)) if (!(config.items || []).some((i) => i.id === id)) delete state.items[id];
// limpa memória de similares com mais de 14 dias
for (const [k, t] of Object.entries(state.seenSimilar)) if (now - new Date(t) > 14 * 864e5) delete state.seenSimilar[k];

// ---------------------------------------------------------------- 3) Alertas das promoções novas
for (const { deal: d, item, alertable } of newDeals) {
  if (!settings.alertOnPromoPosts || !alertable) continue;
  const best = state.items[item.id]?.best;
  const good = d.offerId || d.price == null || !best || d.price <= best.pix;
  if (!good) continue;
  alerts.push(
    `📣 <b>Promo no @${esc(d.channel)}</b> — ${esc(item.name)}\n` +
      (d.offerId ? '🎯 <b>É exatamente o produto que você monitora!</b>\n' : '') +
      `${esc(d.title)}${d.store ? ` (${storeName(d.store)})` : ''}\n` +
      (d.price ? `💸 Pix/à vista: <b>${brl(d.price)}</b>${d.card ? ` · 💳 ${brl(d.card)}` : ''}${best ? `\n(seu melhor hoje: ${brl(best.pix)})` : ''}\n` : '') +
      (d.coupon ? `🏷 Cupom: <code>${esc(d.coupon)}</code>\n` : '') +
      `${d.resolvedUrl || d.link}`
  );
}

// mantém só os 80 mais recentes e só de peças que ainda existem
const itemIds = new Set((config.items || []).map((i) => i.id));
state.deals = state.deals.filter((d) => itemIds.has(d.itemId)).slice(0, 80);
for (const id of Object.keys(history.items)) if (!itemIds.has(id)) delete history.items[id];

// ---------------------------------------------------------------- 4) Alertas
if (firstRun || process.env.SEND_SUMMARY === 'true') {
  const ch = channelsConfigured();
  const lines = (config.items || []).map((i) => {
    const b = state.items[i.id]?.best;
    return `• ${esc(i.name)}: ${b ? `<b>${brl(b.pix)}</b> (${storeName(b.store)})` : 'sem preço ainda'}`;
  });
  const total = (config.items || []).reduce((a, i) => a + (state.items[i.id]?.best?.pix || 0) * (i.qty || 1), 0);
  const promos = state.deals.slice(0, 3).map((d) => `• ${esc(d.title)}: <b>${brl(d.price)}</b>${d.coupon ? ` · cupom <code>${esc(d.coupon)}</code>` : ''}`);
  alerts.push(
    `🖥️ <b>${firstRun ? 'Monitor do PC ativo!' : 'Resumo do monitor'}</b>\nChecando os preços a cada ~30 min.\n\n${lines.join('\n')}\n\n💰 Melhor combinação no Pix: <b>${brl(total)}</b>` +
      (promos.length ? `\n\n📣 Promos recentes:\n${promos.join('\n')}` : '')
  );
  console.log(firstRun ? 'Primeira rodada (linha de base).' : 'Resumo pedido.', 'Canais:', ch);
}
for (const a of alerts) {
  await notify(a);
  await sleep(400);
}

// ---------------------------------------------------------------- 5) Salvar
state.checkedAt = nowIso;
const meaningful = JSON.stringify({
  o: Object.entries(state.offers).map(([k, o]) => [k, o.pix, o.card, o.available, o.ok, o.coupon?.text, o.title]),
  i: state.items,
  d: state.deals.map((d) => d.postUrl),
  c: config,
});
const hash = createHash('sha1').update(meaningful).digest('hex');
const stale = !state.lastCommitAt || now - new Date(state.lastCommitAt) > 60 * 60 * 1000;
const commit = hash !== state.hash || stale;
state.hash = hash;
if (commit) state.lastCommitAt = nowIso;

await writeFile(P('state.json'), JSON.stringify(state, null, 1) + '\n');
await writeFile(P('history.json'), JSON.stringify(history) + '\n');
if (commit) await writeFile(new URL('.commit-needed', ROOT), hash);
console.log(`\n${alerts.length} alerta(s). ${commit ? 'Vai commitar.' : 'Sem mudança relevante.'}`);
