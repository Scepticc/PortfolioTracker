# Meridian

*See every angle.* A personal portfolio tracker

A private tracker for stocks, ETFs and crypto that runs entirely on Cloudflare. It works as an app on iPhone (Face ID) and on a MacBook (Touch ID).

- **Portfolio**: total value in **EUR or USD**. In USD mode, the EUR equivalent is shown in small text. It also shows today's change, unrealized and realized P/L, an equity chart (1D to ALL), allocation, and holdings with sparklines.
- **Brokers and cash**: tag each transaction with a broker (Saxo, Bolero…), see value, P/L and cash per broker and filter holdings by broker. Track uninvested cash per broker and currency, and let buys and sells update it automatically.
- **Editing**: tap any transaction to change it. Edits are checked so you can never sell more than you held at that time.
- **Backup and restore**: download a JSON backup or restore one in Account. A weekly automatic backup is kept in Cloudflare (last 8). Backups never include your password, PIN or passkeys.
- **Analytics**: value against net invested, time-weighted return against the S&P 500, MSCI World and Bitcoin, a drawdown chart, a monthly returns heatmap, a holdings treemap, risk-vs-return bubbles, a P/L contribution waterfall, a correlation matrix, and stats (CAGR, volatility, Sharpe ratio, max drawdown, beta, best and worst day).
- **Analytics, continued**: the currency effect (how much of your P/L came from exchange rates and how much from prices), rolling volatility, Sharpe ratio and correlation, a daily P/L calendar, and a money-flow (Sankey) diagram.
- **Plan**: a Monte Carlo projection cone with goal probability, a rebalancing helper (by asset class or per asset, cash-only or full rebalance, allocation history), and a Box 3 overview with values on each 1 January, a tax estimate and CSV export.
- **Asset charts**: candlesticks with volume, SMA 20/50, Bollinger bands, RSI 14 and MACD (each can be switched on or off), plus price-alert levels drawn on the chart. Tap **Add alert** and then a price on the chart to set an alert there.
- **Markets**: search any stock, ETF or crypto, keep a watchlist, and see 24h movers.
- **News**: headlines for your holdings and watchlist (filter per asset), events (big moves, 1-year highs and lows, recent and estimated dividends, fired alerts), a market snapshot (S&P 500, Nasdaq, AEX, Euro Stoxx 50, Bitcoin, EUR/USD, gold, US 10-year yield) and general market news.
- **Flow** (from a crypto's asset page): a live order-book heatmap, net delta, liquidity walls, largest trades and the trade tape for crypto pairs (from Kraken's public API).
- **Quant desk** (Agents tab): daily technical analysis of your starred assets, and optionally your holdings. Five factors (trend, momentum, entry timing, relative strength, 52-week range) give a score from −100 to +100 and a Strong buy / Buy / Hold / Weak / Avoid signal. Each card shows its reasons, an entry zone, a stop-loss and target from ATR, a position size that risks 1% of the portfolio (capped at 20%), and a 2-year backtest of the signal. A push notification arrives when an asset turns to Buy. **Quant agents** (Agents → New agent → "gets a quant Buy signal, score ≥", or the **Agent** button on a card) watch one asset and notify you when its score reaches your threshold (15 = Buy, 40 = Strong buy). These are mechanical signals, not financial advice.
- **Agents**: price alerts such as "Ping me if XMR drops below 600". They're checked every 5 minutes by a cron job, even when the app is closed, and can optionally send to Telegram.
- **Account**: currency, hide balances, auto-lock, passkeys, password, active sessions, security log, and CSV export.

You enter transactions by hand (buy, sell, transfer in, transfer out). **Prices are live**: Yahoo Finance covers stocks, ETFs on US and EU exchanges (e.g. `VWCE.DE`, `ASML.AS`), crypto pairs and FX rates. Each transaction stores the historical USD and EUR exchange rate for its date, so profit and loss is correct in both currencies.

## Stack

| Part | Cloudflare product |
|---|---|
| React app (PWA) + API | One **Worker** with static assets (`worker/`, `src/`) |
| Data | **D1** (SQLite): `migrations/0001_init.sql` |
| Price cache, login challenges | **KV** |
| Alerts, cleanup | **Cron Trigger** (every 5 min) |
| Outer gate (recommended) | **Cloudflare Access** (Zero Trust, free) |

## Security model

1. **Passkeys (WebAuthn)** for Face ID / Touch ID, with `userVerification: required`. Biometrics never leave your device; the server only stores a public key.
2. **Password, optionally with a TOTP code** as the fallback. The authenticator code can be switched on or off under Account → Security. Passwords are hashed with PBKDF2-SHA256 (100k iterations, random salt), and a TOTP code can't be used twice.
3. **Single owner.** The first setup requires a `SETUP_TOKEN` secret, so nobody can claim your instance before you. After setup, no more accounts can be created.
4. **Sessions** use a random 256-bit token in a `__Host-` cookie (`Secure`, `HttpOnly`, `SameSite=Strict`). Only its SHA-256 hash is stored. Sessions last at most 7 days, expire after the auto-lock idle time, and the token is rotated on every login. Any session can be revoked from Account.
5. **Step-up re-auth.** Adding or removing passkeys and changing your password require a Face ID or password check from the last 5 minutes.
6. **Rate limiting.** 5 failed logins per IP, or 20 in total, within 15 minutes triggers a lockout. Every attempt is written to the security log.
7. **CSRF.** Every write must come from the same origin and use a JSON body.
8. **Headers.** A strict CSP with no inline scripts and no third-party origins, plus HSTS (preload), `frame-ancestors 'none'`, COOP/CORP, a Permissions-Policy and `noindex`.
9. **App lock with PIN or Face ID.** The full sign-in lasts a week. In between, the app locks when you close it or after inactivity (your choice), and the server then refuses every data request until you unlock with Face ID or a 4–8 digit PIN. The PIN is hashed, only works on a device already signed in that week, and five wrong attempts sign the device out.
10. **Client side.** The app auto-locks after inactivity (1, 5, 15 or 30 min). The screen is blurred in the app switcher, and a hide-balances mode is available.
11. **Cloudflare Access (optional but recommended).** Only your email can reach the site at all. If you set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, the Worker also verifies the Access JWT itself.

