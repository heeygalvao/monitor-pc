// Envio de alertas: bot do Telegram (principal) e WhatsApp via CallMeBot (opcional).
// Credenciais vêm dos Secrets do GitHub (variáveis de ambiente), nunca do repositório.

const { TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, CALLMEBOT_PHONE, CALLMEBOT_APIKEY, DRY_RUN } = process.env;

export function channelsConfigured() {
  return { telegram: !!(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID), whatsapp: !!(CALLMEBOT_PHONE && CALLMEBOT_APIKEY) };
}

export async function notify(message) {
  if (DRY_RUN) {
    console.log('\n[ALERTA - dry run]\n' + message + '\n');
    return;
  }
  const jobs = [];
  if (TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID) {
    jobs.push(
      fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: TELEGRAM_CHAT_ID,
          text: message,
          parse_mode: 'HTML',
          disable_web_page_preview: false,
        }),
      }).then(async (r) => {
        if (!r.ok) console.error('Telegram falhou:', r.status, (await r.text()).slice(0, 200));
      })
    );
  }
  if (CALLMEBOT_PHONE && CALLMEBOT_APIKEY) {
    const plain = message.replace(/<[^>]+>/g, '');
    const u = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(CALLMEBOT_PHONE)}&apikey=${encodeURIComponent(CALLMEBOT_APIKEY)}&text=${encodeURIComponent(plain)}`;
    jobs.push(fetch(u).then((r) => !r.ok && console.error('CallMeBot falhou:', r.status)));
  }
  if (!jobs.length) console.log('[alerta sem canal configurado]\n' + message);
  await Promise.allSettled(jobs);
}

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
