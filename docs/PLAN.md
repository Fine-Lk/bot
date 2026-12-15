# ICT Signal Bot — Structure & Plan

Firebase project: **trading-bot-f8868** (Spark / free plan).
Rule for every phase: stay free, keep the engine honest (NO TRADE is a
valid answer), and keep `docs/UML.md` in sync with the code.

## Project structure

```
ict-signal-bot/
├── public/                     Firebase Hosting (free)
│   ├── index.html              Dashboard UI: decision, chart, watchlist,
│   │                           journal, Architecture (UML) + Plan tabs
│   └── js/
│       ├── ict-engine.js       THE BRAIN — pure ICT logic, no dependencies.
│       │                       Same file runs in browser and in Node.
│       ├── app.js              UI logic, chart drawing, Firestore journal
│       └── firebase-config.js  trading-bot-f8868 web config
├── bot/
│   ├── run-signal.js           24/7 runner (GitHub Actions cron)
│   └── package.json            firebase-admin (Firestore writes)
├── .github/workflows/
│   └── signal-bot.yml          cron */5 — free server substitute,
│                               because Spark has no Cloud Functions
├── test/engine.test.js         Synthetic manipulation scenario test
├── docs/
│   ├── UML.md                  Use case, component, class, sequence,
│   │                           activity, state diagrams (Mermaid)
│   └── PLAN.md                 This file
├── firebase.json               Hosting + Firestore rules wiring
├── firestore.rules             Read journal, append-only signals
└── .firebaserc                 default project: trading-bot-f8868
```

## Design decisions (why it is built this way)

1. **One engine, two runtimes.** `ict-engine.js` has zero dependencies and
   no DOM/Node APIs, so the browser dashboard and the cron runner can
   never disagree about a signal.
2. **Free-plan honesty.** Spark = Hosting + Firestore + Auth only.
   Scheduling lives on GitHub Actions; alerts live on Telegram/browser.
   Nothing in the design secretly needs Blaze.
3. **Manipulation first.** The engine cannot produce a signal without a
   liquidity sweep. Breakout chasing is impossible by construction.
4. **Score, don't guess.** Every ICT confirmation from the book is a
   weighted, named check. The UI shows present AND missing checks, so
   the trader learns the model while using the bot.
5. **Append-only journal.** Firestore rules forbid editing/deleting
   signals from the web — the track record cannot be quietly rewritten.

## Roadmap

### Phase 1 — Live on free plan (now)
- [x] ICT engine: pools, manipulation, MSS, displacement, FVG/OB, OTE,
      premium/discount, HTF bias, kill zones (SL + NY time), SMT bonus
- [x] Dashboard UI/UX: decision card, candlestick chart with entry zone /
      SL / TP / liquidity lines, 4-symbol watchlist, journal, UML + Plan tabs
- [x] Firebase config plugged in (trading-bot-f8868)
- [ ] Owner: create Firestore database in console, `firebase deploy`
- [ ] Owner: push to GitHub, add service-account + Telegram secrets

### Phase 2 — USDT.P scalp + Telegram + AI + self-training (v2, done)
- [x] Liquid USDT.P perpetual universe scanner (top 40), 5m scalp / 15m bias
- [x] Leverage x10-x50 from stop distance; virtual trade tracking with
      one-open-trade-per-coin lock, TP1 breakeven, TP/SL Telegram updates
- [x] Telegram groups/channels managed inside dashboard Settings
- [x] News auto-capture (RSS) + high-impact entry pause
- [x] AI approve/veto: Gemini (Google AI Studio) or Anthropic/OpenAI-
      compatible provider, model import + choice in Settings
- [x] Self-training from virtual results, bounded threshold adaptation
- [ ] Previous day/week high-low pools, session high/low pools
- [ ] XAUUSD / forex / NAS100 adapter (free API key) if owner wants it

### Phase 3 — Proof, not promises
- [ ] Backtest mode: replay history, report win rate / RR / drawdown
      per model (Silver Bullet, Judas, OTE) and per kill zone
- [ ] Paper-trading journal with outcome tracking (TP/SL auto-resolved)
- [ ] Weekly performance summary written to Firestore

### Phase 4 — Personalisation
- [ ] Firebase Auth login, per-user watchlist + risk settings
- [ ] Position-size calculator from account balance + risk %
- [ ] Sinhala signal explanations toggle in the UI

## Risk rules baked into the product

- Signal threshold 75/100; below that the bot says WATCH or NO TRADE.
- Stop loss always beyond the sweep extreme; invalidation stated.
- Max 2 signals taken per day; stop after 2 losses (psychology lockout).
- Education tool, not financial advice. Demo/backtest 100 setups first.
