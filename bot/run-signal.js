/*
 * ICT Signal Bot runner — one scan cycle, three runtimes:
 *   PC mode        node bot/local-runner.js   (no GitHub, double-click .bat)
 *   Cloudflare     cloudflare/worker.js       (free cloud, no GitHub)
 *   GitHub Actions .github/workflows          (optional)
 * Firebase Spark has no Cloud Functions, so scheduling lives in one of
 * these. Firestore (trading-bot-f8868) holds state, Telegram groups added
 * in the dashboard, the signal journal and learning stats.
 *
 * Cycle: news capture -> follow virtual trades (TP/SL updates) ->
 * self-training threshold -> scan USDT.P perpetual universe for scalp
 * setups -> AI approve/veto (optional) -> open virtual trade + Telegram.
 * One open trade per coin until TP/SL closes it.
 */
const { analyze } = require('../public/js/ict-engine.js');
const market = require('./lib/market');
const telegram = require('./lib/telegram');
const tracker = require('./lib/tracker');
const news = require('./lib/news');
const ai = require('./lib/ai');
const learning = require('./lib/learning');
const { createStore } = require('./lib/store');

async function runOnce(env, kv) {
  env = env || (typeof process !== 'undefined' ? process.env : {});
  const now = new Date();
  const store = createStore(env, kv);
  const state = await store.loadState();
  state.lastRunnerAt = now.toISOString();
  state.lastRunnerKind = store.kind;
  const destinations = await store.loadDestinations();

  // Sync active browser-created entrySignals & preWatches into backend state so
  // the cloud runner follows them up even after the user closes the site/PC.
  const cloudEntrySignals = await store.loadEntrySignals().catch(() => []);
  for (const es of cloudEntrySignals) {
    if (!es || !es.id || !es.symbol) continue;
    if (es.status !== 'RUNNING' && es.status !== 'PROFIT_TP1') continue;
    if (state.trades.some(t => t.id === es.id) || tracker.hasOpenTrade(state.trades, es.symbol)) continue;
    state.trades.push({
      id: es.id,
      symbol: es.symbol,
      direction: es.direction,
      status: 'OPEN',
      entry: es.entry,
      entryZone: es.entryZone || { low: es.entry, high: es.entry },
      stopLoss: es.stopLoss,
      originalStopLoss: es.originalStopLoss || es.stopLoss,
      takeProfits: es.takeProfits || [],
      leverage: es.leverage || 10,
      score: es.score || 75,
      grade: es.grade || 'A',
      killZone: es.killZone || [],
      manipulation: es.manipulation || null,
      tp1Hit: !!es.tp1Hit,
      beMoved: !!es.beMoved,
      tradeType: es.tradeType || 'SCALP',
      livePrice: es.livePrice || es.entry,
      replyIds: es.replyIds || {},
      openedAt: es.openedAt || now.toISOString(),
      updatedAtMs: es.updatedAtMs || now.getTime(),
      expiresAt: new Date(now.getTime() + 2 * 3600 * 1000).toISOString(),
      closedAt: null,
      result: null,
      rMultiple: null,
      pnlPercent: 0,
      leveragedPnlPercent: es.roi || 0
    });
  }
  const cloudPreWatches = await store.loadPreWatches().catch(() => []);
  state.pendingPreAlerts = state.pendingPreAlerts || [];
  for (const pw of cloudPreWatches) {
    if (!pw || !pw.symbol) continue;
    if (state.pendingPreAlerts.some(w => w.symbol === pw.symbol)) continue;
    state.pendingPreAlerts.push({
      id: pw.id || pw.symbol,
      symbol: pw.symbol,
      direction: pw.direction,
      tradeType: pw.tradeType || 'SCALP',
      entry: pw.entry,
      entryZone: pw.entryZone,
      stopLoss: pw.stopLoss,
      takeProfits: pw.takeProfits || [],
      rr: pw.rr || 2,
      leverage: pw.leverage || 10,
      score: pw.score || 75,
      grade: pw.grade || 'A',
      replyIds: pw.replyIds || {},
      createdAt: pw.createdAt ? new Date(pw.createdAt).toISOString() : now.toISOString()
    });
  }

  function toEntrySignalDoc(t) {
    const st = t.result === 'WIN_TP2' ? 'ALL_DONE'
      : (t.result === 'LOSS_SL' ? 'LOSS'
      : (t.result === 'WIN_TP1_BE' ? 'CLOSED_BE'
      : (t.tp1Hit ? 'PROFIT_TP1' : 'RUNNING')));
    return {
      id: t.id,
      symbol: t.symbol,
      direction: t.direction,
      leverage: t.leverage || 10,
      entry: t.entry,
      livePrice: t.livePrice || t.entry,
      stopLoss: t.beMoved || t.tp1Hit ? t.entry : (t.originalStopLoss || t.stopLoss),
      originalStopLoss: t.originalStopLoss || t.stopLoss,
      takeProfits: t.takeProfits || [],
      tp1Hit: !!t.tp1Hit,
      beMoved: !!t.beMoved,
      status: st,
      roi: t.leveragedPnlPercent != null ? t.leveragedPnlPercent : 0,
      tradeType: t.tradeType || 'SCALP',
      replyIds: t.replyIds || {},
      openedAt: t.openedAt,
      updatedAtMs: t.updatedAtMs || now.getTime()
    };
  }
  // Keys entered inside the website (Firestore settings) win over env.
  const token = (await store.loadTelegramToken().catch(() => null)) ||
    env.TELEGRAM_BOT_TOKEN;
  const log = [];
  const say = m => { console.log(m); log.push(m); };

  // Dashboard "Send test" requests for Telegram groups.
  for (const g of await store.clearTestRequests()) {
    await telegram.sendTo(g.chatId,
      '✅ ICT Signal Bot connected to "' + (g.name || g.chatId) +
      '". Signals, TP/SL updates and news alerts will arrive here.', token);
    say('Telegram test sent to ' + (g.name || g.chatId));
  }

  const aiConfig = ai.configFromSettings(
    await store.loadAiConfig().catch(() => null)) || ai.configFromEnv(env);
  const slDay = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });

  // 1) News auto-capture + AI analysis (every 15 min to save subrequests; Telegram news alerts disabled).
  const activeSyms = [
    ...state.trades.filter(t => t.status === 'OPEN' || t.status === 'PENDING').map(t => t.symbol),
    ...(state.pendingPreAlerts || []).map(w => w.symbol)
  ];
  let headlines = [];
  const lastNewsAtMs = state.lastNewsAt ? new Date(state.lastNewsAt).getTime() : 0;
  if (now.getTime() - lastNewsAtMs >= 15 * 60 * 1000) {
    try {
      state.lastNewsAt = now.toISOString();
      headlines = await news.fetchNews(180);
      for (const item of headlines) {
        if (state.seenNews.includes(item.id)) continue;
        state.seenNews.push(item.id);
        if (!news.isRelevantNews(item, activeSyms)) continue;
        if (aiConfig) {
          const aiNews = await ai.summarizeNews(item, aiConfig);
          if (aiNews) Object.assign(item, aiNews);
        }
        await store.saveNews(item).catch(() => {});
        if (item.impactLevel === 'High' || item.impactLevel === 'Medium') {
          const delay = item.delayMinutes || (item.impactLevel === 'High' ? 30 : 10);
          if (item.impactLevel === 'High') {
            state.newsPauseUntil = new Date(now.getTime() + delay * 60000).toISOString();
          }
          say(item.impactLevel.toUpperCase() + ' NEWS captured (Telegram muted): ' + item.title);
        }
      }
      state.seenNews = state.seenNews.slice(-300);
    } catch (e) { say('News capture failed: ' + e.message); }
  }
  const newsPaused = state.newsPauseUntil && now < new Date(state.newsPauseUntil);

  // 2) Follow virtual trades: TP1 -> breakeven update, TP2/SL -> close.
  for (const trade of state.trades.filter(t => t.status === 'OPEN' || t.status === 'PENDING')) {
    try {
      const price = await market.price(trade.symbol);
      const ev = tracker.advance(trade, price, now);
      if (trade.status === 'OPEN' || (ev && trade.result !== 'EXPIRED' && trade.result !== 'INVALIDATED')) {
        await store.saveEntrySignal(toEntrySignalDoc(trade)).catch(() => {});
      }
      if (!ev) continue;
      if (ev.type === 'FILLED') {
        await telegram.broadcast(destinations, 'update',
          telegram.updateMessage(trade, 'Entry filled at ' + telegram.fmt(price) +
            '. Virtual trade is live.'), token, trade.replyIds);
      } else if (ev.type === 'BE_MOVE') {
        await telegram.broadcast(destinations, 'update',
          telegram.beMoveMessage(trade, price), token, trade.replyIds);
      } else if (ev.type === 'TP1') {
        await telegram.broadcast(destinations, 'update',
          telegram.tpHitMessage(trade, 1, price), token, trade.replyIds);
      } else if (ev.type === 'WIN_TP2') {
        await telegram.broadcast(destinations, 'update',
          telegram.tpHitMessage(trade, 2, price), token, trade.replyIds);
      } else if (ev.type === 'LOSS_SL') {
        await telegram.broadcast(destinations, 'update',
          telegram.slHitMessage(trade, price), token, trade.replyIds);
      } else if (ev.type === 'WIN_TP1_BE') {
        await telegram.broadcast(destinations, 'update',
          telegram.updateMessage(trade, (trade.tp1Hit ? 'TP1 was hit (Profit Trade)' : 'SL was moved to Breakeven (15%–20% rule)') +
            ', price returned to entry: ' + telegram.pct(trade.pnlPercent) + ' (' + trade.rMultiple + 'R). Coin unlocked.'), token, trade.replyIds);
      } else {
        await telegram.broadcast(destinations, 'update',
          telegram.updateMessage(trade, 'Setup ' + ev.type.toLowerCase() +
            ' before entry. No trade taken; coin is free again.'), token, trade.replyIds);
      }
      say(trade.symbol + ' virtual trade event: ' + ev.type);
    } catch (e) { say('Tracking ' + trade.symbol + ' failed: ' + e.message); }
  }

  // 3) Self-training: stats + bounded threshold adaptation + AI history learning.
  const s = learning.stats(state.trades);
  const baseThreshold = +(env.SCORE_THRESHOLD || 75);
  const adaptation = learning.adaptedThreshold(baseThreshold, s);
  const closedTrades = (state.trades || []).filter(t =>
    t.status === 'CLOSED' && (t.result === 'WIN_TP2' || t.result === 'WIN_TP1_BE' || t.result === 'LOSS_SL'));
  if (aiConfig && closedTrades.length > 0 && closedTrades.length !== (state.aiTrainedCount || 0)) {
    const trained = await ai.trainFromHistory(s, closedTrades, aiConfig);
    if (trained) {
      state.aiLessons = trained;
      state.aiTrainedCount = closedTrades.length;
      say('AI self-training updated (' + aiConfig.model + '): ' + trained.focusRule);
    }
  }
  await store.saveLearning({
    ...s,
    threshold: adaptation.threshold,
    reason: adaptation.reason,
    aiLessons: state.aiLessons || null
  }).catch(() => {});
  if (state.lastReportDay !== slDay && s.closedTrades > 0) {
    state.lastReportDay = slDay;
    await telegram.broadcast(destinations, 'update',
      learning.reportMessage(s, adaptation), token);
  }

  if (!state.dailySignals || state.dailySignals.date !== slDay) {
    state.dailySignals = { date: slDay, count: 0 };
  }
  const maxOpen = +(env.MAX_OPEN_TRADES || 6);
  const maxDaily = +(env.MAX_DAILY_SIGNALS || 6);
  const maxNew = +(env.MAX_NEW_SIGNALS_PER_RUN || 3);

  // 2b) Follow active Pre-Signal Watches (DON'T ENTER -> ENTER NOW vs ENTRY MISSED).
  state.pendingPreAlerts = state.pendingPreAlerts || [];
  const nextPreWatches = [];
  for (const w of state.pendingPreAlerts) {
    try {
      const price = await market.price(w.symbol);
      const long = w.direction === 'LONG';
      const tp1 = w.takeProfits && w.takeProfits[0];
      const hitTpBeforeEntry = tp1 && (long ? price >= tp1 : price <= tp1);
      const hitSlBeforeEntry = w.stopLoss && (long ? price <= w.stopLoss : price >= w.stopLoss);
      const inZone = w.entryZone && price >= w.entryZone.low && price <= w.entryZone.high;
      const ageMin = (now.getTime() - new Date(w.createdAt).getTime()) / 60000;
      const maxMin = w.tradeType === 'DAY TRADE' ? 180 : 60;
      if (hitTpBeforeEntry) {
        await store.deletePreWatch(w.id || w.symbol).catch(() => {});
        await telegram.broadcast(destinations, 'signal',
          telegram.entryMissedMessage(w, price, 'TP1 hit before tapping Watch Zone — Entry Missing!'),
          token, w.replyIds);
        say('PRE-ALERT MISSED (TP1 hit): ' + w.symbol);
      } else if (hitSlBeforeEntry) {
        await store.deletePreWatch(w.id || w.symbol).catch(() => {});
        await telegram.broadcast(destinations, 'signal',
          telegram.entryMissedMessage(w, price, 'SL / invalidation breached before entry — cancelled.'),
          token, w.replyIds);
        say('PRE-ALERT INVALIDATED: ' + w.symbol);
      } else if (inZone) {
        await store.deletePreWatch(w.id || w.symbol).catch(() => {});
        const curOpen = state.trades.filter(t => t.status === 'OPEN' || t.status === 'PENDING').length;
        if (!newsPaused && curOpen < maxOpen && state.dailySignals.count < maxDaily && !tracker.hasOpenTrade(state.trades, w.symbol)) {
          const sigObj = { ...w, price, status: 'SIGNAL' };
          const trade = tracker.openTrade(sigObj, now);
          const sentSig = await telegram.broadcastSignal(destinations, sigObj, null, null, token, w.replyIds);
          trade.replyIds = (sentSig && sentSig.messageIds && Object.keys(sentSig.messageIds).length) ? sentSig.messageIds : w.replyIds;
          state.trades.push(trade);
          state.dailySignals.count++;
          await store.saveEntrySignal(toEntrySignalDoc(trade)).catch(() => {});
          say('PRE-ALERT TRIGGERED ENTRY: ' + w.symbol + ' ' + w.direction);
        }
      } else if (ageMin > maxMin) {
        await store.deletePreWatch(w.id || w.symbol).catch(() => {});
        await telegram.broadcast(destinations, 'signal',
          telegram.entryMissedMessage(w, price, 'Watch window expired before tapping entry zone (Entry Missing).'),
          token, w.replyIds);
        say('PRE-ALERT EXPIRED: ' + w.symbol);
      } else {
        nextPreWatches.push(w);
      }
    } catch (e) { nextPreWatches.push(w); }
  }
  state.pendingPreAlerts = nextPreWatches;

  // 4) Scan CryptoBubbles + USDT.P universe for BOTH Scalping (5m/15m) & Day Trade (15m/1h).
  const modes = [
    { label: 'SCALP', entryTf: env.INTERVAL || '5m', htf: '15m' },
    { label: 'DAY TRADE', entryTf: '15m', htf: '1h' }
  ];
  const universeLimit = +(env.UNIVERSE_LIMIT || 40);
  const openCount = state.trades.filter(t => t.status === 'OPEN' || t.status === 'PENDING').length;
  const dailyCount = state.dailySignals.count;
  let candidates = [];
  if (newsPaused) {
    say('News pause active until ' + state.newsPauseUntil + ' — no new entries.');
  } else if (openCount >= maxOpen) {
    say('Max open virtual trades reached (' + maxOpen + ') — scanning paused for entries.');
  } else if (dailyCount >= maxDaily) {
    say('Max daily signals reached (' + dailyCount + '/' + maxDaily + ') — waiting for tomorrow.');
  } else {
    const universe = await market.cryptoBubblesUniverse(universeLimit);
    state.bubbleCoins = universe.slice(0, 16).map(c => ({
      symbol: c.symbol, display: c.display, price: c.price,
      min15: c.bubblePerf ? c.bubblePerf.min15 : 0,
      hour: c.bubblePerf ? c.bubblePerf.hour : 0,
      source: c.source || 'cryptobubbles'
    }));
    state.bubbleUpdatedAt = now.toISOString();
    const isCf = env.CF_WORKER === '1' || (typeof caches !== 'undefined' && typeof process === 'undefined');
    const batchSize = +(env.SCAN_BATCH_SIZE || (isCf ? 8 : universe.length));
    const startIdx = universe.length ? ((state.scanCursor || 0) % universe.length) : 0;
    const batch = [];
    for (let i = 0; i < Math.min(batchSize, universe.length); i++) {
      batch.push(universe[(startIdx + i) % universe.length]);
    }
    state.scanCursor = universe.length ? ((startIdx + batch.length) % universe.length) : 0;
    say('Scanning ' + batch.length + '/' + universe.length + ' CryptoBubbles USDT.P perpetuals (SCALP 5m/15m + DAY TRADE 15m/1h), threshold ' +
      adaptation.threshold + ', open trades ' + openCount + ', daily ' + dailyCount + '/' + maxDaily);
    const btcCache = {
      '5m': await market.klines('BTCUSDT', '5m', 200).catch(() => null),
      '15m': await market.klines('BTCUSDT', '15m', 200).catch(() => null)
    };
    const pickedCoins = new Set();
    const preAlerts = [];
    let deepChecks = 0;
    for (const coin of batch) {
      if (tracker.hasOpenTrade(state.trades, coin.symbol)) continue; // one per coin
      try {
        // Stage 1: fast 5m + 15m scan (2 subrequests/coin) to respect Cloudflare 50-subrequest limit
        const [c15, c5] = await Promise.all([
          market.klines(coin.symbol, '15m', 200),
          market.klines(coin.symbol, '5m', 200)
        ]);
        const prelim = analyze({
          symbol: coin.symbol, candles: c5, htfCandles: c15,
          correlatedCandles: coin.symbol === 'BTCUSDT' ? null : btcCache['5m'], now
        });
        const prelimDay = analyze({
          symbol: coin.symbol, candles: c15, htfCandles: c15,
          correlatedCandles: coin.symbol === 'BTCUSDT' ? null : btcCache['15m'], now
        });
        const prelimScore = Math.max(prelim.score || 0, prelimDay.score || 0);
        if (prelimScore < 55 || (isCf && deepChecks >= 2)) {
          if ((prelim.status === 'SIGNAL' || prelim.status === 'SETUP_FORMING') &&
              prelim.score >= adaptation.threshold && !pickedCoins.has(coin.symbol)) {
            prelim.tradeType = 'SCALP';
            prelim._candles = c5;
            pickedCoins.add(coin.symbol);
            if (prelim.status === 'SETUP_FORMING') preAlerts.push(prelim);
            else candidates.push(prelim);
          }
          continue;
        }
        // Stage 2: full MTF (1d, 1h, 30m, 1m) + PDH/PDL confirmation for promising setups
        deepChecks++;
        const [c1d, c1h, c30, c1] = await Promise.all([
          market.klines(coin.symbol, '1d', 30),
          market.klines(coin.symbol, '1h', 200),
          market.klines(coin.symbol, '30m', 200),
          market.klines(coin.symbol, '1m', 120)
        ]);
        const tfMap = { '1d': c1d, '1h': c1h, '30m': c30, '15m': c15, '5m': c5, '1m': c1 };
        let best = null;
        for (const m of modes) {
          const r = analyze({
            symbol: coin.symbol, candles: tfMap[m.entryTf], htfCandles: tfMap[m.htf],
            dailyCandles: c1d, mtfCandles: tfMap,
            correlatedCandles: coin.symbol === 'BTCUSDT' ? null : btcCache[m.entryTf], now
          });
          r.tradeType = m.label;
          r._candles = tfMap[m.entryTf];
          if ((r.status === 'SIGNAL' || r.status === 'SETUP_FORMING') &&
              r.score >= adaptation.threshold && (!best || r.score > best.score)) {
            best = r;
          }
        }
        if (best && !pickedCoins.has(coin.symbol)) {
          pickedCoins.add(coin.symbol);
          if (best.status === 'SETUP_FORMING') preAlerts.push(best);
          else candidates.push(best);
        }
      } catch (e) { /* one coin failing never stops the scan */ }
    }
    state.preAlerts = state.preAlerts || {};
    const hourKey = now.toISOString().slice(0, 13);
    for (const pre of preAlerts.slice(0, 3)) {
      const pKey = pre.symbol + '|' + pre.direction + '|' + hourKey;
      if (state.preAlerts[pKey] || state.pendingPreAlerts.some(w => w.symbol === pre.symbol)) continue;
      state.preAlerts[pKey] = now.toISOString();
      const sentInfo = await telegram.broadcastDetail(destinations, 'signal',
        telegram.preSignalMessage(pre), token);
      state.pendingPreAlerts.push({
        symbol: pre.symbol, direction: pre.direction, tradeType: pre.tradeType,
        entry: pre.entry, entryZone: pre.entryZone, stopLoss: pre.stopLoss,
        takeProfits: pre.takeProfits, rr: pre.rr, leverage: pre.leverage,
        score: pre.score, grade: pre.grade, manipulation: pre.manipulation,
        killZone: pre.killZone, replyIds: sentInfo.messageIds,
        createdAt: now.toISOString()
      });
      say('PRE-SIGNAL ALERT (DONT ENTER): ' + pre.symbol + ' ' + pre.direction + ' (' + pre.tradeType + ')');
    }
    candidates.sort((a, b) => b.score - a.score);
    say('Candidates over threshold: ' + candidates.length + ' · Pre-alerts: ' + preAlerts.length);
  }

  // 5) AI approve/veto (optional), then open virtual trade + Telegram.
  let opened = 0;
  for (const r of candidates) {
    if (opened >= maxNew || openCount + opened >= maxOpen || state.dailySignals.count >= maxDaily) break;
    if (tracker.hasOpenTrade(state.trades, r.symbol)) continue;
    let verdict = null;
    if (aiConfig) {
      verdict = await ai.review(r, headlines, aiConfig, state.aiLessons);
      if (verdict && verdict.decision === 'VETO') {
        say(r.symbol + ' vetoed by AI (' + verdict.model + '): ' + verdict.reason);
        continue;
      }
    }
    const trade = tracker.openTrade(r, now);
    const sentSig = await telegram.broadcastSignal(destinations, r, verdict, r._candles, token);
    if (sentSig && sentSig.messageIds) trade.replyIds = sentSig.messageIds;
    state.trades.push(trade);
    state.dailySignals.count++;
    opened++;
    await store.saveEntrySignal(toEntrySignalDoc(trade)).catch(() => {});
    say('SIGNAL ' + r.direction + ' ' + market.displaySymbol(r.symbol) +
      ' score ' + r.score + ' x' + r.leverage + ' -> virtual trade opened');
  }

  state.trades = state.trades.slice(-300);
  const lastStorageAtMs = state.lastStorageAt ? new Date(state.lastStorageAt).getTime() : 0;
  if (now.getTime() - lastStorageAtMs >= 60 * 60 * 1000) {
    state.lastStorageAt = now.toISOString();
    const storage = await store.measureStorage().catch(() => null);
    if (storage) {
      await store.saveStorage(storage).catch(() => {});
      if (storage.remainingMB < 100) {
        const lastAlert = state.lastStorageAlertAt ? new Date(state.lastStorageAlertAt).getTime() : 0;
        if (now.getTime() - lastAlert >= 6 * 3600 * 1000) {
          state.lastStorageAlertAt = now.toISOString();
          await telegram.broadcast(destinations, 'update',
            telegram.storageAlertMessage(storage), token);
          say('LOW STORAGE ALERT sent to Telegram: ' + storage.remainingMB.toFixed(2) + ' MB remaining');
        }
      }
    }
  }
  await store.saveState(state);
  say('Cycle done. Open: ' +
    state.trades.filter(t => t.status === 'OPEN' || t.status === 'PENDING').length +
    ' · Closed: ' + s.closedTrades + ' · Win rate: ' +
    (s.winRate === null ? '-' : s.winRate + '%') + ' · Threshold: ' + adaptation.threshold);
  return { log, opened, candidates: candidates.length, stats: s, threshold: adaptation.threshold };
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' &&
    require.main === module) {
  runOnce().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { runOnce };
