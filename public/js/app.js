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
  var qrSessionCode = null, lastTgTokenMem = '';

  try {
    if (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.apiKey &&
        window.FIREBASE_CONFIG.apiKey.indexOf('PASTE') !== 0 && window.firebase) {
      firebase.initializeApp(window.FIREBASE_CONFIG);
      db = firebase.firestore();
      auth = firebase.auth ? firebase.auth() : null;
    }
  } catch (e) { console.warn('Firebase not connected:', e.message); }
  $('firebaseState').textContent = db
    ? 'Firebase connected: project ' + window.FIREBASE_CONFIG.projectId +
      ' — signals are saved to the Firestore "signals" collection (create the Firestore database in the console first if saves fail).'
    : 'Local mode — journal kept in this browser only.';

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

  function analyzeSymbol(symbol, interval) {
    return Promise.all([
      fetchKlines(symbol, interval, 200),
      fetchKlines(symbol, '15m', 200),
      fetchKlines(CORRELATED[symbol] || 'BTCUSDT', interval, 200).catch(function () { return null; })
    ]).then(function (data) {
      return {
        candles: data[0],
        result: ICTEngine.analyze({
          symbol: symbol, candles: data[0], htfCandles: data[1],
          correlatedCandles: symbol === 'BTCUSDT' ? null : data[2], now: new Date()
        })
      };
    });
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
  function drawChart() {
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
  }
  window.addEventListener('resize', drawChart);

  // ---------- journal ----------
  function journal() {
    try { return JSON.parse(localStorage.getItem('ictJournal') || '[]'); } catch (e) { return []; }
  }
  function renderJournal() {
    var j = journal().slice(-8).reverse();
    if (!j.length) return;
    $('journal').innerHTML = j.map(function (s) {
      return '<li><span><b>' + s.status.replace('_', ' ') + ' ' + (s.direction || '') + '</b> ' + s.symbol +
        ' · score ' + s.score + ' (' + s.grade + ') · entry ' + fmt(s.entry) + '</span>' +
        '<span class="muted">' + new Date(s.time).toLocaleString() + '</span></li>';
    }).join('');
  }
  function recordSignal(r) {
    if (r.status !== 'SIGNAL' && r.status !== 'SETUP_FORMING') return;
    var key = r.symbol + '|' + r.status + '|' + r.direction + '|' + r.entry + '|' +
              new Date(r.time).toISOString().slice(0, 13);
    var seen = {};
    try { seen = JSON.parse(localStorage.getItem('ictSeen') || '{}'); } catch (e) {}
    if (seen[key]) return;
    seen[key] = 1;
    localStorage.setItem('ictSeen', JSON.stringify(seen));
    var j = journal();
    j.push({ symbol: r.symbol, status: r.status, direction: r.direction, score: r.score,
             grade: r.grade, entry: r.entry, stopLoss: r.stopLoss, takeProfits: r.takeProfits, time: r.time });
    localStorage.setItem('ictJournal', JSON.stringify(j.slice(-200)));
    renderJournal();
    if (db) {
      db.collection('signals').add({
        symbol: r.symbol, status: r.status, direction: r.direction, score: r.score, grade: r.grade,
        entry: r.entry, entryZone: r.entryZone, stopLoss: r.stopLoss, takeProfits: r.takeProfits,
        rr: r.rr, manipulation: r.manipulation, confirmations: r.confirmations,
        killZone: r.killZone.active, source: 'dashboard',
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      }).catch(function (e) { console.warn('Firestore save failed:', e.message); });
    }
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
      ? (r.direction === 'LONG' ? '▲ LONG' : '▼ SHORT') + ' · ' +
        r.symbol.replace(/USDT$/, '') + '/USDT.P · price ' + fmt(r.price) +
        (r.leverage ? ' · leverage x' + r.leverage + ' isolated' : '')
      : r.symbol + ' · price ' + fmt(r.price) + ' · waiting for manipulation';
    $('scoreFill').style.width = r.score + '%';
    $('scoreText').textContent = 'Score ' + r.score + ' / 100 · grade ' + r.grade + ' · signal threshold 75';
    $('manipulation').textContent = r.manipulation
      ? 'Manipulation: ' + r.manipulation.type + ' at ' + fmt(r.manipulation.poolPrice) +
        ' (' + r.manipulation.candlesAgo + ' candles ago)'
      : 'Manipulation: none detected yet. The bot is watching liquidity pools, not chasing candles.';
    $('bias').textContent = r.bias ? 'HTF bias: ' + r.bias.bias + ' — ' + r.bias.detail : '';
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

  function scan() {
    var symbol = $('symbol').value, interval = $('interval').value;
    $('updated').textContent = 'Scanning…';
    analyzeSymbol(symbol, interval).then(function (out) {
      lastCandles = out.candles; lastResult = out.result;
      render(out.result);
      drawChart();
      recordSignal(out.result);
    }).catch(function (e) {
      $('updated').textContent = 'Data error: ' + e.message + ' (check connection, then Scan again)';
    });
  }

  function scanWatchlist() {
    var interval = $('interval').value;
    Promise.all([
      fetch(BUBBLES_URL).then(function (r) { return r.json(); }).catch(function () { return null; }),
      fetch(FAPI + '/fapi/v1/exchangeInfo').then(function (r) { return r.json(); }),
      fetch(FAPI + '/fapi/v1/ticker/24hr').then(function (r) { return r.json(); })
    ]).then(function (data) {
      var bubblesRaw = data[0], valid = {}, tickerMap = {};
      data[1].symbols.forEach(function (x) {
        if (x.contractType === 'PERPETUAL' && x.quoteAsset === 'USDT' && x.status === 'TRADING') {
          valid[x.symbol] = true;
        }
      });
      data[2].forEach(function (t) { tickerMap[t.symbol] = t; });
      var top = [];
      var rows = Array.isArray(bubblesRaw) ? bubblesRaw : (bubblesRaw && bubblesRaw.value) || [];
      if (rows.length) {
        var seen = {}, picked = [];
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
          picked.push({ sym: sym, mom: mom, vol: +t.quoteVolume });
        });
        picked.sort(function (a, b) { return (b.mom - a.mom) || (b.vol - a.vol); });
        top = picked.slice(0, 12).map(function (x) { return x.sym; });
      }
      if (!top.length) {
        top = data[2]
          .filter(function (t) { return valid[t.symbol] && +t.quoteVolume >= 20000000; })
          .sort(function (a, b) { return +b.quoteVolume - +a.quoteVolume; })
          .slice(0, 12).map(function (t) { return t.symbol; });
      }
      return Promise.all(top.map(function (sym) {
        return analyzeSymbol(sym, interval)
          .then(function (out) { return out.result; })
          .catch(function () { return null; });
      }));
    }).then(function (results) {
      $('watchlist').innerHTML = results.filter(Boolean).map(function (r) {
        return '<tr class="row" data-symbol="' + r.symbol + '"><td><b>' +
          r.symbol.replace(/USDT$/, '') + '/USDT.P</b></td>' +
          '<td>' + fmt(r.price) + '</td>' +
          '<td><span class="pill ' + r.status + '">' + r.status.replace('_', ' ') + '</span></td>' +
          '<td>' + (r.direction || '—') + (r.leverage ? ' x' + r.leverage : '') + '</td>' +
          '<td>' + r.score + ' (' + r.grade + ')</td>' +
          '<td class="muted">' + (r.manipulation ? r.manipulation.type : 'none yet') + '</td></tr>';
      }).join('') || '<tr><td colspan="6" class="muted">Scanner data unavailable.</td></tr>';
      document.querySelectorAll('#watchlist tr.row').forEach(function (row) {
        row.addEventListener('click', function () {
          var sel = $('symbol');
          if (!sel.querySelector('option[value="' + row.dataset.symbol + '"]')) {
            var o = document.createElement('option');
            o.value = row.dataset.symbol;
            o.textContent = row.dataset.symbol.replace(/USDT$/, '') + '/USDT.P';
            sel.appendChild(o);
          }
          sel.value = row.dataset.symbol;
          scan();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
      });
      results.forEach(function (r) { if (r) recordSignal(r); });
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
      var trades = doc.exists ? (doc.data().trades || []) : [];
      var open = trades.filter(function (t) { return t.status === 'OPEN' || t.status === 'PENDING'; });
      $('openTrades').innerHTML = open.length ? open.map(function (t) {
        return '<li><b>' + t.direction + ' ' + t.symbol.replace(/USDT$/, '') + '/USDT.P</b> x' +
          t.leverage + ' · entry ' + fmt(t.entry) + ' · SL ' + fmt(t.stopLoss) +
          ' · TP ' + t.takeProfits.map(fmt).join(' / ') +
          (t.tp1Hit ? ' · TP1 hit, SL at breakeven' : '') +
          ' <span class="muted">(' + t.status + ')</span></li>';
      }).join('') : '<li class="muted">No open virtual trades. The bot is scanning the USDT.P market.</li>';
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
      $('learningLine').textContent = '🧠 Self-training: ' + s.closedTrades +
        ' closed virtual trades · win rate ' + (s.winRate === null ? '-' : s.winRate + '%') +
        ' · avg ' + (s.avgR === null ? '-' : s.avgR + 'R') +
        ' · signal threshold ' + s.threshold + '. ' + (s.reason || '');
    }).catch(function () {});
  }

  // ---------- Settings: Telegram groups ----------
  var tgGroups = [];
  function renderGroups() {
    $('tgList').innerHTML = tgGroups.length ? tgGroups.map(function (g, i) {
      return '<li><b>' + (g.name || g.chatId) + '</b> <span class="muted">' + g.chatId +
        ' · signals ' + (g.signals === false ? 'off' : 'on') +
        ' · updates ' + (g.updates === false ? 'off' : 'on') +
        ' · news ' + (g.news === false ? 'off' : 'on') + '</span> ' +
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
        tgGroups[+b.dataset.tgTest].testRequested = true;
        saveGroups('Test requested — it arrives on the next runner cycle (make sure the bot is admin).');
      });
    });
  }
  function saveGroups(msg) {
    if (!db) { $('tgStatus').textContent = 'Firebase not connected.'; return; }
    db.collection('settings').doc('telegram').set({ groups: tgGroups }).then(function () {
      $('tgStatus').textContent = msg;
      renderGroups();
    }).catch(function (e) { $('tgStatus').textContent = 'Save failed: ' + e.message; });
  }
  function loadGroups() {
    if (!db) { $('tgList').innerHTML = '<li class="muted">Firebase not connected.</li>'; return; }
    db.collection('settings').doc('telegram').get().then(function (doc) {
      tgGroups = doc.exists ? (doc.data().groups || []) : [];
      renderGroups();
    }).catch(function () {
      $('tgList').innerHTML = '<li class="muted">Create the Firestore database first.</li>';
    });
  }
  $('tgAdd').addEventListener('click', function () {
    var chatId = $('tgChatId').value.trim();
    if (!chatId) { $('tgStatus').textContent = 'Enter the chat ID first.'; return; }
    tgGroups.push({
      name: $('tgName').value.trim() || chatId, chatId: chatId, enabled: true,
      signals: $('tgSignals').checked, updates: $('tgUpdates').checked,
      news: $('tgNews').checked, testRequested: true
    });
    $('tgName').value = ''; $('tgChatId').value = '';
    saveGroups('Group added. A test message arrives on the next runner cycle.');
  });

  // ---------- Settings: AI provider / key / model import ----------
  function aiSettings() {
    try { return JSON.parse(localStorage.getItem('ictAiSettings') || '{}'); } catch (e) { return {}; }
  }
  (function restoreAi() {
    var s = aiSettings();
    if (s.provider) $('aiProvider').value = s.provider;
    if (s.baseURL) $('aiBaseUrl').value = s.baseURL;
    if (s.model) $('aiModel').innerHTML = '<option>' + s.model + '</option>';
    if (s.model) $('aiStatus').textContent = 'Saved model: ' + s.model + ' (' + s.provider + ').';
  })();
  $('aiImport').addEventListener('click', function () {
    var provider = $('aiProvider').value, key = $('aiKey').value.trim();
    var base = $('aiBaseUrl').value.trim().replace(/\/$/, '');
    if (!key) { $('aiStatus').textContent = 'Paste the API key first.'; return; }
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
      $('aiModel').innerHTML = models.map(function (m) {
        return '<option>' + m + '</option>';
      }).join('');
      $('aiStatus').textContent = models.length + ' models imported. Choose one and Save.';
    }).catch(function (e) {
      $('aiStatus').textContent = 'Import failed: ' + e.message +
        ' (check key/base URL; some providers block browser calls — then type the model in GitHub Secrets AI_MODEL).';
    });
  });
  $('aiSave').addEventListener('click', function () {
    var s = {
      provider: $('aiProvider').value,
      baseURL: $('aiBaseUrl').value.trim(),
      model: $('aiModel').value
    };
    var key = $('aiKey').value.trim();
    if (!s.model) { $('aiStatus').textContent = 'Import and choose a model first.'; return; }
    if (!db) { $('aiStatus').textContent = 'Firebase not connected.'; return; }
    var writes = [
      db.collection('settings').doc('aiStatus').set({
        provider: s.provider, model: s.model, baseURL: s.baseURL,
        hasKey: !!key, updatedAt: new Date().toISOString()
      })
    ];
    if (key) {
      // Write-only secret doc: rules forbid reading it back from the web.
      writes.push(db.collection('settings').doc('ai').set({
        provider: s.provider, baseURL: s.baseURL, model: s.model,
        apiKey: key, updatedAt: new Date().toISOString()
      }));
    }
    Promise.all(writes).then(function () {
      localStorage.setItem('ictAiSettings', JSON.stringify(s));
      $('aiKey').value = '';
      $('aiStatus').textContent = 'Saved in website: ' + s.provider + ' / ' + s.model +
        (key ? ' with API key (write-only). The runner uses it from the next cycle.'
             : ' (no new key typed — previous key kept).');
    }).catch(function (e) { $('aiStatus').textContent = 'Save failed: ' + e.message; });
  });
  (function loadAiStatus() {
    if (!db) return;
    db.collection('settings').doc('aiStatus').get().then(function (doc) {
      if (!doc.exists) return;
      var s = doc.data();
      $('aiProvider').value = s.provider || 'gemini';
      $('aiBaseUrl').value = s.baseURL || '';
      if (s.model) $('aiModel').innerHTML = '<option>' + s.model + '</option>';
      $('aiStatus').textContent = 'Saved in website: ' + s.provider + ' / ' + s.model +
        (s.hasKey ? ' · API key saved (hidden)' : ' · no API key yet');
    }).catch(function () {});
  })();
  $('tgTokenSave').addEventListener('click', function () {
    var token = $('tgToken').value.trim();
    if (!token) { $('tgTokenStatus').textContent = 'Paste the bot token first.'; return; }
    lastTgTokenMem = token;
    if (!db) { $('tgTokenStatus').textContent = 'Firebase not connected.'; return; }
    db.collection('settings').doc('telegramSecret').set({
      token: token, updatedAt: new Date().toISOString()
    }).then(function () {
      $('tgToken').value = '';
      $('tgTokenStatus').textContent =
        'Bot token saved in website (write-only). The runner uses it from the next cycle.';
    }).catch(function (e) { $('tgTokenStatus').textContent = 'Save failed: ' + e.message; });
  });

  $('tgQrBtn').addEventListener('click', function () {
    var token = $('tgToken').value.trim() || lastTgTokenMem;
    if (!token) {
      $('tgQrStatus').textContent = 'Paste your Bot Token above first (in memory) to generate its QR link.';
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
        var param = mode === 'group' ? 'startgroup' : 'start';
        var url = 'https://t.me/' + j.result.username + '?' + param + '=' + qrSessionCode;
        if (window.qrcode) {
          var qr = window.qrcode(0, 'M');
          qr.addData(url);
          qr.make();
          $('tgQrBox').innerHTML = qr.createSvgTag(4, 0);
        } else {
          $('tgQrBox').innerHTML = '<a href="' + url + '" target="_blank" style="color:#000">' + url + '</a>';
        }
        $('tgQrWrap').style.display = 'block';
        $('tgQrHint').textContent = 'Scan with Telegram (@' + j.result.username + '), tap Start / add to group, then click Verify Scan.';
        $('tgQrStatus').textContent = 'QR ready for @' + j.result.username;
      }).catch(function (e) {
        $('tgQrStatus').textContent = 'QR failed: ' + e.message;
      });
  });

  $('tgQrVerify').addEventListener('click', function () {
    var token = $('tgToken').value.trim() || lastTgTokenMem;
    if (!token || !qrSessionCode) {
      $('tgQrStatus').textContent = 'Generate QR and scan it on Telegram first.';
      return;
    }
    $('tgQrStatus').textContent = 'Checking Telegram updates…';
    fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/getUpdates?limit=30')
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) throw new Error(j.description || 'getUpdates failed');
        var updates = (j.result || []).slice().reverse();
        var match = null;
        for (var i = 0; i < updates.length; i++) {
          var u = updates[i];
          var msg = u.message || u.channel_post || (u.my_chat_member && u.my_chat_member.chat ? { chat: u.my_chat_member.chat, text: '' } : null);
          if (!msg || !msg.chat) continue;
          if ((msg.text && msg.text.indexOf(qrSessionCode) >= 0) || u.my_chat_member) {
            match = msg.chat;
            break;
          }
        }
        if (!match) {
          $('tgQrStatus').textContent = 'No scan detected yet. Open the QR in Telegram, tap Start / select group, then click Verify Scan again.';
          return;
        }
        $('tgChatId').value = String(match.id);
        $('tgName').value = match.title || match.username || match.first_name || 'Telegram Chat';
        $('tgQrStatus').textContent = 'Linked! Chat ID ' + match.id + ' filled above — click "Add Telegram group" to save.';
      }).catch(function (e) {
        $('tgQrStatus').textContent = 'Verify failed: ' + e.message;
      });
  });

  function startApp() {
    if (started) return;
    started = true;
    tickClocks();
    setInterval(tickClocks, 20000);
    renderJournal();
    loadPanels();
    loadGroups();
    setInterval(loadPanels, 120000);
    scan();
    scanWatchlist();
    setInterval(scan, 60000);
    setInterval(scanWatchlist, 300000);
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

  $('scanBtn').addEventListener('click', function () { scan(); scanWatchlist(); });
  $('symbol').addEventListener('change', scan);
  $('interval').addEventListener('change', function () { scan(); scanWatchlist(); });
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
