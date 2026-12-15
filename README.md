# ICT Signal Bot v2 — USDT.P Scalp + Telegram + AI + Self-Training

**Architecture (owner's choice):** Firebase Hosting + Firestore
(project trading-bot-f8868) for the dashboard/data, **GitHub private repo**
Actions as the runner (kill-zone schedule, fits the ~2,000 free
minutes/month), optional PC mode (`start-bot.bat`).

**Working hours (Sri Lanka, Mon-Fri):** runner starts **11:30 AM**, works
until **1:15 AM** — London kill zone 12:30-3:30 PM, New York 5:30-8:30 PM,
Silver Bullet 8:30-9:30 PM and 12:30-1:30 AM (winter). Full table in
`docs/SETUP.md` and the dashboard Plan tab.

**v2 features**
- Scans the liquid **USDT.P perpetual** universe (top 40 by volume) for
  **scalp** setups: 5m entry, 15m bias, manipulation-first ICT scoring.
- **Leverage x10-x50** suggested from stop distance (isolated, margin-risk %).
- **Telegram groups/channels added inside the dashboard** (Settings tab);
  owner-format messages: SIGNAL INCOMING, LONG/SHORT ENTRY, TP HIT, SL HIT
  with profit/loss % and leveraged %.
- **Virtual trade tracking**: one open trade per coin until TP/SL; TP1 moves
  stop to breakeven; every close is journaled.
- **News auto-capture** (CoinDesk/Cointelegraph/Decrypt RSS): high-impact
  headlines alert to Telegram and pause new entries 30 minutes.
- **AI approve/veto layer**: Google AI Studio (Gemini) key or an
  Anthropic/OpenAI-compatible provider; import models in Settings, choose
  the model; AI can veto, never invent entries. Keys only in GitHub Secrets.
- **Self-training**: virtual results -> win rate / avg R by score band,
  kill zone, direction; signal threshold adapts within 70-85 after 20+
  closed virtual trades; daily report to Telegram.

Setup step-by-step: `docs/SETUP.md`. UML: `docs/UML.md`. Plan: `docs/PLAN.md`.
Tests: `node test/engine.test.js && node test/v2.test.js`

---
# ICT Signal Bot — Manipulation Hunter (Firebase Free Plan)

An ICT signal bot built from the ICT Trading Complete Book: it does **not**
chase breakouts. It waits for **manipulation** (a liquidity sweep / Judas
swing / stop hunt), then demands confirmation before it will speak:

| Confirmation | Points |
|---|---|
| Manipulation: sweep of equal highs/lows or swing pool, close back inside | 18 (+7 strong rejection wick) |
| Market structure shift (MSS) after the sweep | 20 |
| Displacement candle | 10 |
| Fair value gap entry zone (or order block, 9) | 15 |
| Entry in discount (long) / premium (short) | 10 |
| OTE 62–79% retracement | 5 |
| HTF bias aligned | 10 |
| Inside a kill zone (London / New York / Silver Bullet) | 5 |
| SMT divergence vs correlated market (bonus) | +5 |

**Score ≥ 75 + MSS + entry zone = SIGNAL** (price in zone) or
**SETUP_FORMING** (limit-order idea, price approaching). 60–74 = WATCH.
Anything else = **NO TRADE**, with the exact list of what is missing.
Every signal carries entry zone, stop loss (beyond the sweep extreme),
TP1 at 2R, TP2 at opposing liquidity, RR, and an invalidation line.
Anti-trap filters: no chasing price that ran from the zone, weekend
warning, max-2-signals/day and stop-after-2-losses psychology rules.

## Why this architecture (the free-plan truth)

Firebase **Spark (free) has no Cloud Functions**, so nothing can run
24/7 inside Firebase for free. This project stays 100% free by splitting:

- **Firebase Hosting + Firestore** (Spark) — dashboard + signal journal.
- **GitHub Actions cron** (free) — runs `bot/run-signal.js` every 5 minutes,
  writes signals to Firestore and sends Telegram alerts.
- **Binance public market data** (free, no API key) — BTC, ETH, SOL and
  PAXG (gold proxy). The dashboard also runs the same engine in-browser
  and re-scans every minute while the tab is open.

GitHub cron can lag a few minutes and pauses after 60 days of repo
inactivity — acceptable for 15m ICT setups, not for scalping.

## Setup (about 15 minutes)

1. **Firebase**: the web config for project **trading-bot-f8868** is already
   plugged into `public/js/firebase-config.js`, and `.firebaserc` points at
   it. In the Firebase console, create a **Firestore database** (production
   mode, any region), then deploy from this folder:
   ```
   npm install -g firebase-tools
   firebase login
   firebase deploy           # hosting + firestore rules
   ```
   Your dashboard goes live at https://trading-bot-f8868.web.app
   Architecture/UML: `docs/UML.md` · Structure & roadmap: `docs/PLAN.md`
   (both also shown as tabs inside the dashboard).
2. **GitHub**: push this folder to a (private) GitHub repo. The workflow in
   `.github/workflows/signal-bot.yml` starts scanning automatically.
3. **Firestore from the runner** (optional but recommended): Firebase
   console → Project settings → Service accounts → Generate new private
   key. In GitHub → Settings → Secrets → Actions, add
   `FIREBASE_SERVICE_ACCOUNT_JSON` with the whole JSON as the value.
   Never commit this key to the repo.
4. **Telegram alerts** (optional): create a bot with @BotFather, add
   `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as GitHub secrets.

Test the engine any time: `node test/engine.test.js`
(synthetic equal-lows → Judas sweep → MSS → FVG scenario).

## Markets: what about XAUUSD / forex / NAS100?

ICT was built for forex and indices. Free, keyless, reliable candle data
for those barely exists, which is why v1 runs on crypto + gold proxy.
To add real XAUUSD / EURUSD / GBPUSD / NAS100, plug a free API key
(e.g. Twelve Data free tier) into a new adapter beside
`bot/run-signal.js` — the engine itself is market-agnostic and needs no
changes. Ask and it can be added as v2.

## Honest limits

- No bot finds "the exact point" with certainty. Manipulation detection
  is probabilistic; a sweep can be real continuation. That is why the
  stop loss and invalidation exist, and why most scans say NO TRADE.
- Backtest / paper-trade at least 100 setups before risking real money.
  Risk 0.5–1% per trade maximum. This is an education tool, not
  financial advice, and most retail traders lose money.
