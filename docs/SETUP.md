# Setup — Firebase Hosting + GitHub Private Repo

Architecture: **Firebase** (Hosting dashboard + Firestore) for the app,
**GitHub private repository** (Actions) for the 24/7 runner. Firebase Spark
has no Cloud Functions, so the runner cannot live inside Firebase for free.

## Bot working hours (Sri Lanka time, Monday–Friday)

Runner starts **11:30 AM**, works until **1:15 AM** (kill zones only, to fit
the private-repo free allowance of ~2,000 Actions minutes/month).

| Kill zone | Winter (Dec–Mar) | Summer (Mar–Nov) |
|---|---|---|
| London | 12:30 PM – 3:30 PM | 11:30 AM – 2:30 PM |
| New York | 5:30 PM – 8:30 PM | 4:30 PM – 7:30 PM |
| Silver Bullet AM | 8:30 PM – 9:30 PM | 7:30 PM – 8:30 PM |
| London Close | 8:30 PM – 10:30 PM | 7:30 PM – 9:30 PM |
| Silver Bullet PM | 12:30 AM – 1:30 AM | 11:30 PM – 12:30 AM |
| Asia | 6:30 AM – 10:30 AM (resting) | 5:30 AM – 9:30 AM (resting) |

## Step 1 — Firebase (hosting + database)

1. Firebase console → project **trading-bot-f8868** → Firestore Database →
   Create database (production mode).
2. On your PC, in this folder:
   ```
   npm install -g firebase-tools
   firebase login
   firebase deploy
   ```
   Dashboard: https://trading-bot-f8868.web.app
3. Project settings → Service accounts → Generate new private key.
   Keep the JSON file safe — it goes into GitHub Secrets in Step 2.

## Step 2 — GitHub private repository

1. github.com → New repository → name `ict-signal-bot` → **Private** → Create.
2. Push this folder:
   ```
   git init
   git add .
   git commit -m "ICT Signal Bot v2"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/ict-signal-bot.git
   git push -u origin main
   ```
   (`.gitignore` already excludes `.env`, state and settings files.)
3. Repo → Settings → Secrets and variables → Actions → New repository secret:
   - `FIREBASE_SERVICE_ACCOUNT_JSON` — whole service-account JSON.
     This is the ONLY secret GitHub needs: it is the runner's key to
     Firestore, where every other key is entered inside the website.
   - (Optional fallbacks if you prefer: `TELEGRAM_BOT_TOKEN`,
     `GEMINI_API_KEY`, or `AI_PROVIDER`/`AI_API_KEY`/`AI_BASE_URL`/`AI_MODEL`.
     Website-entered values win over these.)
4. Repo → Actions tab → enable workflows → run **ICT Signal Bot** once with
   "Run workflow" to test. After that the schedule runs it automatically.

## Step 3 — Telegram group/channel (inside the system)

1. Create the bot with @BotFather. Dashboard → Settings → paste the bot
   token into **"Telegram bot token"** and save — inside the website,
   write-only, never in code.
2. Add the bot to your group/channel as **admin** (Post messages permission).
3. Dashboard → **Settings** → Telegram groups → add name + chat ID
   (`@yourchannel` for public channels, `-100xxxxxxxxxx` for private groups)
   → choose signals/updates/news → Add. A test message arrives on the next
   runner cycle.

## Step 4 — AI model (optional)

Dashboard → Settings → AI: choose Google AI Studio (Gemini) or your
Anthropic-compatible provider, paste the API key **inside the website**,
**Import models**, choose the model, Save. The key is stored write-only in
Firestore (`settings/ai` — web reads are forbidden by rules); only the
runner reads it via the service account and uses that model to
approve/veto each engine signal. No key ever goes in code.

## Safety rules

- Real API keys/tokens live ONLY in GitHub Secrets (or `bot/.env` on your PC).
  Never in chat, never committed — private repo or not.
- Leverage x10–x50 is suggested from stop distance; liquidation can still
  happen with fees/funding. Isolated margin, risk 0.5–1% per trade.
- Virtual (paper) tracking first. Self-training needs 20+ closed virtual
  trades before it adjusts the threshold. Not financial advice.