## Deploy (one time, about 15 minutes)

You need a free Cloudflare account and Node 20+.

```bash
npm install
npx wrangler login
```

Create the database and KV namespace, then paste the printed ids into `wrangler.jsonc` (`"database_id"` under `d1_databases`, `"id"` under `kv_namespaces`):

```bash
npx wrangler d1 create portfoliotracker
npx wrangler kv namespace create CACHE
```

Create the schema in the remote database:

```bash
npm run db:migrate:remote
```

Set the one-time setup token. Use a long random string and keep it somewhere safe until setup is done:

```bash
openssl rand -base64 32
npx wrangler secret put SETUP_TOKEN
```

Build and deploy:

```bash
npm run deploy
```

Open the URL that wrangler prints, enter the setup token, choose a password, scan the QR code with your authenticator app, then tap **Enable Face ID**.

After setup you can delete the token (`npx wrangler secret delete SETUP_TOKEN`). It's only accepted while no account exists.

### Recommended Cloudflare hardening

1. **Custom domain.** In the dashboard go to Workers → *portfolio-tracker* → Settings → Domains & Routes → add a custom domain, e.g. `portfolio.yourdomain.com`. Then set `"workers_dev": false` in `wrangler.jsonc` and redeploy, so the `*.workers.dev` URL (which Access doesn't cover) is turned off.
2. **Cloudflare Access.** Go to Zero Trust → Access → Applications → *Self-hosted*. Use your custom domain, a policy of *Allow → Emails → your email*, and the One-time PIN login method (or Google/Apple). Copy the **Application Audience (AUD) tag**, put it and your team domain (`yourteam.cloudflareaccess.com`) into `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN` in `wrangler.jsonc`, and redeploy.
   *Passkeys keep working behind Access. Access is just the first lock on the door.*
3. **WAF rate limiting rule.** Under Security → WAF → Rate limiting rules (one rule is free), match URI path starts with `/api/auth/login` and block above 10 requests per 10 s per IP.
4. **SSL/TLS.** Turn on *Always Use HTTPS*, set *Minimum TLS* to 1.2, and enable HSTS.
5. **Bot Fight Mode.** Turn it on under Security → Bots.

### Push notifications

Open **Agents → Notifications → Turn on** on each device. On iPhone, first add the app to your Home Screen (Safari → Share → Add to Home Screen) and open it from there. No setup is needed on Cloudflare: the Worker creates its own VAPID keys on first use and stores them in KV.

### Optional: Telegram alerts

Create a bot with @BotFather, send it a message, and get your chat id from `https://api.telegram.org/bot<TOKEN>/getUpdates`. Then:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
```

```bash
npx wrangler secret put TELEGRAM_CHAT_ID
```

## Install as an app

- **iPhone:** open the site in Safari → Share → *Add to Home Screen*. It opens full-screen and unlocks with Face ID.
- **MacBook:** in Safari use File → *Add to Dock*, or in Chrome use the install icon in the address bar. It unlocks with Touch ID. On wide screens the app switches to a desktop layout with a sidebar and multiple columns.
- You can add a passkey for each device under Account → Passkeys → *+ Add*. An iCloud Keychain passkey also syncs between your iPhone and Mac.

## Local development

```bash
cp .dev.vars.example .dev.vars
```

```bash
npm run db:migrate:local
```

```bash
npm run dev
```

Then open http://localhost:5173. `MOCK_PRICES=1` in `.dev.vars` uses synthetic prices so you can work offline. Remove it to use live data. The setup token for local development is the one in `.dev.vars`.

## Tests

```bash
npm test
```

The suite has 68 tests. Unit tests cover average cost and P/L, the never-sell-more-than-held rule, cash moves, indicators, quant thresholds, TOTP (the official RFC 6238 test vectors), password hashing, and Web Push encryption checked against Node's crypto. API tests run the real Worker against a local D1 and KV: setup, CSRF, rate limiting, code replay, PIN lock, transactions, cash, backup and restore, analytics, quant and health. GitHub Actions runs type-check, tests and build on every push (`.github/workflows/ci.yml`).

## Notes and limits

- **Data health:** Account → Data health tests every source live and lists recent errors. If live prices fail, the app keeps working with the last known prices and shows a banner.
- **Free-plan friendly caching:** short-lived data is cached in memory and in Cloudflare's edge cache; KV (1,000 writes a day on the free plan) is only used for long-lived data.
- **Database upgrades are automatic.** New columns and tables are added by the Worker itself the first time it runs after an update, so you never need to paste SQL into the D1 console.

- Yahoo Finance's public endpoints are unofficial. Responses are cached (quotes for 60 s, history for up to 6 h) to stay well under their limits. If Yahoo ever blocks requests, `worker/prices.ts` is the single place to swap in another provider such as Twelve Data, Finnhub or CoinGecko.
- Cost basis uses the **average-cost** method, and fees are added to cost.
- Flow (order book) is available for crypto pairs listed on Kraken against USD.
