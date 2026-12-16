/* Dashboard logic: free public market data (CryptoBubbles + Binance USDT.P),
   ICT engine in-browser, candlestick chart with ICT levels, watchlist,
   Firebase Auth protected journal and settings (project botfire-a4710). */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var FAPI = 'https://fapi.binance.com';
  var BUBBLES_URL = 'https://cryptobubbles.net/backend/data/bubbles1000.usd.json';
  var CORRELATED = { BTCUSDT: 'ETHUSDT' };
  var db = null, auth = null, lastCandles = null, lastResult = null, started = false;
  var lastHtfCandles = null, lastDailyCandles = null, lastCorrCandles = null;
  var cloudBubbleCoins = [];
  var liveWs = null, liveWsKey = '', lastLiveAnalyzeAt = 0, lastWsTickAt = 0, livePollTimer = null;
  var tvChart = null, tvCandleSeries = null, tvVolSeries = null, tvPriceLines = [];
  var SL_OFFSET_SEC = 19800;
  var chartMode = 'tv', lastTvWidgetKey = '';
  var entryWs = null, lastEntryWsRender = 0;
  var qrSessionCode = null, lastTgTokenMem = '';
  var nextChartAt = 0, nextWatchAt = 0;

  try {
    if (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey &&
        window.FIREBASE_CONFIG.apiKey.indexOf('PASTE') !== 0 && window.firebase) {
      firebase.initializeApp(window.FIREBASE_CONFIG);
      db = firebase.firestore();
      auth = firebase.auth ? firebase.auth() : null;
    }
  } catch (e) { console.warn('Firebase not connected:', e.message); }
  $('firebaseState').textContent = db
    ? 'Firebase Firestore connected: project ' + window.FIREBASE_CONFIG.projectId +
      ' — Entry Signals, Pending Watches, Journal & Settings sync live in Firestore.'
    : 'Local mode — Firebase unavailable.';

  // ---------- tabs ----------
  document.querySelectorAll('nav.tabs button').forEach(function (btn) {
    btn.addEventListener('click', function () {
      document.querySelectorAll('nav.tabs button').forEach(function (b) { b.classList.remove('active'); });
      document.querySelectorAll('.tabpage').forEach(function (p) { p.classList.remove('active'); });
      btn.classList.add('active');
      $('tab-' + btn.dataset.tab).classList.add('active');
      if (btn.dataset.tab === 'dashboard') drawChart();
    });
  });

  function fetchKlines(symbol, interval, limit) {
    return fetch(FAPI + '/fapi/v1/klines?symbol=' + symbol +
      '&interval=' + interval + '&limit=' + limit)
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (rows) {
      return rows.map(function (k) {
        return { time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] };
      });
    });
  }

  var HTF_MAP = { '1m': '5m', '5m': '15m', '15m': '1h', '30m': '4h', '1h': '4h', '4h': '1d', '1d': '1w' };
  var MODE_MAP = { '1m': 'SCALP 1m', '5m': 'SCALP', '15m': 'DAY TRADE', '30m': 'DAY TRADE', '1h': 'INTRADAY', '4h': 'SWING', '1d': 'DAILY' };
  var TF_SEC = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400 };
  var TV_TF_MAP = { '1m': '1', '5m': '5', '15m': '15', '30m': '30', '1h': '60', '4h': '240', '1d': 'D' };

  function analyzeSymbol(symbol, interval, saveContext) {
    var htf = HTF_MAP[interval] || '15m';
    return Promise.all([
      fetchKlines(symbol, interval, 200),
      fetchKlines(symbol, htf, 200),
      fetchKlines(symbol, '1d', 30).catch(function () { return null; }),
      fetchKlines(CORRELATED[symbol] || 'BTCUSDT', interval, 200).catch(function () { return null; })
    ]).then(function (data) {
      if (saveContext) {
        lastHtfCandles = data[1];
        lastDailyCandles = data[2];
        lastCorrCandles = symbol === 'BTCUSDT' ? null : data[3];
      }
      var res = ICTEngine.analyze({
        symbol: symbol, candles: data[0], htfCandles: data[1],
        dailyCandles: data[2],
        correlatedCandles: symbol === 'BTCUSDT' ? null : data[3], now: new Date()
      });
      res.tradeType = MODE_MAP[interval] || 'SCALP';
      return { candles: data[0], result: res };
    });
  }

  function onLiveCandleTick(symbol, interval) {
    if (!lastCandles || !lastCandles.length) return;
    var cur = lastCandles[lastCandles.length - 1];
    $('updated').textContent = '● LIVE ' + symbol.replace(/USDT$/, '') + '/USDT.P · ' + fmt(cur.close);
    $('updated').style.color = cur.close >= cur.open ? 'var(--green)' : 'var(--red)';
    updateTvLiteBar(cur);
    checkPreWatches(symbol, cur.close);
    var nowMs = Date.now();
    if (nowMs - lastLiveAnalyzeAt >= 2000) {
      lastLiveAnalyzeAt = nowMs;
      var res = ICTEngine.analyze({
        symbol: symbol, candles: lastCandles, htfCandles: lastHtfCandles,
        dailyCandles: lastDailyCandles, correlatedCandles: lastCorrCandles, now: new Date()
      });
      res.tradeType = MODE_MAP[interval] || 'SCALP';
      lastResult = res;
      render(res);
      syncTvPriceLines();
      recordSignal(res);
    }
  }

  function connectLiveCandle(symbol, interval) {
    var sLow = symbol.toLowerCase();
    var key = sLow + '@kline_' + interval + '/' + sLow + '@aggTrade';
    if (livePollTimer) { clearInterval(livePollTimer); livePollTimer = null; }
    livePollTimer = setInterval(function () {
      if (!lastCandles || !lastCandles.length) return;
      if (Date.now() - lastWsTickAt < 1200) return;
      fetch(FAPI + '/fapi/v1/ticker/price?symbol=' + symbol)
        .then(function (r) { return r.json(); })
        .then(function (t) {
          if (!t || !t.price || !lastCandles || !lastCandles.length) return;
          var p = +t.price;
          var last = lastCandles[lastCandles.length - 1];
          var tfMs = (TF_SEC[interval] || 300) * 1000;
          var bucket = Math.floor(Date.now() / tfMs) * tfMs;
          if (bucket > last.time) {
            lastCandles.push({ time: bucket, open: p, high: p, low: p, close: p, volume: 0 });
            if (lastCandles.length > 220) lastCandles.shift();
          } else {
            last.close = p;
            if (p > last.high) last.high = p;
            if (p < last.low) last.low = p;
          }
          onLiveCandleTick(symbol, interval);
        }).catch(function () {});
    }, 1000);
    if (liveWs && liveWsKey === key && liveWs.readyState <= 1) return;
    if (liveWs) { try { liveWs.close(); } catch (e) {} }
    liveWsKey = key;
    try {
      liveWs = new WebSocket('wss://fstream.binance.com/stream?streams=' + key);
      liveWs.onopen = function () {
        $('updated').textContent = '● LIVE · TradingView stream connected';
        $('updated').style.color = 'var(--green)';
      };
      liveWs.onmessage = function (ev) {
        if (!lastCandles || !lastCandles.length) return;
        var pkt = JSON.parse(ev.data);
        var d = pkt && pkt.data;
        if (!d) return;
        var last = lastCandles[lastCandles.length - 1];
        if (d.e === 'kline' && d.k) {
          var k = d.k;
          var bar = { time: k.t, open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v };
          if (last && last.time === bar.time) lastCandles[lastCandles.length - 1] = bar;
          else if (!last || bar.time > last.time) {
            lastCandles.push(bar);
            if (lastCandles.length > 220) lastCandles.shift();
          }
        } else if (d.e === 'aggTrade' && d.p && last) {
          var p = +d.p;
          last.close = p;
          if (p > last.high) last.high = p;
          if (p < last.low) last.low = p;
        } else {
          return;
        }
        lastWsTickAt = Date.now();
        onLiveCandleTick(symbol, interval);
      };
      liveWs.onclose = function () {
        if (liveWsKey === key) setTimeout(function () { connectLiveCandle(symbol, interval); }, 3000);
      };
    } catch (e) {}
  }

  function fmt(n) {
    if (n === null || n === undefined) return '—';
    return n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 })
                    : n.toLocaleString('en-US', { maximumFractionDigits: 4 });
  }
  function list(id, items, empty) {
    $(id).innerHTML = (items && items.length ? items : [empty])
      .map(function (x) { return '<li>' + x + '</li>'; }).join('');
  }

  // ---------- chart ----------
  function drawChartLegacy() {
    var canvas = $('chart');
    if (!canvas || !lastCandles) return;
    var dpr = window.devicePixelRatio || 1;
    var W = canvas.clientWidth, H = canvas.clientHeight;
    if (!W) return;
    canvas.width = W * dpr; canvas.height = H * dpr;
    var ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    var candles = lastCandles.slice(-80);
    var r = lastResult;
    var hi = Math.max.apply(null, candles.map(function (c) { return c.high; }));
    var lo = Math.min.apply(null, candles.map(function (c) { return c.low; }));
    [r && r.stopLoss, r && r.takeProfits[0], r && r.takeProfits[1]].forEach(function (v) {
      if (v) { hi = Math.max(hi, v); lo = Math.min(lo, v); }
    });
    var pad = (hi - lo) * 0.08 || 1; hi += pad; lo -= pad;
    var y = function (p) { return H - (p - lo) / (hi - lo) * H; };
    var step = W / candles.length, bw = Math.max(2, step * 0.62);

    ctx.strokeStyle = 'rgba(147,160,189,.14)'; ctx.fillStyle = '#93a0bd';
    ctx.font = '11px system-ui'; ctx.lineWidth = 1;
    for (var g = 0; g <= 4; g++) {
      var p = lo + (hi - lo) * g / 4, gy = y(p);
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
      ctx.fillText(fmt(p), 6, gy - 4);
    }
    // entry zone band
    if (r && r.entryZone) {
      ctx.fillStyle = 'rgba(56,189,248,.16)';
      ctx.fillRect(0, y(r.entryZone.high), W, y(r.entryZone.low) - y(r.entryZone.high));
    }
    function hline(price, color, label, dashed) {
      if (!price) return;
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.4;
      ctx.setLineDash(dashed ? [6, 5] : []);
      ctx.beginPath(); ctx.moveTo(0, y(price)); ctx.lineTo(W, y(price)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillText(label + ' ' + fmt(price), W - 150, y(price) - 5);
    }
    if (r && r.pools) r.pools.slice(0, 4).forEach(function (pool) {
      hline(pool.price, 'rgba(245,158,11,.75)', pool.side, true);
    });
    if (r) {
      hline(r.stopLoss, '#ef4444', 'SL');
      hline(r.takeProfits[0], '#22c55e', 'TP1');
      hline(r.takeProfits[1], '#22c55e', 'TP2');
      hline(r.entry, '#38bdf8', 'Entry');
      if (r.manipulation) hline(r.manipulation.extreme, '#a78bfa', 'Sweep', true);
    }
    candles.forEach(function (c, i) {
      var x = i * step + step / 2, up = c.close >= c.open;
      ctx.strokeStyle = up ? '#22c55e' : '#ef4444';
      ctx.fillStyle = up ? '#22c55e' : '#ef4444';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, y(c.high)); ctx.lineTo(x, y(c.low)); ctx.stroke();
      var top = y(Math.max(c.open, c.close));
      var height = Math.max(1, Math.abs(y(c.open) - y(c.close)));
      ctx.fillRect(x - bw / 2, top, bw, height);
    });
    var liveBar = candles[candles.length - 1];
    if (liveBar) {
      var ly = y(liveBar.close);
      var lCol = liveBar.close >= liveBar.open ? '#22c55e' : '#ef4444';
      ctx.strokeStyle = lCol;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(W, ly); ctx.stroke();
      ctx.setLineDash([]);
      var tag = fmt(liveBar.close);
      var tw = ctx.measureText(tag).width + 12;
      ctx.fillStyle = lCol;
      ctx.fillRect(W - tw - 4, ly - 9, tw, 18);
      ctx.fillStyle = '#070a14';
      ctx.font = 'bold 11px system-ui';
      ctx.fillText(tag, W - tw + 2, ly + 4);
    }
  }

  function syncTvPriceLines() {
    if (!tvCandleSeries || !lastResult) return;
    tvPriceLines.forEach(function (pl) {
      try { tvCandleSeries.removePriceLine(pl); } catch (e) {}
    });
    tvPriceLines = [];
    var r = lastResult;
    var sym = (r && r.symbol) || ($('symbol') && $('symbol').value);
    var activeTrade = (typeof mergedEntrySignals === 'function' ? mergedEntrySignals() : []).filter(function (s) {
      return s && s.symbol === sym && (s.status === 'RUNNING' || s.status === 'PROFIT_TP1');
    })[0];
    function addLine(price, color, title, style) {
      if (!price) return;
      tvPriceLines.push(tvCandleSeries.createPriceLine({
        price: price, color: color, lineWidth: style === 0 ? 2 : 1,
        lineStyle: style, axisLabelVisible: true, title: title
      }));
    }
    if (r && r.pools) r.pools.slice(0, 4).forEach(function (pool) {
      addLine(pool.price, '#f59e0b', pool.tag || pool.side, 2);
    });
    if (r && r.manipulation) addLine(r.manipulation.extreme, '#a78bfa', 'Sweep', 2);
    var src = activeTrade || r;
    if (src) {
      var prefix = activeTrade ? (activeTrade.direction === 'LONG' ? '▲ ' : '▼ ') : '';
      var slTitle = activeTrade && (activeTrade.beMoved || activeTrade.tp1Hit) ? '🛡️ BE SL' : prefix + 'SL';
      addLine(src.entry, '#38bdf8', prefix + 'Entry', 0);
      addLine(src.stopLoss, '#ef4444', slTitle, 0);
      addLine(src.takeProfits && src.takeProfits[0], '#22c55e', prefix + 'TP1', 0);
      addLine(src.takeProfits && src.takeProfits[1], '#22c55e', prefix + 'TP2', 0);
    }
  }

  function renderTvLiteChart() {
    var box = $('tvLiteChart');
    var cvs = $('chart');
    if (!box || !lastCandles || !lastCandles.length) return;
    if (!window.LightweightCharts) {
      box.style.display = 'none';
      cvs.style.display = 'block';
      drawCanvasChart();
      return;
    }
    box.style.display = 'block';
    cvs.style.display = 'none';
    if (!tvChart) {
      tvChart = window.LightweightCharts.createChart(box, {
        width: box.clientWidth || 800,
        height: 460,
        layout: { background: { color: '#0a0f1f' }, textColor: '#93a0bd' },
        grid: { vertLines: { color: 'rgba(147,160,189,0.08)' }, horzLines: { color: 'rgba(147,160,189,0.08)' } },
        crosshair: { mode: 0 },
        rightPriceScale: { borderColor: '#24304f' },
        timeScale: { borderColor: '#24304f', timeVisible: true, secondsVisible: false }
      });
      tvCandleSeries = tvChart.addCandlestickSeries({
        upColor: '#22c55e', downColor: '#ef4444',
        borderUpColor: '#22c55e', borderDownColor: '#ef4444',
        wickUpColor: '#22c55e', wickDownColor: '#ef4444'
      });
      tvVolSeries = tvChart.addHistogramSeries({
        priceFormat: { type: 'volume' },
        priceScaleId: 'vol'
      });
      tvChart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
    var pSample = lastCandles[lastCandles.length - 1].close || 1;
    var prec = pSample >= 100 ? 2 : (pSample >= 1 ? 4 : 5);
    tvCandleSeries.applyOptions({
      priceFormat: { type: 'price', precision: prec, minMove: Math.pow(10, -prec) }
    });
    tvCandleSeries.setData(lastCandles.map(function (c) {
      return { time: Math.floor(c.time / 1000) + SL_OFFSET_SEC, open: c.open, high: c.high, low: c.low, close: c.close };
    }));
    tvVolSeries.setData(lastCandles.map(function (c) {
      return {
        time: Math.floor(c.time / 1000) + SL_OFFSET_SEC,
        value: c.volume || 0,
        color: c.close >= c.open ? 'rgba(34,197,94,0.32)' : 'rgba(239,68,68,0.32)'
      };
    }));
    syncTvPriceLines();
    tvChart.timeScale().fitContent();
  }

  function updateTvLiteBar(bar) {
    if (chartMode !== 'lite') return;
    if (!window.LightweightCharts || !tvCandleSeries) {
      drawCanvasChart();
      return;
    }
    var t = Math.floor(bar.time / 1000) + SL_OFFSET_SEC;
    tvCandleSeries.update({ time: t, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    if (tvVolSeries) {
      tvVolSeries.update({
        time: t, value: bar.volume || 0,
        color: bar.close >= bar.open ? 'rgba(34,197,94,0.32)' : 'rgba(239,68,68,0.32)'
      });
    }
  }

  function renderTvFullChart(symbol, interval) {
    var container = $('tvFullChart');
    if (!container) return;
    var tvSym = 'BINANCE:' + symbol + '.P';
    var tvTf = TV_TF_MAP[interval] || '5';
    var key = tvSym + '@' + tvTf;
    if (lastTvWidgetKey === key && container.children.length) return;
    lastTvWidgetKey = key;
    container.innerHTML = '';
    var wrap = document.createElement('div');
    wrap.className = 'tradingview-widget-container';
    wrap.style.width = '100%';
    wrap.style.height = '100%';
    var inner = document.createElement('div');
    inner.className = 'tradingview-widget-container__widget';
    inner.style.width = '100%';
    inner.style.height = '100%';
    var script = document.createElement('script');
    script.type = 'text/javascript';
    script.async = true;
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.text = JSON.stringify({
      autosize: true,
      symbol: tvSym,
      interval: tvTf,
      timezone: 'Asia/Colombo',
      theme: 'dark',
      style: '1',
      locale: 'en',
      allow_symbol_change: true,
      calendar: false,
      support_host: 'https://www.tradingview.com'
    });
    wrap.appendChild(inner);
    wrap.appendChild(script);
    container.appendChild(wrap);
  }

  function drawChart() {
    if (chartMode === 'tv') {
      renderTvFullChart($('symbol').value, $('interval').value);
      return;
    }
    renderTvLiteChart();
  }
  function drawCanvasChart() {
    var canvas = $('chart');
    if (!canvas || !lastCandles) return;
    drawChartLegacy();
  }
  window.addEventListener('resize', function () {
    if (tvChart && $('tvLiteChart')) {
      tvChart.applyOptions({ width: $('tvLiteChart').clientWidth || 800 });
    }
    if (!window.LightweightCharts) drawChartLegacy();
  });

  // ---------- Firestore-first state (replaces browser-only storage) ----------
  var fsJournal = [];
  var fsPreWatches = [];
  var fsEntrySignals = [];
  var fsCloudPreAlerts = [];
  var fsDedupe = { seen: {}, sentTg: {}, sentNews: {} };

  function cleanDoc(obj) {
    return JSON.parse(JSON.stringify(obj));
  }
  function saveDedupeCloud() {
    if (!db) return;
    var trimMap = function (m, max) {
      var keys = Object.keys(m || {});
      if (keys.length <= max) return m || {};
      var out = {};
      keys.slice(-max).forEach(function (k) { out[k] = m[k]; });
      return out;
    };
    fsDedupe.seen = trimMap(fsDedupe.seen, 300);
    fsDedupe.sentTg = trimMap(fsDedupe.sentTg, 300);
    fsDedupe.sentNews = trimMap(fsDedupe.sentNews, 300);
    db.collection('liveSync').doc('dedupe').set({
      seen: fsDedupe.seen, sentTg: fsDedupe.sentTg, sentNews: fsDedupe.sentNews,
      updatedAt: new Date().toISOString()
    }, { merge: true }).catch(function () {});
  }
  function updateSyncBadge() {
    var el = $('esSyncState');
    if (!el) return;
    if (!db) { el.textContent = '⚠️ Offline Mode'; el.className = 'pill WATCH'; return; }
    el.textContent = '☁️ Firestore Live · ' + fsEntrySignals.length + ' Entries · ' + mergedPendingWatches().length + ' Pending';
    el.className = 'pill SIGNAL';
  }

  function journal() {
    return fsJournal;
  }
  function renderJournal() {
    var j = fsJournal.slice(-8).reverse();
    if (!j.length) {
      $('journal').innerHTML = '<li class="muted">No signals recorded yet. That is normal — good ICT setups are rare.</li>';
      return;
    }
    $('journal').innerHTML = j.map(function (s) {
      return '<li><span><b>' + esc((s.status || '').replace('_', ' ')) + ' ' + esc(s.direction || '') + '</b> ' + esc(s.symbol) +
        ' · score ' + esc(s.score) + ' (' + esc(s.grade || '-') + ') · entry ' + fmt(s.entry) + '</span>' +
        '<span class="muted">' + new Date(s.time || Date.now()).toLocaleString() + '</span></li>';
    }).join('');
  }
  function saveJournalItem(item) {
    var sigId = (item.symbol || 'SIG') + '-' + (item.status || 'LOG') + '-' + new Date(item.time || Date.now()).getTime();
    var docData = Object.assign({ id: sigId, createdAt: new Date(item.time || Date.now()).toISOString() }, item);
    if (!fsJournal.some(function (x) { return x.id === sigId; })) fsJournal.push(docData);
    fsJournal = fsJournal.slice(-200);
    if (db) db.collection('signals').doc(sigId).set(cleanDoc(docData), { merge: true }).catch(function () {});
  }

  function loadPreWatches() {
    return fsPreWatches;
  }
  function savePreWatchDoc(w) {
    var docId = w.id || w.symbol;
    var item = Object.assign({ id: docId }, w);
    fsPreWatches = fsPreWatches.filter(function (x) { return x.symbol !== item.symbol && x.id !== docId; });
    fsPreWatches.push(item);
    if (db) db.collection('preWatches').doc(docId).set(cleanDoc(item)).catch(function () {});
    updateSyncBadge();
  }
  function deletePendingItem(item) {
    if (!item) return Promise.resolve();
    var sym = item.symbol;
    var docId = item.id || sym;
    fsPreWatches = fsPreWatches.filter(function (w) { return w.symbol !== sym && (w.id || w.symbol) !== docId; });
    fsCloudPreAlerts = fsCloudPreAlerts.filter(function (w) { return w.symbol !== sym; });
    lastCloudTrades = (lastCloudTrades || []).filter(function (t) { return !(t.status === 'PENDING' && (t.id === docId || t.symbol === sym)); });
    var ops = [];
    if (db) {
      ops.push(db.collection('preWatches').doc(docId).delete().catch(function () {}));
      if (sym !== docId) ops.push(db.collection('preWatches').doc(sym).delete().catch(function () {}));
      if (item._cloudPreAlert || item._cloudPendingTradeId) {
        ops.push(db.collection('botState').doc('main').get().then(function (doc) {
          if (!doc.exists) return;
          var d = doc.data() || {};
          var patch = {};
          if (Array.isArray(d.pendingPreAlerts)) {
            patch.pendingPreAlerts = d.pendingPreAlerts.filter(function (x) { return x.symbol !== sym; });
          }
          if (Array.isArray(d.trades)) {
            patch.trades = d.trades.filter(function (t) {
              return !(t && t.status === 'PENDING' && (t.id === item._cloudPendingTradeId || t.symbol === sym));
            });
          }
          if (Object.keys(patch).length) return db.collection('botState').doc('main').set(patch, { merge: true });
        }).catch(function () {}));
      }
    }
    return Promise.all(ops).then(function () {
      renderPreWatches();
      updateSyncBadge();
    });
  }
  function mergedPendingWatches() {
    var bySym = {};
    (fsPreWatches || []).forEach(function (w) {
      if (w && w.symbol) bySym[w.symbol] = Object.assign({ _source: 'preWatches' }, w);
    });
    (fsCloudPreAlerts || []).forEach(function (w) {
      if (w && w.symbol && !bySym[w.symbol]) {
        bySym[w.symbol] = Object.assign({
          id: w.symbol, _source: 'cloudPreAlert', _cloudPreAlert: true,
          createdAt: w.createdAt ? new Date(w.createdAt).getTime() : Date.now()
        }, w);
      }
    });
    (lastCloudTrades || []).forEach(function (t) {
      if (t && t.status === 'PENDING' && t.symbol && !bySym[t.symbol]) {
        bySym[t.symbol] = {
          id: t.id || t.symbol, symbol: t.symbol, direction: t.direction,
          tradeType: t.tradeType || 'SCALP', leverage: t.leverage || 10,
          entry: t.entry, entryZone: t.entryZone, stopLoss: t.stopLoss,
          takeProfits: t.takeProfits || [], _source: 'cloudPendingTrade',
          _cloudPendingTradeId: t.id,
          createdAt: t.openedAt ? new Date(t.openedAt).getTime() : Date.now()
        };
      }
    });
    return Object.keys(bySym).map(function (k) { return bySym[k]; });
  }
  function tgSendAll(text, replyMap, onDone) {
    var token = ($('tgToken') && $('tgToken').value.trim()) || lastTgTokenMem;
    if (!token || !tgGroups || !tgGroups.length) return;
    var msgIds = {};
    var pending = 0;
    tgGroups.forEach(function (g) {
      if (g.enabled === false || g.signals === false || !g.chatId) return;
      pending++;
      var payload = { chat_id: g.chatId, text: text, disable_web_page_preview: true };
      if (replyMap && replyMap[g.chatId]) payload.reply_to_message_id = replyMap[g.chatId];
      fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/sendMessage', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }).then(function (r) { return r.json(); }).then(function (j) {
        if (j && j.ok && j.result && j.result.message_id) msgIds[g.chatId] = j.result.message_id;
      }).catch(function () {}).finally(function () {
        pending--;
        if (pending === 0 && onDone) onDone(msgIds);
      });
    });
    if (pending === 0 && onDone) onDone(msgIds);
  }

  var lastEntryCloudPush = 0;
  function statusRank(st) {
    if (st === 'ALL_DONE' || st === 'LOSS' || st === 'CLOSED_BE') return 4;
    if (st === 'PROFIT_TP1') return 2;
    return 1;
  }
  function pickFresherEntry(a, b) {
    if (!a) return b;
    if (!b) return a;
    var ra = statusRank(a.status), rb = statusRank(b.status);
    var win = rb > ra ? b : (ra > rb ? a : (b.beMoved && !a.beMoved ? b : (Number(b.updatedAtMs || 0) >= Number(a.updatedAtMs || 0) ? b : a)));
    var other = win === a ? b : a;
    if ((!win.replyIds || !Object.keys(win.replyIds).length) && other.replyIds) win.replyIds = other.replyIds;
    if (!win.beMoved && other.beMoved) { win.beMoved = true; win.stopLoss = win.entry; }
    return win;
  }
  function loadEntrySignals() {
    return fsEntrySignals;
  }
  function saveEntrySignals(list, forceCloud, changedItems) {
    fsEntrySignals = (list || []).slice(-100);
    if (!db) return;
    var toWrite = null;
    if (Array.isArray(changedItems) && changedItems.length) {
      toWrite = changedItems;
    } else if (forceCloud || Date.now() - lastEntryCloudPush >= 45000) {
      lastEntryCloudPush = Date.now();
      toWrite = fsEntrySignals.filter(function (s) {
        return forceCloud || s.status === 'RUNNING' || s.status === 'PROFIT_TP1';
      });
    }
    if (toWrite && toWrite.length) {
      toWrite.forEach(function (item) {
        if (!item || !item.id) return;
        db.collection('entrySignals').doc(item.id).set(cleanDoc(item), { merge: true }).catch(function () {});
      });
    }
    updateSyncBadge();
  }

  var lastCloudTrades = [];
  var enteringSymbols = {};
  var cloudRunnerActive = false;
  var lastRunnerAtMs = 0;
  function slDateStr(d) {
    return new Date(d || Date.now()).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
  }
  function calcLiveRoi(s, price) {
    if (!s || !s.entry || !price) return 0;
    var long = s.direction === 'LONG';
    var move = long ? (price - s.entry) / s.entry * 100 : (s.entry - price) / s.entry * 100;
    return +(move * (s.leverage || 10)).toFixed(2);
  }
  function mergedEntrySignals(cloudTrades) {
    if (cloudTrades) lastCloudTrades = cloudTrades;
    var byId = {};
    (fsEntrySignals || []).forEach(function (x) { if (x && x.id) byId[x.id] = x; });
    (lastCloudTrades || []).forEach(function (t) {
      if (!t || !t.id || t.status === 'PENDING' || t.result === 'EXPIRED' || t.result === 'INVALIDATED') return;
      var st = t.result === 'WIN_TP2' ? 'ALL_DONE'
        : (t.result === 'LOSS_SL' ? 'LOSS'
        : (t.result === 'WIN_TP1_BE' ? 'CLOSED_BE'
        : (t.tp1Hit ? 'PROFIT_TP1' : 'RUNNING')));
      var lp = t.livePrice || t.entry;
      var mapped = {
        id: t.id, symbol: t.symbol, direction: t.direction, leverage: t.leverage || 10,
        entry: t.entry, livePrice: lp, stopLoss: t.beMoved || t.tp1Hit ? t.entry : (t.originalStopLoss || t.stopLoss),
        takeProfits: t.takeProfits || [], tp1Hit: !!t.tp1Hit, beMoved: !!t.beMoved, status: st,
        roi: t.leveragedPnlPercent != null ? t.leveragedPnlPercent : calcLiveRoi(t, lp),
        tradeType: t.tradeType || 'SCALP', openedAt: t.openedAt, updatedAtMs: t.updatedAtMs || 0
      };
      byId[t.id] = pickFresherEntry(byId[t.id], mapped);
    });
    // Enforce max 1 active (RUNNING / PROFIT_TP1) row per coin symbol
    var activeBySym = {};
    var list = [];
    Object.keys(byId).forEach(function (k) {
      var item = byId[k];
      if (!item) return;
      if (item.status === 'RUNNING' || item.status === 'PROFIT_TP1') {
        activeBySym[item.symbol] = pickFresherEntry(activeBySym[item.symbol], item);
      } else {
        list.push(item);
      }
    });
    Object.keys(activeBySym).forEach(function (sym) { list.push(activeBySym[sym]); });
    return list.sort(function (a, b) { return new Date(b.openedAt || 0) - new Date(a.openedAt || 0); });
  }

  function canEnterNewTrade(symbol) {
    if (enteringSymbols[symbol]) return false;
    var all = mergedEntrySignals();
    var today = slDateStr();
    var running = all.filter(function (s) { return s.status === 'RUNNING' || s.status === 'PROFIT_TP1'; });
    var daily = all.filter(function (s) { return slDateStr(s.openedAt) === today; });
    var coinBusy = running.some(function (s) { return s.symbol === symbol; });
    return !coinBusy && running.length < 6 && daily.length < 6;
  }

  function esFilterQuery() {
    return ($('esSearch') ? $('esSearch').value : '').trim().toUpperCase();
  }
  function matchesEsFilter(item, q) {
    if (!q) return true;
    var txt = [
      item.symbol, item.symbol && item.symbol.replace(/USDT$/, '') + '/USDT.P',
      item.direction, item.tradeType, item.status,
      item.beMoved ? 'BE SL BREAKEVEN' : ''
    ].join(' ').toUpperCase();
    return txt.indexOf(q) >= 0;
  }

  function renderPreWatches(pMap) {
    var el = $('preWatchBody');
    if (!el) return;
    var q = esFilterQuery();
    var allWatches = mergedPendingWatches();
    var watches = allWatches.filter(function (w) { return matchesEsFilter(w, q); });
    el.innerHTML = watches.length ? watches.map(function (w, idx) {
      var lp = (pMap && pMap[w.symbol]) || w.livePrice || w.entry;
      var ageMin = Math.max(0, Math.round((Date.now() - (w.createdAt || Date.now())) / 60000));
      var tp1 = w.takeProfits && w.takeProfits[0];
      var key = (w.id || w.symbol) + '|' + (w._source || 'preWatches');
      return '<tr><td><b>' + esc(w.symbol.replace(/USDT$/, '') + '/USDT.P') + '</b><br><span class="muted" style="font-size:11px">' + esc(w.tradeType || 'SCALP') + ' · ' + ageMin + 'm</span></td>' +
        '<td>' + esc(w.direction) + ' <b>x' + (w.leverage || 10) + '</b></td>' +
        '<td>' + (w.entryZone ? fmt(w.entryZone.low) + ' – ' + fmt(w.entryZone.high) : fmt(w.entry)) + '</td>' +
        '<td><b>' + fmt(lp) + '</b></td>' +
        '<td><span style="color:var(--red)">' + fmt(w.stopLoss) + '</span> / <span style="color:var(--green)">' + fmt(tp1) + '</span></td>' +
        '<td><span class="pill WATCH">⏳ READY (DON\'T ENTER)</span></td>' +
        '<td><button class="btn-del" data-del-pre="' + esc(key) + '" type="button">🗑 Delete</button></td></tr>';
    }).join('') : '<tr><td colspan="7" class="muted">' + (q ? 'No pending watch matching "' + esc(q) + '".' : 'No 5-min pre-signal setups watching right now.') + '</td></tr>';
    document.querySelectorAll('[data-del-pre]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var parts = btn.dataset.delPre.split('|');
        var item = allWatches.filter(function (w) { return (w.id || w.symbol) === parts[0]; })[0];
        if (item) deletePendingItem(item);
      });
    });
    updateSyncBadge();
  }

  function renderEntrySignals(cloudTrades) {
    var all = mergedEntrySignals(cloudTrades);
    var today = slDateStr();
    var running = 0, daily = 0, profit = 0, allDone = 0, loss = 0, netRoi = 0;
    all.forEach(function (s) {
      if (s.status === 'RUNNING' || s.status === 'PROFIT_TP1') running++;
      if (slDateStr(s.openedAt) === today) daily++;
      if (s.status === 'PROFIT_TP1' || s.status === 'CLOSED_BE') profit++;
      else if (s.status === 'ALL_DONE') { profit++; allDone++; }
      else if (s.status === 'LOSS') loss++;
      netRoi += Number(s.roi || 0);
    });
    if ($('esRunning')) {
      $('esRunning').textContent = running + ' / 6';
      if ($('esDaily')) $('esDaily').textContent = daily + ' / 6';
      $('esProfit').textContent = String(profit);
      $('esAllDone').textContent = String(allDone);
      $('esLoss').textContent = String(loss);
      $('esNetRoi').textContent = (netRoi >= 0 ? '+' : '') + netRoi.toFixed(1) + '%';
      $('esNetRoi').style.color = netRoi >= 0 ? 'var(--green)' : 'var(--red)';
    }
    renderPreWatches();
    if (!$('entrySignalsBody')) return;
    var q = esFilterQuery();
    var filtered = all.filter(function (s) {
      return (s.status === 'RUNNING' || s.status === 'PROFIT_TP1') && matchesEsFilter(s, q);
    });
    $('entrySignalsBody').innerHTML = filtered.length ? filtered.map(function (s) {
      var lev = s.leverage || 10;
      var slMove = s.entry ? Math.abs(s.entry - s.stopLoss) / s.entry * 100 : 0;
      var tp1 = s.takeProfits && s.takeProfits[0];
      var tp2 = s.takeProfits && s.takeProfits[1];
      var tp1Move = s.entry && tp1 ? Math.abs(tp1 - s.entry) / s.entry * 100 : 0;
      var tp2Move = s.entry && tp2 ? Math.abs(tp2 - s.entry) / s.entry * 100 : 0;
      var roi = (s.status === 'RUNNING' || s.status === 'PROFIT_TP1') && s.livePrice && s.entry
        ? calcLiveRoi(s, s.livePrice)
        : Number(s.roi || 0);
      var roiStr = (roi >= 0 ? '+' : '') + roi.toFixed(2) + '%';
      var roiCol = roi >= 0 ? 'var(--green)' : 'var(--red)';
      var badge = s.status === 'ALL_DONE' ? '<span class="pill SIGNAL">🏆 ALL TARGETS DONE</span>'
        : (s.status === 'CLOSED_BE' ? '<span class="pill SIGNAL">🟢 PROFIT TRADE (BE)</span>'
        : (s.status === 'PROFIT_TP1' ? '<span class="pill SIGNAL">🟢 PROFIT TRADE (TP1 · 🛡️ BE SL)</span>'
        : (s.status === 'LOSS' ? '<span class="pill" style="background:rgba(239,68,68,.2);color:var(--red)">🔴 LOSS (SL HIT)</span>'
        : (s.beMoved ? '<span class="pill SETUP_FORMING">🔵 RUNNING · 🛡️ BE SL</span>' : '<span class="pill SETUP_FORMING">🔵 RUNNING</span>'))));
      return '<tr><td><b>' + esc(s.symbol.replace(/USDT$/, '') + '/USDT.P') + '</b><br><span class="muted" style="font-size:11px">' + esc(s.tradeType || 'SCALP') + '</span></td>' +
        '<td>' + esc(s.direction) + ' <b>x' + lev + '</b></td>' +
        '<td>' + fmt(s.entry) + ' → <b>' + fmt(s.livePrice || s.entry) + '</b></td>' +
        '<td style="color:var(--red)">' + fmt(s.stopLoss) + '<br><span class="muted" style="font-size:11px">-' + slMove.toFixed(2) + '% (-' + (slMove * lev).toFixed(1) + '%)</span></td>' +
        '<td style="color:var(--green)">' + fmt(tp1) + ' (+' + (tp1Move * lev).toFixed(0) + '%)<br>' + fmt(tp2) + ' (+' + (tp2Move * lev).toFixed(0) + '%)</td>' +
        '<td style="font-weight:800;color:' + roiCol + '">' + roiStr + '</td>' +
        '<td>' + badge + ' <button class="btn-del" data-del-es="' + esc(s.id) + '" style="margin-left:6px;padding:2px 8px;font-size:11px" type="button">🗑 Remove</button></td></tr>';
    }).join('') : '<tr><td colspan="7" class="muted">No active entry signals right now.</td></tr>';
    document.querySelectorAll('[data-del-es]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        deleteEntrySignal(btn.dataset.delEs);
      });
    });
    if (typeof syncTvPriceLines === 'function') syncTvPriceLines();
    if (typeof renderChartTradeBar === 'function') renderChartTradeBar();
  }

  function renderChartTradeBar() {
    var bar = $('chartTradeLevelsBar');
    if (!bar) return;
    var sym = ($('symbol') && $('symbol').value) || (lastResult && lastResult.symbol);
    var activeTrade = (typeof mergedEntrySignals === 'function' ? mergedEntrySignals() : []).filter(function (s) {
      return s && s.symbol === sym && (s.status === 'RUNNING' || s.status === 'PROFIT_TP1');
    })[0];
    var src = activeTrade || (lastResult && lastResult.symbol === sym && (lastResult.status === 'SIGNAL' || lastResult.status === 'SETUP_FORMING') ? lastResult : null);
    if (!src) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    var lev = src.leverage || 10;
    var lp = src.livePrice || src.price || src.entry;
    var roi = activeTrade ? calcLiveRoi(activeTrade, lp) : 0;
    var roiCol = roi >= 0 ? 'var(--green)' : 'var(--red)';
    var tp1 = src.takeProfits && src.takeProfits[0];
    var tp2 = src.takeProfits && src.takeProfits[1];
    var slLabel = activeTrade && (activeTrade.beMoved || activeTrade.tp1Hit) ? '🛡️ BE SL' : 'SL';
    var tag = activeTrade ? (activeTrade.direction === 'LONG' ? '🟢 LONG' : '🔴 SHORT') + ' x' + lev : '⏳ ' + (src.direction || '') + ' x' + lev;
    bar.style.display = 'flex';
    bar.innerHTML =
      '<span><b>' + esc(sym.replace(/USDT$/, '') + '/USDT.P') + '</b> · ' + tag + '</span>' +
      '<span>Entry: <b style="color:#38bdf8">' + fmt(src.entry) + '</b></span>' +
      '<span>Live: <b>' + fmt(lp) + '</b></span>' +
      '<span>' + slLabel + ': <b style="color:var(--red)">' + fmt(src.stopLoss) + '</b></span>' +
      '<span>TP1: <b style="color:var(--green)">' + fmt(tp1) + '</b></span>' +
      '<span>TP2: <b style="color:var(--green)">' + fmt(tp2) + '</b></span>' +
      (activeTrade ? '<span>ROI: <b style="color:' + roiCol + '">' + (roi >= 0 ? '+' : '') + roi.toFixed(2) + '%</b></span>' : '');
  }

  function deleteEntrySignal(id) {
    if (!id) return;
    var all = mergedEntrySignals();
    var target = all.filter(function (x) { return x.id === id; })[0];
    if (target) {
      var symDisp = target.symbol.replace(/USDT$/, '') + '/USDT.P';
      tgSendAll('🗑️ SYSTEM REMOVED this Signal\n\n' + symDisp + ' (' + target.direction + ' · x' + (target.leverage || 10) + ')', target.replyIds);
    }
    fsEntrySignals = (fsEntrySignals || []).filter(function (x) { return x.id !== id; });
    lastCloudTrades = (lastCloudTrades || []).filter(function (t) { return t.id !== id; });
    if (db) {
      db.collection('entrySignals').doc(id).delete().catch(function () {});
      db.collection('botState').doc('main').get().then(function (doc) {
        if (!doc.exists) return;
        var d = doc.data() || {};
        if (Array.isArray(d.trades)) {
          var next = d.trades.filter(function (t) { return t && t.id !== id; });
          if (next.length !== d.trades.length) {
            return db.collection('botState').doc('main').set({ trades: next }, { merge: true });
          }
        }
      }).catch(function () {});
    }
    renderEntrySignals();
    updateSyncBadge();
  }

  function applyLivePriceMap(pMap) {
    if (!pMap) return;
    var watches = mergedPendingWatches();
    watches.forEach(function (w) {
      if (pMap[w.symbol]) { w.livePrice = pMap[w.symbol]; checkPreWatches(w.symbol, pMap[w.symbol]); }
    });
    var list = mergedEntrySignals();
    var changed = false;
    var milestoneChanged = false;
    list.forEach(function (s) {
      if (s.status !== 'RUNNING' && s.status !== 'PROFIT_TP1') return;
      var price = pMap[s.symbol];
      if (!price) return;
      changed = true;
      s.livePrice = price;
      s.updatedAtMs = Date.now();
      var long = s.direction === 'LONG';
      var move = long ? (price - s.entry) / s.entry * 100 : (s.entry - price) / s.entry * 100;
      s.roi = +(move * (s.leverage || 10)).toFixed(2);
      var tp1 = s.takeProfits && s.takeProfits[0];
      var tp2 = s.takeProfits && s.takeProfits[1];
      var slHit = long ? price <= s.stopLoss : price >= s.stopLoss;
      var tp2Hit = tp2 && (long ? price >= tp2 : price <= tp2);
      var tp1Hit = tp1 && (long ? price >= tp1 : price <= tp1);
      var symDisp = s.symbol.replace(/USDT$/, '') + '/USDT.P';
      if (tp2Hit) {
        s.status = 'ALL_DONE';
        milestoneChanged = true;
        tgSendAll('🏆 ALL TARGETS DONE (PROFIT TRADE)\n\n' + symDisp + ' HIT TP 2\nENTRY: ' + fmt(s.entry) + ' → NOW: ' + fmt(price) + '\nPROFIT: +' + Math.abs(move).toFixed(2) + '% · LEVERAGED (x' + s.leverage + '): +' + Math.abs(s.roi).toFixed(1) + '% ROI\n\n🏆 All Targets Done!', s.replyIds);
      } else if (slHit) {
        milestoneChanged = true;
        if (s.tp1Hit || s.beMoved) {
          s.status = 'CLOSED_BE';
          tgSendAll(
            s.tp1Hit
              ? 'ℹ️ PROFIT TRADE CLOSED AT BREAKEVEN\n\n' + symDisp + ' hit TP1 earlier; returned to BE (' + fmt(price) + '). Coin unlocked.'
              : '🛡️ BREAKEVEN SL HIT (RISK-FREE 0%)\n\n' + symDisp + ' returned to Entry Breakeven SL (' + fmt(price) + '). No loss! Coin unlocked.',
            s.replyIds
          );
        } else {
          s.status = 'LOSS';
          tgSendAll('🛑 SL HIT (LOSS)\n\n' + symDisp + ' HIT SL\nENTRY: ' + fmt(s.entry) + ' → NOW: ' + fmt(price) + '\nLOSS: ' + move.toFixed(2) + '% · LEVERAGED (x' + s.leverage + '): ' + s.roi.toFixed(1) + '% ROI', s.replyIds);
        }
      } else if (tp1Hit && !s.tp1Hit) {
        s.tp1Hit = true;
        s.beMoved = true;
        s.status = 'PROFIT_TP1';
        s.stopLoss = s.entry;
        milestoneChanged = true;
        tgSendAll('🎯 TP HIT — PROFIT TRADE\n\n' + symDisp + ' HIT TP 1\nENTRY: ' + fmt(s.entry) + ' → NOW: ' + fmt(price) + '\nPROFIT: +' + Math.abs(move).toFixed(2) + '% · LEVERAGED (x' + s.leverage + '): +' + Math.abs(s.roi).toFixed(1) + '% ROI\n\n✅ Profit Trade locked! SL moved to Breakeven. TP 2 still running.', s.replyIds);
      } else if (!s.beMoved && !s.tp1Hit && s.roi >= 15) {
        s.beMoved = true;
        s.stopLoss = s.entry;
        milestoneChanged = true;
        tgSendAll('🛡️ MOVE STOP LOSS TO BREAKEVEN (15%–20% PROFIT RULE)\n\n' + symDisp + ' (' + s.direction + ' · x' + (s.leverage || 10) + ')\nENTRY PRICE: ' + fmt(s.entry) + ' → NOW: ' + fmt(price) + '\nPROFIT: +' + Math.abs(move).toFixed(2) + '% · LEVERAGED ROI: +' + Math.abs(s.roi).toFixed(1) + '%\n\n✅ ACTION: Move Stop Loss to Entry Price (' + fmt(s.entry) + ') — Trade is now Risk-Free!', s.replyIds);
      }
    });
    if (changed) saveEntrySignals(list, milestoneChanged);
    renderEntrySignals();
    renderPreWatches(pMap);
    if ($('entriesUpdated')) {
      var runnerBadge = cloudRunnerActive
        ? ' · ☁️ Cloud 24/7 ON'
        : ' · ⚠️ Cloud Runner OFF (browser-only)';
      $('entriesUpdated').textContent = 'Live ' + new Date().toLocaleTimeString() + runnerBadge;
    }
  }

  function connectEntryLiveStream() {
    if (entryWs && (entryWs.readyState === 0 || entryWs.readyState === 1)) return;
    try {
      entryWs = new WebSocket('wss://fstream.binance.com/ws/!miniTicker@arr');
      entryWs.onmessage = function (ev) {
        try {
          var arr = JSON.parse(ev.data);
          if (!Array.isArray(arr) || !arr.length) return;
          var activeSyms = {};
          mergedEntrySignals().forEach(function (s) {
            if (s && (s.status === 'RUNNING' || s.status === 'PROFIT_TP1')) activeSyms[s.symbol] = true;
          });
          mergedPendingWatches().forEach(function (w) { if (w && w.symbol) activeSyms[w.symbol] = true; });
          var pMap = {};
          var any = false;
          for (var i = 0; i < arr.length; i++) {
            var it = arr[i];
            if (it && it.s && activeSyms[it.s] && it.c) {
              pMap[it.s] = +it.c;
              any = true;
            }
          }
          if (any && Date.now() - lastEntryWsRender >= 800) {
            lastEntryWsRender = Date.now();
            applyLivePriceMap(pMap);
          }
        } catch (e) {}
      };
      entryWs.onclose = function () { setTimeout(connectEntryLiveStream, 5000); };
      entryWs.onerror = function () { try { entryWs.close(); } catch (e) {} };
    } catch (e) {}
  }

  var esPolling = false;
  function pollEntrySignals() {
    if (esPolling) return;
    var list = mergedEntrySignals();
    var active = list.filter(function (s) { return s.status === 'RUNNING' || s.status === 'PROFIT_TP1'; });
    var watches = mergedPendingWatches();
    if (!active.length && !watches.length) { renderEntrySignals(); return; }
    esPolling = true;
    var syms = [];
    active.forEach(function (s) { if (syms.indexOf(s.symbol) < 0) syms.push(s.symbol); });
    watches.forEach(function (w) { if (syms.indexOf(w.symbol) < 0) syms.push(w.symbol); });
    Promise.all(syms.map(function (sym) {
      return fetch(FAPI + '/fapi/v1/ticker/price?symbol=' + sym)
        .then(function (r) { return r.json(); })
        .then(function (t) { return [sym, t && t.price ? +t.price : null]; })
        .catch(function () { return [sym, null]; });
    })).then(function (pairs) {
      var pMap = {};
      pairs.forEach(function (x) { if (x[1] !== null) pMap[x[0]] = x[1]; });
      applyLivePriceMap(pMap);
    }).catch(function () {}).then(function () { esPolling = false; });
  }

  function sendSignal2Step(r, replyMap, candles) {
    if (!canEnterNewTrade(r.symbol)) return;
    enteringSymbols[r.symbol] = true;
    var lev = r.leverage || 10;
    var newEntry = {
      id: r.symbol + '-' + Date.now(), symbol: r.symbol, direction: r.direction,
      leverage: lev, entry: r.entry, livePrice: r.price || r.entry,
      stopLoss: r.stopLoss, originalStopLoss: r.stopLoss, takeProfits: r.takeProfits,
      tp1Hit: false, beMoved: false, status: 'RUNNING', roi: 0,
      tradeType: r.tradeType || 'SCALP',
      replyIds: replyMap || {},
      openedAt: new Date().toISOString(), updatedAtMs: Date.now()
    };
    var entries = loadEntrySignals();
    entries.push(newEntry);
    saveEntrySignals(entries, true, [newEntry]);
    renderEntrySignals();
    var token = ($('tgToken') && $('tgToken').value.trim()) || lastTgTokenMem;
    if (!token || !tgGroups || !tgGroups.length) {
      delete enteringSymbols[r.symbol];
      return;
    }
    var slMove = r.entry ? Math.abs(r.entry - r.stopLoss) / r.entry * 100 : 0;
    var tp1Move = r.entry && r.takeProfits[0] ? Math.abs(r.takeProfits[0] - r.entry) / r.entry * 100 : 0;
    var tp2Move = r.entry && r.takeProfits[1] ? Math.abs(r.takeProfits[1] - r.entry) / r.entry * 100 : 0;
    var symDisp = r.symbol.replace(/USDT$/, '') + '/USDT.P';
    var caption = [
      (r.direction === 'LONG' ? '🟢 LONG ENTRY' : '🔴 SHORT ENTRY') + ' (' + (r.tradeType || 'SCALP') + ')',
      symDisp,
      'Direction: ' + r.direction,
      'ENTRY PRICE: ' + fmt(r.entry),
      'STOP LOSS: ' + fmt(r.stopLoss) + ' (-' + slMove.toFixed(2) + '% | -' + (slMove * lev).toFixed(1) + '% at x' + lev + ')',
      'TP 1: ' + fmt(r.takeProfits[0]) + ' (+' + tp1Move.toFixed(2) + '% | +' + (tp1Move * lev).toFixed(1) + '% ROI at x' + lev + ')',
      'TP 2: ' + fmt(r.takeProfits[1]) + ' (+' + tp2Move.toFixed(2) + '% | +' + (tp2Move * lev).toFixed(1) + '% ROI at x' + lev + ')', '',
      'LEVERAGE: x' + lev + ' (isolated)',
      'SCORE: ' + r.score + '/100 (' + r.grade + ') · RR 1:' + (r.rr || 2),
      r.manipulation ? 'MANIPULATION: ' + r.manipulation.type : ''
    ].filter(Boolean).join('\n');
    // Step 1: Send single "SIGNAL INCOMING" message
    tgSendAll('🚨 SIGNAL INCOMING ...', replyMap, function () {
      // Step 2: Send Clean Signal Details text (no image) & store message_id for TP/SL reply
      tgSendAll(caption, replyMap, function (msgIds) {
        if (msgIds && Object.keys(msgIds).length) {
          newEntry.replyIds = msgIds;
          saveEntrySignals(loadEntrySignals(), true, [newEntry]);
        }
        delete enteringSymbols[r.symbol];
      });
    });
  }

  function checkPreWatches(symbol, priceNow) {
    var watches = loadPreWatches();
    if (!watches.length) return;
    watches.forEach(function (w) {
      if (w.symbol !== symbol) return;
      var long = w.direction === 'LONG';
      var tp1 = w.takeProfits && w.takeProfits[0];
      var hitTp = tp1 && (long ? priceNow >= tp1 : priceNow <= tp1);
      var hitSl = w.stopLoss && (long ? priceNow <= w.stopLoss : priceNow >= w.stopLoss);
      var inZone = w.entryZone && priceNow >= w.entryZone.low && priceNow <= w.entryZone.high;
      var ageMin = (Date.now() - (w.createdAt || Date.now())) / 60000;
      var maxMin = (w.tradeType || '').indexOf('DAY') >= 0 ? 180 : 60;
      var symDisp = w.symbol.replace(/USDT$/, '') + '/USDT.P';
      if (hitTp) {
        deletePendingItem(w);
        tgSendAll('⚠️ ENTRY MISSED — DO NOT ENTER\n\n' + symDisp + ' (' + w.direction + ')\nReason: TP1 (' + fmt(tp1) + ') hit before tapping Watch Zone — Entry Missing!\nCurrent Price: ' + fmt(priceNow) + '\n\n❌ Entry Missing — do not chase!', w.replyIds);
      } else if (hitSl) {
        deletePendingItem(w);
        tgSendAll('⚠️ ENTRY MISSED — DO NOT ENTER\n\n' + symDisp + ' (' + w.direction + ')\nReason: SL (' + fmt(w.stopLoss) + ') breached before entry — setup cancelled.\nCurrent Price: ' + fmt(priceNow), w.replyIds);
      } else if (inZone) {
        deletePendingItem(w);
        if (canEnterNewTrade(w.symbol)) {
          sendSignal2Step({ ...w, price: priceNow, status: 'SIGNAL' }, w.replyIds, w.symbol === $('symbol').value ? lastCandles : null);
        }
      } else if (ageMin > maxMin) {
        deletePendingItem(w);
        tgSendAll('⚠️ ENTRY MISSED — DO NOT ENTER\n\n' + symDisp + ' (' + w.direction + ')\nReason: Entry Missing (watch expired before tapping zone).\nCurrent Price: ' + fmt(priceNow), w.replyIds);
      }
    });
  }

  function sendLiveTelegram(r) {
    if (cloudRunnerActive) return;
    if (!canEnterNewTrade(r.symbol)) return;
    var token = ($('tgToken') && $('tgToken').value.trim()) || lastTgTokenMem;
    if (!token || !tgGroups || !tgGroups.length) return;
    var tgKey = r.symbol + '|' + r.status + '|' + r.direction + '|' + r.entry + '|' + new Date().toISOString().slice(0, 13);
    if (fsDedupe.sentTg[tgKey]) return;
    fsDedupe.sentTg[tgKey] = 1;
    saveDedupeCloud();
    var symDisp = r.symbol.replace(/USDT$/, '') + '/USDT.P';
    if (r.status === 'SETUP_FORMING') {
      var levP = r.leverage || 10;
      var slMoveP = r.entry ? Math.abs(r.entry - r.stopLoss) / r.entry * 100 : 0;
      var tp1MoveP = r.entry && r.takeProfits[0] ? Math.abs(r.takeProfits[0] - r.entry) / r.entry * 100 : 0;
      var tp2MoveP = r.entry && r.takeProfits[1] ? Math.abs(r.takeProfits[1] - r.entry) / r.entry * 100 : 0;
      var preText = [
        "⏳ PRE-SIGNAL ALERT (DON'T ENTER)", '',
        symDisp,
        r.direction + ' (' + (r.tradeType || 'SCALP') + ')',
        'LEVERAGE: x' + levP,
        'Current Price: ' + fmt(r.price),
        'Watch Zone: ' + (r.entryZone ? fmt(r.entryZone.low) + ' – ' + fmt(r.entryZone.high) : fmt(r.entry)),
        'SL: ' + fmt(r.stopLoss) + ' (-' + slMoveP.toFixed(2) + '% | -' + (slMoveP * levP).toFixed(1) + '% at x' + levP + ')',
        'TP 1: ' + fmt(r.takeProfits[0]) + ' (+' + tp1MoveP.toFixed(2) + '% | +' + (tp1MoveP * levP).toFixed(1) + '% ROI at x' + levP + ')',
        'TP 2: ' + fmt(r.takeProfits[1]) + ' (+' + tp2MoveP.toFixed(2) + '% | +' + (tp2MoveP * levP).toFixed(1) + '% ROI at x' + levP + ')',
        'SCORE: ' + r.score + '/100 (' + r.grade + ')', '',
        "Wait for price to tap Watch Zone — DO NOT ENTER until entry signal confirms."
      ].join('\n');
      tgSendAll(preText, null, function (msgIds) {
        savePreWatchDoc({
          id: r.symbol, symbol: r.symbol, direction: r.direction, tradeType: r.tradeType,
          entry: r.entry, entryZone: r.entryZone, stopLoss: r.stopLoss,
          takeProfits: r.takeProfits, rr: r.rr, leverage: r.leverage,
          score: r.score, grade: r.grade, replyIds: msgIds, createdAt: Date.now()
        });
        renderPreWatches();
      });
    } else {
      if (!canEnterNewTrade(r.symbol)) return;
      var watches = loadPreWatches();
      var match = watches.filter(function (w) { return w.symbol === r.symbol; })[0];
      sendSignal2Step(r, match ? match.replyIds : null, r.symbol === $('symbol').value ? lastCandles : null);
      if (match) deletePendingItem(match);
    }
  }

  function recordSignal(r) {
    if (r.status !== 'SIGNAL' && r.status !== 'SETUP_FORMING') return;
    var key = r.symbol + '|' + r.status + '|' + r.direction + '|' + r.entry + '|' +
              new Date(r.time).toISOString().slice(0, 13);
    if (fsDedupe.seen[key]) return;
    fsDedupe.seen[key] = 1;
    saveDedupeCloud();
    saveJournalItem({
      symbol: r.symbol, status: r.status, direction: r.direction, score: r.score,
      grade: r.grade, entry: r.entry, stopLoss: r.stopLoss, takeProfits: r.takeProfits, time: r.time
    });
    renderJournal();
    sendLiveTelegram(r);
    if (window.Notification && Notification.permission === 'granted') {
      new Notification('ICT ' + r.status + ' ' + r.direction + ' ' + r.symbol, {
        body: 'Score ' + r.score + ' (' + r.grade + ') · Entry ' + fmt(r.entry) +
              ' · SL ' + fmt(r.stopLoss) + ' · TP ' + r.takeProfits.map(fmt).join(' / ')
      });
    }
  }

  // ---------- render ----------
  function render(r) {
    var st = $('status');
    st.textContent = r.status.replace('_', ' ');
    st.className = 'status ' + r.status;
    $('direction').textContent = r.direction
      ? (r.direction === 'LONG' ? '▲ LONG' : '▼ SHORT') + ' (' + (r.tradeType || 'SCALP') + ') · ' +
        r.symbol.replace(/USDT$/, '') + '/USDT.P · price ' + fmt(r.price) +
        (r.leverage ? ' · leverage x' + r.leverage + ' isolated' : '')
      : r.symbol + ' (' + (r.tradeType || 'SCALP') + ') · price ' + fmt(r.price) + ' · waiting for manipulation';
    $('scoreFill').style.width = r.score + '%';
    $('scoreText').textContent = 'Score ' + r.score + ' / 100 · grade ' + r.grade + ' · signal threshold 75';
    $('manipulation').textContent = r.manipulation
      ? 'Manipulation: ' + r.manipulation.type + ' at ' + fmt(r.manipulation.poolPrice) +
        ' (' + r.manipulation.candlesAgo + ' candles ago)'
      : 'Manipulation: none detected yet. The bot is watching liquidity pools, not chasing candles.';
    $('bias').textContent = (r.bias ? 'HTF bias: ' + r.bias.bias + ' — ' + r.bias.detail : '') +
      (r.pdh && r.pdl ? ' · PDH ' + fmt(r.pdh) + ' / PDL ' + fmt(r.pdl) : '');
    $('warnings').innerHTML = (r.warnings || []).map(function (w) {
      return '<div class="warn">⚠ ' + w + '</div>';
    }).join('');
    $('entryZone').textContent = r.entryZone ? fmt(r.entryZone.low) + ' – ' + fmt(r.entryZone.high) : '—';
    $('entry').textContent = fmt(r.entry);
    $('stop').textContent = fmt(r.stopLoss);
    $('rr').textContent = r.rr ? '1 : ' + r.rr : '—';
    $('tp1').textContent = r.takeProfits[0] ? fmt(r.takeProfits[0]) : '—';
    $('tp2').textContent = r.takeProfits[1] ? fmt(r.takeProfits[1]) : '—';
    $('invalidation').textContent = r.invalidation || '';
    list('confirmations', r.confirmations, 'None yet.');
    list('missing', r.missing, 'Nothing missing — all confirmations present.');
    $('updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  }

  function scan(force) {
    nextChartAt = Date.now() + 60000;
    var symbol = $('symbol').value, interval = $('interval').value;
    var expectedKey = symbol.toLowerCase() + '@kline_' + interval + '/' + symbol.toLowerCase() + '@aggTrade';
    if (!force && liveWs && liveWsKey === expectedKey && liveWs.readyState === 1 && lastCandles && lastCandles.length) {
      // WebSocket is streaming live: only refresh HTF/Daily/Corr context silently without resetting candles.
      var htf = HTF_MAP[interval] || '15m';
      Promise.all([
        fetchKlines(symbol, htf, 200),
        fetchKlines(symbol, '1d', 30).catch(function () { return null; }),
        fetchKlines(CORRELATED[symbol] || 'BTCUSDT', interval, 200).catch(function () { return null; })
      ]).then(function (d) {
        lastHtfCandles = d[0];
        lastDailyCandles = d[1];
        lastCorrCandles = symbol === 'BTCUSDT' ? null : d[2];
      }).catch(function () {});
      return;
    }
    $('updated').textContent = 'Connecting live stream…';
    $('updated').style.color = 'var(--muted)';
    analyzeSymbol(symbol, interval, true).then(function (out) {
      lastCandles = out.candles; lastResult = out.result;
      render(out.result);
      drawChart();
      recordSignal(out.result);
      connectLiveCandle(symbol, interval);
    }).catch(function (e) {
      $('updated').textContent = 'Data error: ' + e.message + ' (check connection, then Scan again)';
    });
  }

  function logScan(lines) {
    var el = $('scanLog');
    if (!el) return;
    el.textContent = lines.join('\n');
    el.scrollTop = el.scrollHeight;
  }

  function scanWatchlist() {
    nextWatchAt = Date.now() + 60000;
    var interval = $('interval').value;
    var modeLabel = MODE_MAP[interval] || 'SCALP';
    var logs = ['[' + new Date().toLocaleTimeString() + '] 1) Fetching CryptoBubbles live coins + Binance USDT.P perpetuals (' + modeLabel + ')…'];
    logScan(logs);
    Promise.all([
      fetch(BUBBLES_URL).then(function (r) { return r.json(); }).catch(function () { return null; }),
      fetch(FAPI + '/fapi/v1/exchangeInfo').then(function (r) { return r.json(); }),
      fetch(FAPI + '/fapi/v1/ticker/24hr').then(function (r) { return r.json(); })
    ]).then(function (data) {
      var bubblesRaw = data[0], valid = {}, tickerMap = {};
      var perpList = [];
      data[1].symbols.forEach(function (x) {
        if (x.contractType === 'PERPETUAL' && x.quoteAsset === 'USDT' && x.status === 'TRADING') {
          valid[x.symbol] = true;
          perpList.push(x.symbol);
        }
      });
      if (perpList.length) updateCoinDatalist(perpList);
      data[2].forEach(function (t) { tickerMap[t.symbol] = t; });
      var picked = [];
      var rows = Array.isArray(bubblesRaw) ? bubblesRaw : (bubblesRaw && bubblesRaw.value) || [];
      if (rows.length) {
        var seen = {};
        rows.forEach(function (c) {
          if (!c || c.stable || !c.symbols || !c.symbols.binance) return;
          if (c.symbols.binance.slice(-5) !== '_USDT') return;
          var sym = c.symbols.binance.replace('_', '');
          if (seen[sym] || !valid[sym]) return;
          var t = tickerMap[sym];
          if (!t || +t.quoteVolume < 15000000) return;
          seen[sym] = true;
          var p = c.performance || {};
          var mom = Math.abs(p.min15 || 0) * 2 + Math.abs(p.hour || 0) + Math.abs(p.min5 || 0);
          picked.push({ sym: sym, mom: mom, vol: +t.quoteVolume, min15: p.min15 || 0, hour: p.hour || 0, src: 'CryptoBubbles' });
        });
        picked.sort(function (a, b) { return (b.mom - a.mom) || (b.vol - a.vol); });
        picked = picked.slice(0, 24);
      }
      if (!picked.length && cloudBubbleCoins && cloudBubbleCoins.length) {
        picked = cloudBubbleCoins.slice(0, 24).map(function (c) {
          return { sym: c.symbol, mom: Math.abs(c.min15 || 0), vol: 0, min15: c.min15 || 0, hour: c.hour || 0, src: 'CryptoBubbles (Cloud)' };
        });
      }
      if (!picked.length) {
        picked = data[2]
          .filter(function (t) { return valid[t.symbol] && +t.quoteVolume >= 15000000; })
          .sort(function (a, b) { return Math.abs(+b.priceChangePercent) - Math.abs(+a.priceChangePercent); })
          .slice(0, 24).map(function (t) {
            return { sym: t.symbol, mom: Math.abs(+t.priceChangePercent), vol: +t.quoteVolume, min15: +t.priceChangePercent, hour: +t.priceChangePercent, src: 'Binance Top Movers' };
          });
      }
      $('bubbleChips').innerHTML = picked.map(function (x) {
        var chg = (x.min15 >= 0 ? '+' : '') + Number(x.min15).toFixed(2) + '% (15m)';
        return '<button class="btn" style="padding:5px 10px;font-size:12px" data-pick="' + esc(x.sym) + '">' +
          esc(x.sym.replace(/USDT$/, '')) + '/USDT.P · ' + chg + '</button>';
      }).join('');
      document.querySelectorAll('#bubbleChips [data-pick]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          selectDashboardSymbol(btn.dataset.pick);
        });
      });
      applyScanFilter();
      logs.push('2) Picked ' + picked.length + ' active coins from ' + picked[0].src + ': ' +
        picked.map(function (x) { return x.sym.replace(/USDT$/, ''); }).join(', '));
      logs.push('3) Running ICT Manipulation Engine (' + interval + ' / ' + (HTF_MAP[interval] || '15m') + ' HTF)…');
      logScan(logs);
      return Promise.all(picked.map(function (item) {
        return analyzeSymbol(item.sym, interval).then(function (out) {
          var r = out.result;
          if (r.score >= 50) {
            var manip = r.manipulation ? r.manipulation.type : 'no sweep';
            logs.push('   • ' + item.sym.replace(/USDT$/, '') + '/USDT.P [' + modeLabel + '] → ' +
              r.status + ' | score ' + r.score + ' (' + r.grade + ') | ' + manip +
              (r.direction ? ' | ' + r.direction + ' x' + (r.leverage || '-') : ''));
            logScan(logs);
          }
          return r;
        }).catch(function () { return null; });
      }));
    }).then(function (results) {
      var filtered = results.filter(function (r) { return r && r.score >= 50; })
        .sort(function (a, b) { return b.score - a.score; });
      if (!filtered.length) {
        logs.push('   (No Grade C / B / A / A+ setups ≥ 50 in this scan — waiting for manipulation.)');
        logScan(logs);
      }
      $('watchlist').innerHTML = filtered.map(function (r) {
        return '<tr class="row" data-symbol="' + r.symbol + '"><td><b>' +
          r.symbol.replace(/USDT$/, '') + '/USDT.P</b></td>' +
          '<td>' + fmt(r.price) + '</td>' +
          '<td><span class="pill ' + r.status + '">' + r.status.replace('_', ' ') + '</span></td>' +
          '<td>' + (r.direction || '—') + (r.leverage ? ' x' + r.leverage : '') + '</td>' +
          '<td>' + r.score + ' (' + r.grade + ')</td>' +
          '<td class="muted">' + (r.manipulation ? r.manipulation.type : 'none yet') + '</td></tr>';
      }).join('') || '<tr><td colspan="6" class="muted">No Grade C / B / A / A+ signals right now (hiding &lt; 50).</td></tr>';
      document.querySelectorAll('#watchlist tr.row').forEach(function (row) {
        row.addEventListener('click', function () {
          selectDashboardSymbol(row.dataset.symbol);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      });
      applyScanFilter();
      results.forEach(function (r) {
        if (!r) return;
        checkPreWatches(r.symbol, r.price);
        recordSignal(r);
      });
    }).catch(function () {
      $('watchlist').innerHTML = '<tr><td colspan="6" class="muted">Scanner data unavailable.</td></tr>';
    });
  }

  // ---------- Firestore panels: open trades, news, learning ----------
  function loadPanels() {
    if (!db) {
      $('openTrades').innerHTML = '<li class="muted">Firebase not connected.</li>';
      $('newsList').innerHTML = '<li class="muted">Firebase not connected.</li>';
      return;
    }
    db.collection('botState').doc('main').get().then(function (doc) {
      if (doc.exists && Array.isArray(doc.data().bubbleCoins)) {
        cloudBubbleCoins = doc.data().bubbleCoins;
      }
      if (doc.exists && doc.data().lastRunnerAt) {
        lastRunnerAtMs = new Date(doc.data().lastRunnerAt).getTime() || 0;
        cloudRunnerActive = (Date.now() - lastRunnerAtMs) < 12 * 60 * 1000;
      } else {
        cloudRunnerActive = false;
      }
      fsCloudPreAlerts = doc.exists && Array.isArray(doc.data().pendingPreAlerts) ? doc.data().pendingPreAlerts : [];
      var trades = doc.exists ? (doc.data().trades || []) : [];
      renderEntrySignals(trades);
      var open = trades.filter(function (t) { return t.status === 'OPEN' || t.status === 'PENDING'; });
      $('openTrades').innerHTML = open.length ? open.map(function (t) {
        var delBtn = t.status === 'PENDING'
          ? ' <button class="btn-del" data-del-trade="' + esc(t.id || t.symbol) + '" style="margin-left:8px;padding:2px 8px;font-size:11px" type="button">🗑 Delete</button>'
          : '';
        return '<li><b>' + t.direction + ' ' + t.symbol.replace(/USDT$/, '') + '/USDT.P</b> x' +
          t.leverage + ' · entry ' + fmt(t.entry) + ' · SL ' + fmt(t.stopLoss) +
          ' · TP ' + t.takeProfits.map(fmt).join(' / ') +
          (t.tp1Hit ? ' · TP1 hit, SL at breakeven' : (t.beMoved ? ' · 🛡️ BE SL' : '')) +
          ' <span class="muted">(' + t.status + ')</span>' + delBtn + '</li>';
      }).join('') : '<li class="muted">No open virtual trades. The bot is scanning the USDT.P market.</li>';
      document.querySelectorAll('[data-del-trade]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var t = open.filter(function (x) { return (x.id || x.symbol) === btn.dataset.delTrade; })[0];
          if (t) deletePendingItem({ id: t.id || t.symbol, symbol: t.symbol, _cloudPendingTradeId: t.id }).then(loadPanels);
        });
      });
    }).catch(function () {
      $('openTrades').innerHTML = '<li class="muted">Create the Firestore database first, then the runner fills this in.</li>';
    });
    db.collection('news').orderBy('publishedAt', 'desc').limit(8).get().then(function (qs) {
      var items = [];
      qs.forEach(function (d) { items.push(d.data()); });
      $('newsList').innerHTML = items.length ? items.map(function (n) {
        return '<li>' + (n.highImpact ? '🔴 ' : '') + n.title +
          ' <span class="muted">— ' + n.source + '</span></li>';
      }).join('') : '<li class="muted">No news captured yet — the runner captures it automatically.</li>';
    }).catch(function () {
      $('newsList').innerHTML = '<li class="muted">No news captured yet — the runner captures it automatically.</li>';
    });
    db.collection('learningStats').doc('latest').get().then(function (doc) {
      if (!doc.exists) return;
      var s = doc.data();
      var aiRule = s.aiLessons && s.aiLessons.focusRule
        ? ' · 🧠 AI Rule (' + (s.aiLessons.model || 'AI') + '): ' + s.aiLessons.focusRule
        : '';
      $('learningLine').textContent = '🧠 Self-training: ' + (s.closedTrades || 0) +
        ' closed virtual trades · win rate ' + (s.winRate == null ? '-' : s.winRate + '%') +
        ' · avg ' + (s.avgR == null ? '-' : s.avgR + 'R') +
        ' · signal threshold ' + (s.threshold || 75) + '. ' + (s.reason || '') + aiRule;
    }).catch(function () {});
  }

  function callConfiguredAi(promptText) {
    var provider = $('aiProvider') ? $('aiProvider').value : '';
    var apiKey = $('aiKey') ? $('aiKey').value.trim() : '';
    var model = $('aiModel') ? $('aiModel').value : '';
    var baseURL = $('aiBaseUrl') ? $('aiBaseUrl').value.trim() : '';
    if (!provider || !apiKey || !model) {
      return Promise.reject(new Error('Configure AI API Key & Model in Settings first.'));
    }
    if (provider === 'gemini') {
      var gUrl = 'https://generativelanguage.googleapis.com/v1beta/models/' +
        encodeURIComponent(model) + ':generateContent?key=' + encodeURIComponent(apiKey);
      return fetch(gUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
      }).then(function (r) {
        if (!r.ok) throw new Error('Gemini HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        var parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
        return parts.map(function (p) { return p.text || ''; }).join('');
      });
    }
    if (provider === 'anthropic') {
      var aBase = (baseURL || 'https://api.anthropic.com/v1').replace(/\/$/, '');
      return fetch(aBase + '/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: model, max_tokens: 300, messages: [{ role: 'user', content: promptText }] })
      }).then(function (r) {
        if (!r.ok) throw new Error('Anthropic HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        return (j.content || []).map(function (c) { return c.text || ''; }).join('');
      });
    }
    var oBase = (baseURL || 'https://api.openai.com/v1').replace(/\/$/, '');
    return fetch(oBase + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({ model: model, messages: [{ role: 'user', content: promptText }] })
    }).then(function (r) {
      if (!r.ok) throw new Error('OpenAI HTTP ' + r.status);
      return r.json();
    }).then(function (j) {
      return (((j.choices || [])[0] || {}).message || {}).content || '';
    });
  }

  function runAiSelfTraining() {
    var closed = mergedEntrySignals().filter(function (s) {
      return s.status === 'ALL_DONE' || s.status === 'CLOSED_BE' || s.status === 'LOSS';
    });
    if (!closed.length) {
      setStatus('aiTrainStatus', 'Need at least 1 closed TP/SL trade to AI self-train.', 'err');
      return;
    }
    setStatus('aiTrainStatus', 'Training AI on ' + closed.length + ' closed trades…');
    var summary = closed.slice(0, 20).map(function (s) {
      return { symbol: s.symbol, direction: s.direction, status: s.status, roi: s.roi, lev: s.leverage, tradeType: s.tradeType };
    });
    var ask = [
      'You are self-training an ICT Crypto Perpetuals bot using its closed virtual trade history.',
      'Reply ONLY JSON: {"lessons":["rule 1","rule 2","rule 3"],"focusRule":"1 short sentence"}',
      'Closed trades: ' + JSON.stringify(summary)
    ].join('\n');
    callConfiguredAi(ask).then(function (raw) {
      var m = (raw || '').match(/\{[\s\S]*\}/);
      if (!m) throw new Error('Non-JSON AI reply');
      var j = JSON.parse(m[0]);
      var model = $('aiModel') ? $('aiModel').value : 'AI';
      var aiLessons = {
        lessons: Array.isArray(j.lessons) ? j.lessons.slice(0, 4).map(String) : [],
        focusRule: String(j.focusRule || (j.lessons && j.lessons[0]) || ''),
        model: model, trainedTrades: closed.length, trainedAt: new Date().toISOString()
      };
      if (db) {
        db.collection('learningStats').doc('latest').set({ aiLessons: aiLessons }, { merge: true }).catch(function () {});
      }
      setStatus('aiTrainStatus', '✅ Trained (' + model + '): ' + aiLessons.focusRule, 'ok');
    }).catch(function (e) {
      setStatus('aiTrainStatus', '❌ ' + e.message + ' (GitHub cloud runner also trains automatically with saved key).', 'err');
    });
  }

  // ---------- Settings: Telegram groups ----------
  var tgGroups = [];
  function renderGroups() {
    $('tgList').innerHTML = tgGroups.length ? tgGroups.map(function (g, i) {
      return '<li><b>' + esc(g.name || g.chatId) + '</b> <span class="muted">' + esc(g.chatId) +
        ' · signals ' + (g.signals === false ? 'off' : 'on') +
        ' · updates ' + (g.updates === false ? 'off' : 'on') + '</span> ' +
        '<button class="btn" data-tg-test="' + i + '">Send test</button> ' +
        '<button class="btn" data-tg-del="' + i + '">Remove</button></li>';
    }).join('') : '<li class="muted">No Telegram group added yet. Add your group/channel above.</li>';
    document.querySelectorAll('[data-tg-del]').forEach(function (b) {
      b.addEventListener('click', function () {
        tgGroups.splice(+b.dataset.tgDel, 1); saveGroups('Group removed.');
      });
    });
    document.querySelectorAll('[data-tg-test]').forEach(function (b) {
      b.addEventListener('click', function () {
        var g = tgGroups[+b.dataset.tgTest];
        if (!g) return;
        var token = $('tgToken').value.trim() || lastTgTokenMem;
        if (token) {
          $('tgStatus').textContent = 'Sending test message to ' + (g.name || g.chatId) + '…';
          fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/sendMessage', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: g.chatId,
              text: '✅ ICT Signal Bot connected to "' + (g.name || g.chatId) + '". Entry signals and TP/SL updates will arrive here.'
            })
          }).then(function (r) { return r.json(); }).then(function (j) {
            if (!j.ok) throw new Error(j.description || 'Telegram API error');
            $('tgStatus').textContent = '✅ Test message sent to ' + (g.name || g.chatId) + '!';
          }).catch(function (e) {
            $('tgStatus').textContent = '❌ Test failed: ' + e.message + ' (make sure Bot is Admin with Post Messages permission).';
          });
        } else {
          g.testRequested = true;
          saveGroups('Save Bot Token above for instant test, or wait for the next runner cycle.');
        }
      });
    });
  }
  function setStatus(id, msg, kind) {
    var el = $(id);
    if (!el) return;
    el.textContent = msg;
    el.style.color = kind === 'ok' ? 'var(--green)' : (kind === 'err' ? 'var(--red)' : 'var(--amber)');
    el.style.fontWeight = kind ? '600' : '';
  }

  function saveGroups(msg) {
    if (!db) { setStatus('tgStatus', 'Firebase not connected.', 'err'); return; }
    setStatus('tgStatus', 'Saving…');
    db.collection('settings').doc('telegram').set({ groups: tgGroups }).then(function () {
      setStatus('tgStatus', '✅ ' + msg, 'ok');
      $('sumTgGroups').textContent = tgGroups.length ? '✅ ' + tgGroups.length + ' saved' : 'None added';
      renderGroups();
    }).catch(function (e) { setStatus('tgStatus', '❌ Save failed: ' + e.message, 'err'); });
  }
  function loadGroups() {
    if (!db) {
      $('tgList').innerHTML = '<li class="muted">Firebase not connected.</li>';
      $('sumTgGroups').textContent = '❌ Offline';
      return;
    }
    db.collection('settings').doc('telegram').get().then(function (doc) {
      tgGroups = doc.exists ? (doc.data().groups || []) : [];
      $('sumTgGroups').textContent = tgGroups.length ? '✅ ' + tgGroups.length + ' saved' : 'None added';
      renderGroups();
    }).catch(function (e) {
      $('tgList').innerHTML = '<li class="muted" style="color:var(--red)">Load failed: ' + esc(e.message) + '</li>';
      $('sumTgGroups').textContent = '❌ Error';
    });
  }
  $('tgAdd').addEventListener('click', function () {
    var chatId = $('tgChatId').value.trim();
    if (!chatId) { $('tgStatus').textContent = 'Enter the chat ID first.'; return; }
    tgGroups.push({
      name: $('tgName').value.trim() || chatId, chatId: chatId, enabled: true,
      signals: $('tgSignals').checked, updates: $('tgUpdates').checked,
      news: false, testRequested: true
    });
    $('tgName').value = ''; $('tgChatId').value = '';
    saveGroups('Group added. A test message arrives on the next runner cycle.');
  });

  // ---------- Settings: AI provider / key / model import & view/edit ----------
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function populateModels(models, selected) {
    var list = (models || []).filter(Boolean);
    if (selected && list.indexOf(selected) < 0) list.unshift(selected);
    $('aiModel').innerHTML = list.length
      ? list.map(function (m) {
          return '<option value="' + esc(m) + '"' + (m === selected ? ' selected' : '') + '>' + esc(m) + '</option>';
        }).join('')
      : '<option value="">— import or pick a model —</option>';
  }
  function bindToggle(btnId, inputId) {
    $(btnId).addEventListener('click', function () {
      var el = $(inputId);
      var show = el.type === 'password';
      el.type = show ? 'text' : 'password';
      $(btnId).textContent = show ? 'Hide' : 'Show';
    });
  }
  bindToggle('aiKeyToggle', 'aiKey');
  bindToggle('tgTokenToggle', 'tgToken');

  function aiSettings() { return {}; }

  $('aiJsonBtn').addEventListener('click', function () {
    var raw = $('aiJsonImport').value.trim();
    if (!raw) { $('aiStatus').textContent = 'Paste the JSON config first.'; return; }
    try {
      var cfg = JSON.parse(raw);
      var provs = cfg.provider || cfg;
      var provName = Object.keys(provs)[0];
      var p = provs[provName];
      if (!p || !p.models) throw new Error('No provider.models found in JSON');
      $('aiProvider').value = provName === 'anthropic' || provName === 'openai' || provName === 'gemini'
        ? provName : 'anthropic';
      if (p.options && p.options.baseURL) $('aiBaseUrl').value = p.options.baseURL;
      if (p.options && p.options.apiKey && p.options.apiKey.indexOf('***') < 0) {
        $('aiKey').value = p.options.apiKey;
      }
      var models = Object.keys(p.models);
      populateModels(models, models[0]);
      $('aiStatus').textContent = 'Imported ' + models.length + ' models from JSON (' + provName + '). Verify API key & click Save.';
    } catch (e) {
      $('aiStatus').textContent = 'JSON parse failed: ' + e.message;
    }
  });

  $('aiImport').addEventListener('click', function () {
    var provider = $('aiProvider').value, key = $('aiKey').value.trim();
    var base = $('aiBaseUrl').value.trim().replace(/\/$/, '');
    if (!key) { $('aiStatus').textContent = 'Paste or load an API key first.'; return; }
    $('aiStatus').textContent = 'Importing models…';
    var req;
    if (provider === 'gemini') {
      req = fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' +
        encodeURIComponent(key)).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }).then(function (j) {
          return (j.models || []).filter(function (m) {
            return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0;
          }).map(function (m) { return m.name.replace(/^models\//, ''); });
        });
    } else {
      if (!base) { $('aiStatus').textContent = 'Enter the provider base URL first.'; return; }
      var headers = provider === 'anthropic'
        ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
        : { Authorization: 'Bearer ' + key };
      req = fetch(base + '/models', { headers: headers }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      }).then(function (j) {
        return (j.data || j.models || []).map(function (m) { return m.id || m.name; }).filter(Boolean);
      });
    }
    req.then(function (models) {
      var prev = $('aiModel').value;
      populateModels(models, prev && models.indexOf(prev) >= 0 ? prev : models[0]);
      $('aiStatus').textContent = models.length + ' models imported. Choose any model and click Save.';
    }).catch(function (e) {
      $('aiStatus').textContent = 'Import failed: ' + e.message +
        ' (check key/base URL, or use Import from JSON above).';
    });
  });

  $('aiSave').addEventListener('click', function () {
    var models = Array.prototype.slice.call($('aiModel').options)
      .map(function (o) { return o.value; }).filter(Boolean);
    var s = {
      provider: $('aiProvider').value,
      baseURL: $('aiBaseUrl').value.trim(),
      model: $('aiModel').value,
      models: models
    };
    var key = $('aiKey').value.trim();
    if (!s.model) { $('aiStatus').textContent = 'Import and choose a model first.'; return; }
    if (!db) { $('aiStatus').textContent = 'Firebase not connected.'; return; }
    var writes = [
      db.collection('settings').doc('aiStatus').set({
        provider: s.provider, model: s.model, models: models, baseURL: s.baseURL,
        hasKey: !!key, updatedAt: new Date().toISOString()
      })
    ];
    if (key) {
      writes.push(db.collection('settings').doc('ai').set({
        provider: s.provider, baseURL: s.baseURL, model: s.model,
        apiKey: key, updatedAt: new Date().toISOString()
      }));
    } else {
      writes.push(db.collection('settings').doc('ai').set({
        provider: s.provider, baseURL: s.baseURL, model: s.model,
        updatedAt: new Date().toISOString()
      }, { merge: true }));
    }
    setStatus('aiStatus', 'Saving to Firebase…');
    Promise.all(writes).then(function () {
      $('sumAiModel').textContent = '✅ ' + s.provider + ' / ' + s.model;
      if (key) $('sumAiKey').textContent = '✅ Saved (••••' + key.slice(-4) + ')';
      setStatus('aiStatus', '✅ Saved: ' + s.provider + ' / ' + s.model +
        (key ? ' (API key saved — click Show to view).' : ' (model updated).'), 'ok');
    }).catch(function (e) { setStatus('aiStatus', '❌ Save failed: ' + e.message, 'err'); });
  });

  function loadAiSettings() {
    if (!db) {
      $('sumAiModel').textContent = '❌ Offline';
      $('sumAiKey').textContent = '❌ Offline';
      return;
    }
    db.collection('settings').doc('aiStatus').get().then(function (doc) {
      if (!doc.exists) {
        $('sumAiModel').textContent = 'Not configured';
        return;
      }
      var s = doc.data();
      $('aiProvider').value = s.provider || 'gemini';
      $('aiBaseUrl').value = s.baseURL || '';
      populateModels(s.models || [], s.model);
      $('sumAiModel').textContent = s.model ? '✅ ' + s.provider + ' / ' + s.model : 'Not selected';
      setStatus('aiStatus', '✅ Loaded: ' + s.provider + ' / ' + s.model, 'ok');
    }).catch(function (e) {
      $('sumAiModel').textContent = '❌ Error';
      setStatus('aiStatus', '❌ Load failed: ' + e.message, 'err');
    });
    db.collection('settings').doc('ai').get().then(function (doc) {
      if (!doc.exists || !doc.data().apiKey) {
        $('sumAiKey').textContent = 'Not saved';
        return;
      }
      var d = doc.data();
      $('aiKey').value = d.apiKey;
      if (d.provider) $('aiProvider').value = d.provider;
      if (d.baseURL !== undefined) $('aiBaseUrl').value = d.baseURL;
      $('sumAiKey').textContent = '✅ Saved (••••' + d.apiKey.slice(-4) + ')';
    }).catch(function (e) {
      $('sumAiKey').textContent = '❌ Error';
    });
  }

  function loadTelegramSecret() {
    if (!db) { $('sumTgToken').textContent = '❌ Offline'; return; }
    db.collection('settings').doc('telegramSecret').get().then(function (doc) {
      if (!doc.exists || !doc.data().token) {
        $('sumTgToken').textContent = 'Not saved';
        return;
      }
      var d = doc.data();
      lastTgTokenMem = d.token;
      $('tgToken').value = d.token;
      $('sumTgToken').textContent = '✅ Saved (••••' + d.token.slice(-4) + ')';
      setStatus('tgTokenStatus', '✅ Saved bot token loaded (click Show to view).', 'ok');
    }).catch(function (e) {
      $('sumTgToken').textContent = '❌ Error';
      setStatus('tgTokenStatus', '❌ Load failed: ' + e.message, 'err');
    });
  }

  $('tgTokenSave').addEventListener('click', function () {
    var token = $('tgToken').value.trim();
    if (!token) { setStatus('tgTokenStatus', 'Paste the bot token first.', 'err'); return; }
    lastTgTokenMem = token;
    if (!db) { setStatus('tgTokenStatus', 'Firebase not connected.', 'err'); return; }
    setStatus('tgTokenStatus', 'Saving bot token…');
    db.collection('settings').doc('telegramSecret').set({
      token: token, updatedAt: new Date().toISOString()
    }).then(function () {
      $('sumTgToken').textContent = '✅ Saved (••••' + token.slice(-4) + ')';
      setStatus('tgTokenStatus', '✅ Bot token saved! Use Show to view or Generate QR below.', 'ok');
    }).catch(function (e) { setStatus('tgTokenStatus', '❌ Save failed: ' + e.message, 'err'); });
  });

  $('tgQrBtn').addEventListener('click', function () {
    var token = $('tgToken').value.trim() || lastTgTokenMem;
    if (!token) {
      $('tgQrStatus').textContent = 'Enter or save your Bot Token above first.';
      return;
    }
    lastTgTokenMem = token;
    $('tgQrStatus').textContent = 'Fetching bot username…';
    fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/getMe')
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok || !j.result || !j.result.username) {
          throw new Error(j.description || 'Invalid bot token');
        }
        qrSessionCode = 'link_' + Math.random().toString(36).slice(2, 10);
        var mode = $('tgQrMode').value;
        var url;
        if (mode === 'channel') {
          url = 'https://t.me/' + j.result.username + '?startchannel&admin=post_messages';
        } else if (mode === 'group') {
          url = 'https://t.me/' + j.result.username + '?startgroup=' + qrSessionCode;
        } else {
          url = 'https://t.me/' + j.result.username + '?start=' + qrSessionCode;
        }
        if (window.qrcode) {
          var qr = window.qrcode(0, 'M');
          qr.addData(url);
          qr.make();
          $('tgQrBox').innerHTML = qr.createSvgTag(4, 0);
        } else {
          $('tgQrBox').innerHTML = '<a href="' + url + '" target="_blank" style="color:#000">' + url + '</a>';
        }
        $('tgWebLink').href = url;
        $('tgQrWrap').style.display = 'block';
        $('tgQrHint').textContent = mode === 'channel'
          ? 'Scan with Telegram or open Telegram Web, choose your Channel & add @' + j.result.username + ' as Admin, then click Detect Channels.'
          : 'Scan with Telegram (@' + j.result.username + '), tap Start / select group, then click Detect Channels.';
        $('tgQrStatus').textContent = 'QR ready for @' + j.result.username;
      }).catch(function (e) {
        $('tgQrStatus').textContent = 'QR failed: ' + e.message;
      });
  });

  $('tgQrVerify').addEventListener('click', function () {
    var token = $('tgToken').value.trim() || lastTgTokenMem;
    if (!token) {
      $('tgQrStatus').textContent = 'Enter or save your Bot Token above first.';
      return;
    }
    lastTgTokenMem = token;
    $('tgQrStatus').textContent = 'Detecting channels & groups from Telegram…';
    fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/getUpdates?limit=50')
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) throw new Error(j.description || 'getUpdates failed');
        var updates = (j.result || []).slice().reverse();
        var seenChats = {}, list = [];
        updates.forEach(function (u) {
          var chat = (u.my_chat_member && u.my_chat_member.chat) ||
                     (u.channel_post && u.channel_post.chat) ||
                     (u.edited_channel_post && u.edited_channel_post.chat) ||
                     (u.message && u.message.chat);
          if (!chat || seenChats[chat.id]) return;
          seenChats[chat.id] = true;
          list.push(chat);
        });
        if (!list.length) {
          $('tgDetectedWrap').style.display = 'none';
          $('tgQrStatus').textContent = 'No channel/group detected yet. Add the bot via QR / Telegram Web (or send a message in the channel), then click Detect Channels again.';
          return;
        }
        $('tgDetectedSelect').innerHTML = list.map(function (c) {
          var label = (c.title || c.username || c.first_name || 'Chat') + ' (' + c.type + ' · ' + c.id + ')';
          return '<option value="' + esc(c.id) + '" data-name="' + esc(c.title || c.username || c.first_name || c.id) + '">' + esc(label) + '</option>';
        }).join('');
        $('tgDetectedWrap').style.display = 'grid';
        $('tgChatId').value = String(list[0].id);
        $('tgName').value = list[0].title || list[0].username || list[0].first_name || 'Telegram Channel';
        $('tgQrStatus').textContent = 'Detected ' + list.length + ' channel(s)/group(s). Pick yours and click "Add Telegram group".';
      }).catch(function (e) {
        $('tgQrStatus').textContent = 'Detect failed: ' + e.message;
      });
  });

  $('tgUseDetected').addEventListener('click', function () {
    var sel = $('tgDetectedSelect');
    var opt = sel.options[sel.selectedIndex];
    if (!opt) return;
    $('tgChatId').value = opt.value;
    $('tgName').value = opt.getAttribute('data-name') || opt.value;
    $('tgQrStatus').textContent = 'Selected ' + $('tgName').value + ' (' + opt.value + ') — click "Add Telegram group" above to save.';
  });

  function tickClocks() {
    var kz = ICTEngine.killZone(new Date());
    $('slTime').textContent = kz.sriLankaTime;
    $('nyTime').textContent = kz.newYorkTime;
    $('kzName').textContent = kz.inKillZone ? kz.active.join(' + ') : 'Outside kill zone';
    $('kzClock').className = 'clock' + (kz.inKillZone ? ' live' : '');
  }

  function fmtCd(ms) {
    var s = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(s / 60), r = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }
  function tickCountdown() {
    var el = $('scanCountdown');
    var now = Date.now();
    if (el) {
      var cStr = nextChartAt ? fmtCd(nextChartAt - now) : '--:--';
      var wStr = nextWatchAt ? fmtCd(nextWatchAt - now) : '--:--';
      el.textContent = '⏱ Next chart: ' + cStr + ' · Next full scan: ' + wStr;
    }
    var cdEl = $('candleCloseCd');
    if (cdEl) {
      var sec = TF_SEC[$('interval').value] || 300;
      var rem = (sec * 1000) - (now % (sec * 1000));
      cdEl.textContent = 'Close: ' + fmtCd(rem);
    }
  }

  function renderStorage(st, sourceLabel) {
    if (!st) return;
    var usedMB = Number(st.usedMB || 0);
    var quotaMB = Number(st.quotaMB || 1024);
    var remMB = Number(st.remainingMB != null ? st.remainingMB : Math.max(0, quotaMB - usedMB));
    var pct = Math.min(100, Math.max(0.2, (usedMB / quotaMB) * 100));
    $('stQuota').textContent = quotaMB.toLocaleString() + ' MB (1 GiB)';
    $('stUsed').textContent = usedMB < 1
      ? (st.usedBytes / 1024).toFixed(2) + ' KB (' + usedMB.toFixed(4) + ' MB)'
      : usedMB.toFixed(2) + ' MB';
    $('stRemaining').textContent = remMB.toFixed(2) + ' MB';
    $('stRemaining').style.color = remMB < 100 ? 'var(--red)' : 'var(--green)';
    $('stAlert').textContent = remMB < 100 ? '⚠️ LOW (< 100 MB) — Telegram Alert Active' : '✅ Healthy (≥ 100 MB free)';
    $('stAlert').style.color = remMB < 100 ? 'var(--red)' : 'var(--green)';
    $('stBar').style.width = pct.toFixed(2) + '%';
    $('stBar').style.background = remMB < 100 ? 'var(--red)' : 'linear-gradient(90deg,var(--green),var(--accent2))';
    $('stMeta').textContent = 'Source: ' + sourceLabel + ' · Total docs: ' + (st.totalDocs || 0) +
      ' · Updated: ' + new Date(st.updatedAt || Date.now()).toLocaleTimeString();
    $('stTable').innerHTML = (st.breakdown || []).map(function (b) {
      var share = st.usedBytes > 0 ? ((b.bytes / st.usedBytes) * 100).toFixed(1) : '0.0';
      return '<tr><td><b>' + esc(b.collection) + '</b></td><td>' + b.docs + '</td><td>' +
        (b.kb >= 1024 ? (b.kb / 1024).toFixed(2) + ' MB' : b.kb.toFixed(2) + ' KB') +
        '</td><td class="muted">' + share + '%</td></tr>';
    }).join('') || '<tr><td colspan="4" class="muted">No documents yet.</td></tr>';
  }

  function measureStorageLive() {
    if (!db) return;
    var tasks = [
      db.collection('signals').get().then(function (qs) {
        var bytes = 0;
        qs.forEach(function (d) { bytes += JSON.stringify(d.data()).length + 128; });
        return { collection: 'signals', docs: qs.size, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'signals', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('entrySignals').get().then(function (qs) {
        var bytes = 0;
        qs.forEach(function (d) { bytes += JSON.stringify(d.data()).length + 128; });
        return { collection: 'entrySignals', docs: qs.size, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'entrySignals', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('preWatches').get().then(function (qs) {
        var bytes = 0;
        qs.forEach(function (d) { bytes += JSON.stringify(d.data()).length + 128; });
        return { collection: 'preWatches', docs: qs.size, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'preWatches', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('news').get().then(function (qs) {
        var bytes = 0;
        qs.forEach(function (d) { bytes += JSON.stringify(d.data()).length + 128; });
        return { collection: 'news', docs: qs.size, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'news', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('botState').doc('main').get().then(function (d) {
        var bytes = d.exists ? JSON.stringify(d.data()).length + 128 : 0;
        return { collection: 'botState', docs: d.exists ? 1 : 0, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'botState', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('learningStats').doc('latest').get().then(function (d) {
        var bytes = d.exists ? JSON.stringify(d.data()).length + 128 : 0;
        return { collection: 'learningStats', docs: d.exists ? 1 : 0, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'learningStats', docs: 0, bytes: 0, kb: 0 }; }),
      db.collection('liveSync').get().then(function (qs) {
        var bytes = 0;
        qs.forEach(function (d) { bytes += JSON.stringify(d.data()).length + 128; });
        return { collection: 'liveSync', docs: qs.size, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      }).catch(function () { return { collection: 'liveSync', docs: 0, bytes: 0, kb: 0 }; }),
      Promise.all([
        db.collection('settings').doc('telegram').get().catch(function () { return null; }),
        db.collection('settings').doc('telegramSecret').get().catch(function () { return null; }),
        db.collection('settings').doc('aiStatus').get().catch(function () { return null; }),
        db.collection('settings').doc('ai').get().catch(function () { return null; })
      ]).then(function (docs) {
        var bytes = 0, cnt = 0;
        docs.forEach(function (d) { if (d && d.exists) { cnt++; bytes += JSON.stringify(d.data()).length + 128; } });
        return { collection: 'settings', docs: cnt, bytes: bytes, kb: +(bytes / 1024).toFixed(2) };
      })
    ];
    Promise.all(tasks).then(function (breakdown) {
      var totalBytes = breakdown.reduce(function (a, b) { return a + b.bytes; }, 0);
      var totalDocs = breakdown.reduce(function (a, b) { return a + b.docs; }, 0);
      var quotaMB = 1024;
      var usedMB = +(totalBytes / (1024 * 1024)).toFixed(4);
      var remainingMB = +Math.max(0, quotaMB - usedMB).toFixed(4);
      renderStorage({
        quotaMB: quotaMB, usedBytes: totalBytes, usedMB: usedMB,
        remainingMB: remainingMB, totalDocs: totalDocs, breakdown: breakdown,
        updatedAt: new Date().toISOString()
      }, 'Live Browser Measurement');
    });
  }

  var RSS_FEEDS = [
    { source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
    { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
    { source: 'Decrypt', url: 'https://decrypt.co/feed' }
  ];
  var HIGH_KW = ['fomc', 'federal reserve', 'fed ', 'interest rate', 'cpi', 'nfp', 'hack', 'exploit', 'bankrupt', 'crash', 'war', 'emergency', 'etf', 'sec ', 'inflation', 'liquidation', 'ban ', 'lawsuit', 'approved', 'rejected', 'delist', 'tariff', 'recession'];
  var MEDIUM_KW = ['bitcoin', 'btc', 'ethereum', 'eth', 'binance', 'tether', 'usdt', 'listing', 'upgrade', 'mainnet', 'airdrop', 'whale', 'treasury', 'approval', 'rally', 'surge', 'plunge', 'regulation'];

  function classifyLiveNews(title) {
    var l = (title || '').toLowerCase();
    if (HIGH_KW.some(function (k) { return l.indexOf(k) >= 0; })) return { impact: 'High', high: true, delay: 30 };
    if (MEDIUM_KW.some(function (k) { return l.indexOf(k) >= 0; })) return { impact: 'Medium', high: false, delay: 10 };
    return { impact: 'Low', high: false, delay: 0 };
  }

  function isRelevantLiveNews(n) {
    var l = (n.title || '').toLowerCase();
    var activeBases = loadPreWatches().map(function (w) { return w.symbol.replace(/USDT$/i, '').toLowerCase(); });
    journal().slice(-10).forEach(function (j) {
      if (j.symbol) activeBases.push(j.symbol.replace(/USDT$/i, '').toLowerCase());
    });
    if ($('symbol') && $('symbol').value) activeBases.push($('symbol').value.replace(/USDT$/i, '').toLowerCase());
    if (activeBases.some(function (b) { return b && l.indexOf(b) >= 0; })) return true;
    return n.impactLevel === 'High' || n.impactLevel === 'Medium';
  }

  function pollLiveNews() {
    var cutoff = Date.now() - 180 * 60000;
    Promise.all(RSS_FEEDS.map(function (f) {
      return fetch('https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent(f.url))
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (!j || j.status !== 'ok') return [];
          return (j.items || []).map(function (it) {
            var cls = classifyLiveNews(it.title);
            return {
              id: (it.link || it.title || '').slice(0, 180),
              title: it.title, link: it.link, source: f.source,
              publishedAt: it.pubDate ? new Date(it.pubDate.replace(' ', 'T') + 'Z').toISOString() : new Date().toISOString(),
              impactLevel: cls.impact, highImpact: cls.high, delayMinutes: cls.delay,
              simpleDesc: (it.description || '').replace(/<[^>]+>/g, '').trim().slice(0, 180) || ('Crypto market update from ' + f.source + '.')
            };
          });
        }).catch(function () { return []; });
    })).then(function (lists) {
      var all = [].concat.apply([], lists)
        .filter(function (n) { return n.title && new Date(n.publishedAt).getTime() >= cutoff; })
        .sort(function (a, b) { return new Date(b.publishedAt) - new Date(a.publishedAt); });
      var relevant = all.filter(isRelevantLiveNews);
      if (!relevant.length) return;
      $('newsList').innerHTML = relevant.slice(0, 8).map(function (n) {
        var icon = n.impactLevel === 'High' ? '🔴 ' : (n.impactLevel === 'Medium' ? '🟡 ' : '🟢 ');
        return '<li>' + icon + '[' + esc(n.impactLevel) + '] ' + esc(n.title) +
          ' <span class="muted">— ' + esc(n.source) + '</span></li>';
      }).join('');
      // Fundamental news stays active in dashboard & AI risk-filter; Telegram news alerts disabled.
    }).catch(function () {});
  }

  var allUsdtPerps = [];
  function updateCoinDatalist(list) {
    allUsdtPerps = list.slice().sort();
    var dl = $('coinSearchList');
    if (!dl) return;
    dl.innerHTML = allUsdtPerps.map(function (s) {
      return '<option value="' + esc(s.replace(/USDT$/, '') + '/USDT.P') + '"></option>';
    }).join('');
  }
  function selectDashboardSymbol(sym) {
    if (!sym) return;
    var sel = $('symbol');
    if (!sel.querySelector('option[value="' + sym + '"]')) {
      var o = document.createElement('option');
      o.value = sym;
      o.textContent = sym.replace(/USDT$/, '') + '/USDT.P';
      sel.appendChild(o);
    }
    sel.value = sym;
    scan(true);
    if (chartMode === 'tv') renderTvFullChart(sel.value, $('interval').value);
  }
  function applyScanFilter() {
    var q = ($('scanFilter') ? $('scanFilter').value : '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    document.querySelectorAll('#bubbleChips [data-pick]').forEach(function (b) {
      b.style.display = (!q || b.dataset.pick.indexOf(q) >= 0) ? '' : 'none';
    });
    document.querySelectorAll('#watchlist tr.row').forEach(function (row) {
      row.style.display = (!q || row.dataset.symbol.indexOf(q) >= 0) ? '' : 'none';
    });
  }
  function jumpToSearchedCoin() {
    var raw = ($('coinSearch') ? $('coinSearch').value : '').trim().toUpperCase();
    if (!raw) return;
    var clean = raw.replace(/\.P$/i, '').replace(/[^A-Z0-9]/g, '');
    var sym = null;
    if (allUsdtPerps.length) {
      var candidate = clean.endsWith('USDT') ? clean : clean + 'USDT';
      sym = allUsdtPerps.indexOf(candidate) >= 0 ? candidate
        : allUsdtPerps.indexOf('1000' + candidate) >= 0 ? ('1000' + candidate)
        : allUsdtPerps.filter(function (s) { return s.indexOf(clean) >= 0; })[0];
    } else {
      sym = clean.endsWith('USDT') ? clean : clean + 'USDT';
    }
    if (!sym) {
      $('updated').textContent = 'Coin not found in Binance USDT.P: ' + raw;
      return;
    }
    selectDashboardSymbol(sym);
  }
  function scanNonSystemIdbRecords() {
    if (!window.indexedDB) return Promise.resolve([]);
    var listDbs = typeof indexedDB.databases === 'function'
      ? indexedDB.databases().catch(function () { return []; })
      : Promise.resolve([]);
    return listDbs.then(function (dbs) {
      var userDbs = (dbs || []).filter(function (d) {
        return d && d.name && !/^firebase/i.test(d.name) && !/^firestore/i.test(d.name);
      });
      return Promise.all(userDbs.map(function (info) {
        return new Promise(function (resolve) {
          var out = [];
          try {
            var req = indexedDB.open(info.name);
            req.onerror = function () { resolve([]); };
            req.onsuccess = function () {
              var idb = req.result;
              var names = Array.prototype.slice.call(idb.objectStoreNames || []);
              if (!names.length) { idb.close(); resolve([]); return; }
              var left = names.length;
              names.forEach(function (stName) {
                try {
                  var tx = idb.transaction(stName, 'readonly');
                  var getAll = tx.objectStore(stName).getAll();
                  getAll.onsuccess = function () {
                    (getAll.result || []).forEach(function (row) { out.push({ db: info.name, store: stName, row: row }); });
                  };
                  tx.oncomplete = tx.onerror = function () {
                    left--;
                    if (left === 0) { idb.close(); resolve(out); }
                  };
                } catch (e) {
                  left--;
                  if (left === 0) { idb.close(); resolve(out); }
                }
              });
            };
          } catch (e) { resolve([]); }
        });
      })).then(function (arr) { return [].concat.apply([], arr); });
    }).catch(function () { return []; });
  }

  function migrateBrowserStorageToFirestore() {
    if (!db) return Promise.resolve();
    var readJson = function (k, def) {
      try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; }
    };
    var localEntries = readJson('ictEntrySignals', []);
    var localWatches = readJson('ictPreWatches', []);
    var localJournal = readJson('ictJournal', []);
    var localSeen = readJson('ictSeen', {});
    var localSentTg = readJson('ictSentTg', {});
    var localSentNews = readJson('ictSentNews', {});
    var localAiLessons = readJson('ictAiLessons', null);

    // Also pull from liveSync/* docs if created by previous version so everything lives in entrySignals / preWatches collections
    var pullLegacySync = Promise.all([
      db.collection('liveSync').doc('entrySignals').get().catch(function () { return null; }),
      db.collection('liveSync').doc('preWatches').get().catch(function () { return null; }),
      db.collection('liveSync').doc('journal').get().catch(function () { return null; })
    ]).then(function (docs) {
      if (docs[0] && docs[0].exists && Array.isArray(docs[0].data().items)) localEntries = localEntries.concat(docs[0].data().items);
      if (docs[1] && docs[1].exists && Array.isArray(docs[1].data().items)) localWatches = localWatches.concat(docs[1].data().items);
      if (docs[2] && docs[2].exists && Array.isArray(docs[2].data().items)) localJournal = localJournal.concat(docs[2].data().items);
    });

    return Promise.all([scanNonSystemIdbRecords(), pullLegacySync]).then(function (res) {
      var idbRows = res[0] || [];
      var ops = [];
      var migratedCount = 0;
      idbRows.forEach(function (rec) {
        var r = rec && rec.row;
        if (!r || typeof r !== 'object' || !r.symbol) return;
        if (r.status === 'RUNNING' || r.status === 'PROFIT_TP1' || r.status === 'ALL_DONE' || r.status === 'LOSS' || r.status === 'CLOSED_BE') {
          localEntries.push(r);
        } else if (r.entryZone && r.createdAt) {
          localWatches.push(r);
        } else if (r.score != null && r.time) {
          localJournal.push(r);
        }
      });

      if (Array.isArray(localEntries) && localEntries.length) {
        var byId = {};
        fsEntrySignals.forEach(function (x) { if (x && x.id) byId[x.id] = x; });
        localEntries.forEach(function (e) {
          if (!e || !e.id) return;
          byId[e.id] = pickFresherEntry(byId[e.id], e);
          migratedCount++;
          ops.push(db.collection('entrySignals').doc(e.id).set(cleanDoc(byId[e.id]), { merge: true }).catch(function () {}));
        });
      }
      if (Array.isArray(localWatches) && localWatches.length) {
        localWatches.forEach(function (w) {
          if (!w || !w.symbol) return;
          var docId = w.id || w.symbol;
          migratedCount++;
          ops.push(db.collection('preWatches').doc(docId).set(cleanDoc(Object.assign({ id: docId }, w)), { merge: true }).catch(function () {}));
        });
      }
      if (Array.isArray(localJournal) && localJournal.length) {
        localJournal.slice(-100).forEach(function (j) {
          if (!j || !j.symbol) return;
          migratedCount++;
          saveJournalItem(j);
        });
      }
      if (Object.keys(localSeen).length || Object.keys(localSentTg).length || Object.keys(localSentNews).length) {
        Object.assign(fsDedupe.seen, localSeen);
        Object.assign(fsDedupe.sentTg, localSentTg);
        Object.assign(fsDedupe.sentNews, localSentNews);
        saveDedupeCloud();
      }
      if (localAiLessons) {
        ops.push(db.collection('learningStats').doc('latest').set({ aiLessons: localAiLessons }, { merge: true }).catch(function () {}));
      }
      return Promise.all(ops).then(function () {
        ['ictEntrySignals', 'ictPreWatches', 'ictJournal', 'ictSeen', 'ictSentTg', 'ictSentNews', 'ictAiLessons', 'ictTgGroups', 'ictAiSettings'].forEach(function (k) {
          try { localStorage.removeItem(k); } catch (e) {}
        });
        if (migratedCount > 0 && $('esSyncState')) {
          $('esSyncState').textContent = '☁️ Migrated ' + migratedCount + ' saved items → Firestore';
        }
      });
    });
  }

  function bindLiveSync() {
    if (!db) return;
    db.collection('entrySignals').orderBy('openedAt', 'desc').limit(100).onSnapshot(function (qs) {
      var rows = [];
      qs.forEach(function (d) { rows.push(d.data()); });
      fsEntrySignals = rows;
      renderEntrySignals();
      updateSyncBadge();
    }, function () {});
    db.collection('preWatches').onSnapshot(function (qs) {
      var rows = [];
      qs.forEach(function (d) { rows.push(Object.assign({ id: d.id }, d.data())); });
      fsPreWatches = rows;
      renderPreWatches();
      updateSyncBadge();
    }, function () {});
    db.collection('signals').orderBy('time', 'desc').limit(50).onSnapshot(function (qs) {
      var rows = [];
      qs.forEach(function (d) { rows.push(d.data()); });
      fsJournal = rows.reverse();
      renderJournal();
    }, function () {});
    db.collection('liveSync').doc('dedupe').onSnapshot(function (doc) {
      if (!doc.exists) return;
      var d = doc.data() || {};
      fsDedupe.seen = Object.assign({}, d.seen || {}, fsDedupe.seen);
      fsDedupe.sentTg = Object.assign({}, d.sentTg || {}, fsDedupe.sentTg);
      fsDedupe.sentNews = Object.assign({}, d.sentNews || {}, fsDedupe.sentNews);
    }, function () {});
  }

  function startApp() {
    if (started) return;
    started = true;
    tickClocks();
    setInterval(tickClocks, 20000);
    setInterval(tickCountdown, 1000);
    renderJournal();
    loadPanels();
    loadGroups();
    loadAiSettings();
    loadTelegramSecret();
    measureStorageLive();
    if ($('storageRefresh')) $('storageRefresh').addEventListener('click', measureStorageLive);
    if ($('aiTrainBtn')) $('aiTrainBtn').addEventListener('click', runAiSelfTraining);
    if ($('coinSearchGo')) $('coinSearchGo').addEventListener('click', jumpToSearchedCoin);
    if ($('coinSearchClear')) {
      $('coinSearchClear').addEventListener('click', function () { $('coinSearch').value = ''; $('coinSearch').focus(); });
    }
    if ($('coinSearch')) {
      $('coinSearch').addEventListener('keydown', function (e) { if (e.key === 'Enter') jumpToSearchedCoin(); });
      $('coinSearch').addEventListener('change', jumpToSearchedCoin);
    }
    if ($('scanFilter')) $('scanFilter').addEventListener('input', applyScanFilter);
    if ($('scanFilterClear')) {
      $('scanFilterClear').addEventListener('click', function () { $('scanFilter').value = ''; applyScanFilter(); });
    }
    if ($('esSearch')) $('esSearch').addEventListener('input', renderEntrySignals);
    if ($('esSearchClear')) {
      $('esSearchClear').addEventListener('click', function () { $('esSearch').value = ''; renderEntrySignals(); });
    }
    if (db) {
      bindLiveSync();
      migrateBrowserStorageToFirestore().then(function () {
        measureStorageLive();
        renderEntrySignals();
      });
      db.collection('botState').doc('main').onSnapshot(function () { loadPanels(); measureStorageLive(); }, function () {});
      db.collection('news').orderBy('publishedAt', 'desc').limit(1).onSnapshot(function () { loadPanels(); measureStorageLive(); }, function () {});
      db.collection('learningStats').doc('latest').onSnapshot(function () { loadPanels(); }, function () {});
      db.collection('signals').orderBy('time', 'desc').limit(1).onSnapshot(function () { measureStorageLive(); }, function () {});
      db.collection('storageStats').doc('latest').onSnapshot(function (doc) {
        if (doc.exists) renderStorage(doc.data(), 'Cloud Runner + Real-Time Sync');
      }, function () {});
    }
    scan();
    scanWatchlist();
    pollLiveNews();
    pollEntrySignals();
    connectEntryLiveStream();
    tickCountdown();
    setInterval(scan, 60000);
    setInterval(scanWatchlist, 60000);
    setInterval(pollLiveNews, 120000);
    setInterval(pollEntrySignals, 5000);
  }

  function doLogin() {
    if (!auth) { $('loginErr').textContent = 'Firebase Auth unavailable.'; return; }
    var email = $('loginEmail').value.trim(), pass = $('loginPass').value;
    if (!email || !pass) { $('loginErr').textContent = 'Enter email and password.'; return; }
    $('loginErr').textContent = 'Signing in…';
    auth.signInWithEmailAndPassword(email, pass).then(function () {
      $('loginErr').textContent = '';
      $('loginPass').value = '';
    }).catch(function (e) {
      $('loginErr').textContent = e.message;
    });
  }
  $('loginBtn').addEventListener('click', doLogin);
  $('loginPass').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
  $('logoutBtn').addEventListener('click', function () {
    if (auth) auth.signOut();
  });

  function syncTfButtons() {
    var cur = $('interval').value;
    document.querySelectorAll('.tf-btn').forEach(function (b) {
      b.classList.toggle('primary', b.dataset.tf === cur);
    });
  }
  document.querySelectorAll('.tf-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      $('interval').value = b.dataset.tf;
      syncTfButtons();
      scan(true);
      scanWatchlist();
      if (chartMode === 'tv') renderTvFullChart($('symbol').value, $('interval').value);
    });
  });
  $('chartModeLite').addEventListener('click', function () {
    chartMode = 'lite';
    $('chartModeLite').classList.add('primary');
    $('chartModeTv').classList.remove('primary');
    $('tvFullChart').style.display = 'none';
    $('tvLiteChart').style.display = 'block';
    drawChart();
  });
  $('chartModeTv').addEventListener('click', function () {
    chartMode = 'tv';
    $('chartModeTv').classList.add('primary');
    $('chartModeLite').classList.remove('primary');
    $('tvLiteChart').style.display = 'none';
    $('chart').style.display = 'none';
    $('tvFullChart').style.display = 'block';
    renderTvFullChart($('symbol').value, $('interval').value);
  });

  $('scanBtn').addEventListener('click', function () { scan(true); scanWatchlist(); });
  $('symbol').addEventListener('change', function () {
    scan(true);
    if (chartMode === 'tv') renderTvFullChart($('symbol').value, $('interval').value);
  });
  $('interval').addEventListener('change', function () {
    syncTfButtons();
    scan(true);
    scanWatchlist();
    if (chartMode === 'tv') renderTvFullChart($('symbol').value, $('interval').value);
  });
  $('notifyBtn').addEventListener('click', function () {
    if (window.Notification) Notification.requestPermission();
  });

  if (auth) {
    auth.onAuthStateChanged(function (user) {
      if (user) {
        $('authGate').style.display = 'none';
        $('appShell').style.display = 'block';
        startApp();
      } else {
        $('appShell').style.display = 'none';
        $('authGate').style.display = 'block';
      }
    });
  } else {
    $('authGate').style.display = 'none';
    $('appShell').style.display = 'block';
    startApp();
  }
})();
