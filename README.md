# 🖥️ Monitor do PC

Monitor de preços das peças do PC: lê KaBuM!, Pichau, Amazon e Mercado Livre a cada ~5 min, compara Pix × cartão,
procura similares mais baratos na KaBuM!, varre canais públicos de promoção no Telegram atrás de
cupons e manda alerta no Telegram (e opcionalmente WhatsApp). Tudo roda de graça, sem depender do seu computador:

| Parte | Onde roda |
| --- | --- |
| Robô (`scripts/scrape.mjs`) | GitHub Actions, `cron` a cada 5 min (repo público: minutos ilimitados; o GitHub às vezes atrasa ou pula rodadas) |
| Dados (`data/*.json`) | lista de peças no `main`, preços e histórico no branch `dados` |
| Painel (`dashboard/`) | Vercel: página + funções `/api` que guardam o token do GitHub |

## Configuração (uma vez só)

### 1. Bot do Telegram
1. No Telegram, fale com **@BotFather** → `/newbot` → escolha nome → copie o **token**.
2. Mande qualquer mensagem pro seu bot novo.
3. Abra `https://api.telegram.org/bot<TOKEN>/getUpdates` e copie o `chat.id`.
4. Em **Settings → Secrets and variables → Actions** do repositório, crie:
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
   - (opcional, WhatsApp) `CALLMEBOT_PHONE` e `CALLMEBOT_APIKEY`

### Mercado Livre (só se for monitorar links de lá)
O Mercado Livre não deixa robôs lerem o site e a API dele exige credenciais (grátis).
1. Entre em **developers.mercadolivre.com.br** com sua conta → **Minhas aplicações → Criar aplicação**.
2. Preencha nome e descrição; em *URI de redirect* coloque o endereço do painel
   (`https://monitor-pc-mauve.vercel.app`); escopo **read** basta. Salve.
3. Copie o **Client ID** e a **Secret Key** pros segredos do repositório (mesmo lugar do Telegram):
   - `ML_CLIENT_ID`
   - `ML_CLIENT_SECRET`

Sem isso, links do Mercado Livre aparecem com aviso e usam ✏️ preço manual ou o preço de posts do Telegram.

### 2. Painel (Vercel) — o token do GitHub fica só no servidor
1. Crie um token em **GitHub → Settings → Developer settings → Fine-grained tokens**:
   - Repository access: **só este repositório**
   - Permissions: **Contents: Read and write** e **Actions: Read and write**
2. Na Vercel: projeto **monitor-pc → Settings → Environment Variables**, crie (ambiente *Production*):
   - `GITHUB_TOKEN` = o token acima
   - `DASHBOARD_PASSWORD` = a senha que você vai usar pra entrar no painel
3. Em **Deployments**, no último deploy: **⋯ → Redeploy** (variáveis novas só valem depois disso).

O navegador nunca vê o token: o painel fala com as funções `dashboard/api/*` da Vercel, que usam o token
lá no servidor. Entrar no painel pede a senha e cria uma sessão de 30 dias (cookie HttpOnly).
Trocar a senha ou o token derruba todas as sessões abertas.

### 3. Disparo de reserva (cron-job.org)
O agendamento do GitHub atrasa, pula rodadas e às vezes demora horas pra começar. Por isso um agendador
externo grátis chama o painel a cada 5 min, e o painel manda o GitHub rodar o robô
(`dashboard/api/tick.js`; ele não dispara se o robô já estiver rodando ou tiver rodado há menos de 2 min).
1. Gere uma chave aleatória de 24+ caracteres (gerador de senhas, ou `openssl rand -hex 24` no Terminal).
2. Na Vercel, crie a variável `TICK_KEY` com essa chave e faça **Redeploy**.
3. Em **cron-job.org**, crie uma conta e um *cronjob*:
   - URL: `https://monitor-pc-mauve.vercel.app/api/tick`
   - Agendamento: a cada 5 minutos
   - Em *Advanced → Headers*: `Authorization` = `Bearer <a chave>`
   - Use **Test run**: a resposta deve ser `{"ok":true}` ou `{"skipped":…}`. `401` = chave errada; `503` = falta `TICK_KEY`.

## Como usar o painel
- **+ Nova peça**: nome, links (um por linha), palavras pra achar promoção no Telegram e termo de busca de similares (com "branca" ou "branco" no termo, só entram peças brancas).
- **Colar link de outra loja**: adiciona a mesma peça em outra loja, pra comparar o carrinho por loja.
- **+ monitorar** nos similares: passa a acompanhar aquele produto.
- **✏️**: preço manual (pra quando a loja bloquear o robô).
- **🎯 meta**: avisa quando o Pix chegar no valor.
- **⟳ Verificar agora**: roda o robô na hora.

## Alertas
- 📉 preço caiu (≥ `minDropPercent`, padrão 2%)
- 🏆 menor preço já visto · 🎯 meta atingida · ✅ voltou ao estoque
- 🏷 cupom apareceu na página (Amazon)
- 🔎 similar mais barato na KaBuM!
- 📣 post de promoção/cupom no Telegram que cita sua peça

## Limitações honestas
- **Cupons não são “testados” no carrinho**: isso exigiria logar na sua conta da loja. O robô mostra o
  código e o preço anunciado no post, e detecta os cupons “clicáveis” da Amazon.
- **Pichau** bloqueia o robô quando ele roda no GitHub. Contorno: o robô lê o canal oficial **@pichauofertas**
  no Telegram, segue o link curto (`pruuu.me`) só até descobrir pra qual produto ele aponta (sem abrir a Pichau)
  e, se for um produto que você monitora, usa o preço do post por 24h (📣 no painel). Fora das promoções,
  use ✏️ preço manual.
- **Mercado Livre** só é lido com as credenciais da seção de configuração. O preço do anúncio vale pra Pix e
  cartão (o Mercado Livre não costuma dar desconto no Pix). Links curtos (`meli.la`, `mercadolivre.com/sec/…`)
  colados no painel são resolvidos pelo robô.
- **Amazon** às vezes pede captcha; a próxima rodada costuma passar.
- O preço no cartão da KaBuM! considera até 10x sem juros. Frete não está incluso.

## Rodar local
```bash
DRY_RUN=1 node scripts/scrape.mjs   # não envia alertas
python3 -m http.server 8765         # e abra http://localhost:8765/dashboard/?local
```

## Onde ficam os dados

- `main`: código e a lista de peças (`data/config.json`, editada pelo painel).
- `dados`: preços (`data/state.json`) e histórico (`data/history.json`), gravados pelo robô a cada rodada. Assim os commits automáticos não poluem o `main`.
