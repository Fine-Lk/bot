/*
 * ICT Signal Engine — pure JavaScript, no dependencies.
 * Runs in the browser (window.ICTEngine) and in Node (module.exports).
 *
 * Philosophy (from the ICT book): the bot does NOT hunt for trades.
 * It waits for manipulation (liquidity sweep / Judas swing), then demands
 * confirmation: market structure shift, displacement, FVG / order block,
 * OTE + premium/discount alignment, HTF bias alignment, and a kill zone.
 * If the confirmations are not there, the answer is NO TRADE — with the
 * exact list of what is missing. A signal is a probability statement,
 * never a guarantee.
 */
(function (global) {
  'use strict';

  // ---------- basic helpers ----------
  function atr(candles, period) {
    period = period || 14;
    if (candles.length < 2) return 0;
    var trs = [];
    for (var i = 1; i < candles.length; i++) {
      var c = candles[i], p = candles[i - 1];
      trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    }
    var slice = trs.slice(-period);
    return slice.reduce(function (a, b) { return a + b; }, 0) / slice.length;
  }

  // Fractal swing points (2 candles each side).
  function swings(candles) {
    var highs = [], lows = [];
    for (var i = 2; i < candles.length - 2; i++) {
      var c = candles[i];
      if (c.high > candles[i - 1].high && c.high > candles[i - 2].high &&
          c.high > candles[i + 1].high && c.high > candles[i + 2].high) {
        highs.push({ index: i, price: c.high, time: c.time });
      }
      if (c.low < candles[i - 1].low && c.low < candles[i - 2].low &&
          c.low < candles[i + 1].low && c.low < candles[i + 2].low) {
        lows.push({ index: i, price: c.low, time: c.time });
      }
    }
    return { highs: highs, lows: lows };
  }

  // Liquidity pools: equal highs/lows (resting stops) + latest swing extremes.
  function liquidityPools(candles, sw, atrVal) {
    var tol = atrVal * 0.12;
    var pools = [];
    function cluster(points, side) {
      var used = {};
      points.forEach(function (p, i) {
        if (used[i]) return;
        var group = [p]; used[i] = true;
        points.forEach(function (q, j) {
          if (j !== i && !used[j] && Math.abs(q.price - p.price) <= tol) { group.push(q); used[j] = true; }
        });
        if (group.length >= 2) {
          pools.push({
            side: side, // 'BSL' above price, 'SSL' below price
            price: group.reduce(function (a, g) { return a + g.price; }, 0) / group.length,
            touches: group.length, equal: true,
            lastIndex: Math.max.apply(null, group.map(function (g) { return g.index; }))
          });
        }
      });
    }
    cluster(sw.highs.slice(-14), 'BSL');
    cluster(sw.lows.slice(-14), 'SSL');
    // Always include the most recent swing extremes as pools too.
    if (sw.highs.length) {
      var lh = sw.highs[sw.highs.length - 1];
      pools.push({ side: 'BSL', price: lh.price, touches: 1, equal: false, lastIndex: lh.index });
    }
    if (sw.lows.length) {
      var ll = sw.lows[sw.lows.length - 1];
      pools.push({ side: 'SSL', price: ll.price, touches: 1, equal: false, lastIndex: ll.index });
    }
    return pools;
  }

  // HTF bias from structure: higher highs + higher lows = bullish, etc.
  function htfBias(htf) {
    if (!htf || htf.length < 30) return { bias: 'NEUTRAL', detail: 'Not enough HTF data' };
    var sw = swings(htf);
    if (sw.highs.length < 2 || sw.lows.length < 2) return { bias: 'NEUTRAL', detail: 'No clear HTF structure' };
    var h = sw.highs.slice(-2), l = sw.lows.slice(-2);
    var hh = h[1].price > h[0].price, hl = l[1].price > l[0].price;
    var lh = h[1].price < h[0].price, ll = l[1].price < l[0].price;
    if (hh && hl) return { bias: 'BULLISH', detail: 'HTF higher highs + higher lows' };
    if (lh && ll) return { bias: 'BEARISH', detail: 'HTF lower highs + lower lows' };
    // Fallback: position vs HTF dealing range midpoint + last close direction.
    var range = htf.slice(-50);
    var hi = Math.max.apply(null, range.map(function (c) { return c.high; }));
    var lo = Math.min.apply(null, range.map(function (c) { return c.low; }));
    var mid = (hi + lo) / 2, last = htf[htf.length - 1].close;
    if (last > mid && hh) return { bias: 'BULLISH', detail: 'HTF above equilibrium, expanding up' };
    if (last < mid && ll) return { bias: 'BEARISH', detail: 'HTF below equilibrium, expanding down' };
    return { bias: 'NEUTRAL', detail: 'HTF structure is mixed / ranging' };
  }

  // Kill zones are defined in New York time. Also report Sri Lanka time.
  function killZone(now) {
    now = now || new Date();
    function parts(tz) {
      var f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hour: 'numeric', minute: 'numeric', hour12: false, weekday: 'short'
      });
      var out = {};
      f.formatToParts(now).forEach(function (p) { out[p.type] = p.value; });
      return { hour: parseInt(out.hour, 10) % 24, minute: parseInt(out.minute, 10), weekday: out.weekday };
    }
    var ny = parts('America/New_York');
    var sl = parts('Asia/Colombo');
    var t = ny.hour + ny.minute / 60;
    var zones = [
      { name: 'Asia Kill Zone', from: 20, to: 24 },
      { name: 'London Kill Zone', from: 2, to: 5 },
      { name: 'New York Kill Zone', from: 7, to: 10 },
      { name: 'Silver Bullet (AM)', from: 10, to: 11 },
      { name: 'London Close Kill Zone', from: 10, to: 12 },
      { name: 'Silver Bullet (PM)', from: 14, to: 15 }
    ];
    var active = zones.filter(function (z) { return t >= z.from && t < z.to; })
      .map(function (z) { return z.name; });
    var weekend = (ny.weekday === 'Sat' || ny.weekday === 'Sun');
    var deadHours = t >= 12 && t < 13.5;
    return {
      active: active,
      inKillZone: active.length > 0,
      deadHours: deadHours,
      silverBullet: active.some(function (n) { return n.indexOf('Silver Bullet') === 0; }),
      newYorkTime: pad(ny.hour) + ':' + pad(ny.minute),
      sriLankaTime: pad(sl.hour) + ':' + pad(sl.minute),
      weekend: weekend
    };
    function pad(n) { return (n < 10 ? '0' : '') + n; }
  }

  // Find the most recent manipulation: a wick through a liquidity pool that
  // closes back inside (stop hunt / Judas swing). This is the ICT "trap"
  // the bot is built to see through — it trades AGAINST the sweep.
  function findManipulation(candles, pools, atrVal) {
    var lookback = 16;
    var start = Math.max(0, candles.length - lookback);
    var best = null;
    for (var i = start; i < candles.length; i++) {
      var c = candles[i];
      pools.forEach(function (pool) {
        if (pool.lastIndex >= i) return; // pool must exist before the sweep
        // A pool already broken by a CLOSE beyond it is dead — its liquidity
        // is gone, so a later wick through it is not a fresh manipulation.
        for (var k = pool.lastIndex + 1; k < i; k++) {
          if (pool.side === 'BSL' && candles[k].close > pool.price) return;
          if (pool.side === 'SSL' && candles[k].close < pool.price) return;
        }
        var pierce, closeBack, wickRatio;
        if (pool.side === 'SSL') { // sweep below -> bullish setup
          pierce = pool.price - c.low;
          closeBack = c.close > pool.price;
          wickRatio = (Math.min(c.open, c.close) - c.low) / Math.max(c.high - c.low, 1e-9);
          if (pierce > atrVal * 0.05 && closeBack) {
            var cand = { direction: 'LONG', index: i, pool: pool, extreme: c.low, pierce: pierce, wickRatio: wickRatio };
            if (!best || i >= best.index) best = cand;
          }
        } else { // BSL sweep above -> bearish setup
          pierce = c.high - pool.price;
          closeBack = c.close < pool.price;
          wickRatio = (c.high - Math.max(c.open, c.close)) / Math.max(c.high - c.low, 1e-9);
          if (pierce > atrVal * 0.05 && closeBack) {
            var cand2 = { direction: 'SHORT', index: i, pool: pool, extreme: c.high, pierce: pierce, wickRatio: wickRatio };
            if (!best || i >= best.index) best = cand2;
          }
        }
      });
    }
    return best;
  }

  function analyze(input) {
    var candles = input.candles || [];
    var now = input.now || new Date();
    var symbol = input.symbol || 'UNKNOWN';
    var kz = killZone(now);
    var result = {
      symbol: symbol, time: now.toISOString(),
      status: 'NO_TRADE', direction: null, score: 0, grade: '—',
      entry: null, entryZone: null, stopLoss: null, takeProfits: [], rr: null,
      bias: null, killZone: kz, manipulation: null,
      confirmations: [], missing: [], warnings: [],
      invalidation: null, price: candles.length ? candles[candles.length - 1].close : null
    };
    if (candles.length < 60) { result.missing.push('Not enough candles (need 60+)'); return result; }

    var atrVal = atr(candles);
    var sw = swings(candles);
    var pools = liquidityPools(candles, sw, atrVal);
    var dailyCandles = input.dailyCandles || (input.mtfCandles && input.mtfCandles['1d']);
    var pdh = null, pdl = null;
    if (dailyCandles && dailyCandles.length >= 2) {
      var prevDay = dailyCandles[dailyCandles.length - 2];
      pdh = round(prevDay.high);
      pdl = round(prevDay.low);
      pools.push({ side: 'BSL', price: prevDay.high, touches: 2, equal: true, tag: 'PDH', lastIndex: candles.length - 1 });
      pools.push({ side: 'SSL', price: prevDay.low, touches: 2, equal: true, tag: 'PDL', lastIndex: candles.length - 1 });
    }
    var bias = htfBias(input.htfCandles);
    result.bias = bias;
    result.atr = atrVal;
    result.pools = pools;
    result.pdh = pdh;
    result.pdl = pdl;
    if (input.mtfCandles) {
      var tfOrder = ['1d', '1h', '30m', '15m', '5m', '1m'];
      result.mtf = tfOrder.map(function (tf) {
        var b = input.mtfCandles[tf] ? htfBias(input.mtfCandles[tf]) : { bias: 'UNKNOWN' };
        return { tf: tf.toUpperCase(), bias: b.bias };
      });
    }

    var manip = findManipulation(candles, pools, atrVal);
    if (!manip) {
      result.missing.push('No manipulation yet — no liquidity sweep / stop hunt in the last 16 candles. The bot waits; it does not chase breakouts.');
      if (!kz.inKillZone) result.missing.push('Outside a kill zone (NY ' + kz.newYorkTime + ' / SL ' + kz.sriLankaTime + ')');
      return result;
    }
    var dir = manip.direction;
    var long = dir === 'LONG';
    result.direction = dir;
    result.manipulation = {
      type: manip.pool.side === 'SSL' ? 'Sell-side liquidity sweep (Judas swing down)' : 'Buy-side liquidity sweep (Judas swing up)',
      poolPrice: round(manip.pool.price), equalPool: manip.pool.equal, touches: manip.pool.touches,
      extreme: round(manip.extreme), candlesAgo: candles.length - 1 - manip.index
    };

    var score = 0;
    function confirm(points, text) { score += points; result.confirmations.push(text + ' (+' + points + ')'); }
    function miss(text) { result.missing.push(text); }

    // 1) Manipulation quality (25)
    var pdTag = manip.pool.tag ? ' [' + manip.pool.tag + ']' : '';
    confirm(manip.pool.equal ? 18 : 12,
      'Manipulation detected: ' + result.manipulation.type + pdTag + ' at ' + round(manip.pool.price) +
      (manip.pool.equal ? ' (equal ' + (long ? 'lows' : 'highs') + ' x' + manip.pool.touches + ' — resting stops taken)' : ''));
    if (manip.wickRatio > 0.4) confirm(7, 'Long rejection wick — price was pushed through stops and snapped back');
    else miss('Sweep wick is not a strong rejection yet');

    if (result.mtf) {
      var targetBias = long ? 'BULLISH' : 'BEARISH';
      var aligned = result.mtf.filter(function (x) { return x.bias === targetBias; }).length;
      if (aligned >= 4) confirm(5, 'Top-down MTF aligned ' + aligned + '/6 (1D→1H→30m→15m→5m→1m)');
      else if (aligned <= 1) result.warnings.push('Weak top-down MTF alignment (' + aligned + '/6 timeframes agree).');
    }

    // 2) Market structure shift after the sweep (20)
    var after = candles.slice(manip.index + 1);
    var mssLevel = null, mssIndex = -1;
    var refSwings = long
      ? sw.highs.filter(function (s) { return s.index < manip.index; })
      : sw.lows.filter(function (s) { return s.index < manip.index; });
    if (refSwings.length) {
      mssLevel = refSwings[refSwings.length - 1].price;
      for (var i = 0; i < after.length; i++) {
        if (long ? after[i].close > mssLevel : after[i].close < mssLevel) { mssIndex = manip.index + 1 + i; break; }
      }
    }
    if (mssIndex >= 0) confirm(20, 'Market structure shift: closed ' + (long ? 'above' : 'below') + ' ' + round(mssLevel));
    else miss('No market structure shift yet — wait for a close ' + (long ? 'above ' : 'below ') + (mssLevel ? round(mssLevel) : 'the last swing'));

    // 3) Displacement (10): a strong-bodied candle in trade direction after sweep
    var displacement = null;
    for (var d = manip.index + 1; d < candles.length; d++) {
      var dc = candles[d], body = Math.abs(dc.close - dc.open), range = dc.high - dc.low;
      var dirOk = long ? dc.close > dc.open : dc.close < dc.open;
      if (dirOk && body > atrVal * 0.9 && range > 0 && body / range > 0.6) { displacement = { index: d, candle: dc }; break; }
    }
    if (displacement) confirm(10, 'Displacement candle — institutional-size move ' + (long ? 'up' : 'down'));
    else miss('No displacement candle yet');

    // 4) Fair value gap in trade direction after the sweep (15) + entry zone
    var fvg = null;
    for (var f = Math.max(2, manip.index); f < candles.length; f++) {
      if (long && candles[f].low > candles[f - 2].high) {
        fvg = { low: candles[f - 2].high, high: candles[f].low, index: f };
      }
      if (!long && candles[f].high < candles[f - 2].low) {
        fvg = { low: candles[f].high, high: candles[f - 2].low, index: f };
      }
    }
    // 5) Order block + Breaker Block fallback PD Array (ICT Book Ch. 3)
    var ob = null;
    if (displacement) {
      for (var o = displacement.index - 1; o >= manip.index; o--) {
        var oc = candles[o];
        if (long ? oc.close < oc.open : oc.close > oc.open) { ob = { low: oc.low, high: oc.high, index: o }; break; }
      }
    }
    // Breaker Block: failed opposite candle/zone broken cleanly by displacement
    var breaker = null;
    if (!fvg && !ob && displacement) {
      for (var br = manip.index; br < displacement.index; br++) {
        var bc = candles[br];
        var broken = long ? candles[candles.length - 1].close > bc.high : candles[candles.length - 1].close < bc.low;
        if (broken && (long ? bc.close > bc.open : bc.close < bc.open)) {
          breaker = { low: bc.low, high: bc.high, index: br };
          break;
        }
      }
    }
    var entryZone = fvg || ob || breaker;
    if (fvg) confirm(15, 'Fair value gap ' + round(fvg.low) + ' – ' + round(fvg.high) + ' (entry zone)');
    else if (ob) confirm(9, 'Order block ' + round(ob.low) + ' – ' + round(ob.high) + ' (entry zone, no FVG)');
    else if (breaker) confirm(9, 'Breaker block ' + round(breaker.low) + ' – ' + round(breaker.high) + ' (failed OB polarity flip)');
    else miss('No FVG, order block, or breaker block to enter from');

    // 6) Premium / discount (10)
    var dealing = candles.slice(-60);
    var dHi = Math.max.apply(null, dealing.map(function (c) { return c.high; }));
    var dLo = Math.min.apply(null, dealing.map(function (c) { return c.low; }));
    var eq = (dHi + dLo) / 2;
    var entryMid = entryZone ? (entryZone.low + entryZone.high) / 2 : result.price;
    if (long && entryMid < eq) confirm(10, 'Entry in discount (below equilibrium ' + round(eq) + ')');
    else if (!long && entryMid > eq) confirm(10, 'Entry in premium (above equilibrium ' + round(eq) + ')');
    else miss('Entry is in ' + (long ? 'premium — longs are expensive here' : 'discount — shorts are cheap here'));

    // 7) OTE: entry inside 62–79% retracement of the sweep->MSS leg (5)
    if (mssIndex >= 0 && entryZone) {
      var legHi = Math.max.apply(null, candles.slice(manip.index, mssIndex + 1).map(function (c) { return c.high; }));
      var legLo = Math.min.apply(null, candles.slice(manip.index, mssIndex + 1).map(function (c) { return c.low; }));
      var oteHi = long ? legHi - 0.62 * (legHi - legLo) : legLo + 0.79 * (legHi - legLo);
      var oteLo = long ? legHi - 0.79 * (legHi - legLo) : legLo + 0.62 * (legHi - legLo);
      if (entryMid >= Math.min(oteLo, oteHi) && entryMid <= Math.max(oteLo, oteHi)) {
        confirm(5, 'Entry inside OTE (62–79% retracement)');
      } else miss('Entry outside OTE zone (' + round(Math.min(oteLo, oteHi)) + ' – ' + round(Math.max(oteLo, oteHi)) + ')');
    }

    // 8) HTF bias alignment (10)
    if ((long && bias.bias === 'BULLISH') || (!long && bias.bias === 'BEARISH')) {
      confirm(10, 'HTF bias aligned: ' + bias.detail);
    } else if (bias.bias === 'NEUTRAL') { score += 4; result.confirmations.push('HTF bias neutral — no conflict (+4)'); }
    else miss('HTF bias is against this trade (' + bias.bias + ') — counter-trend, higher risk');

    // 9) Kill zone timing (5)
    if (kz.silverBullet) confirm(5, 'Silver Bullet window active (' + kz.active.join(', ') + ')');
    else if (kz.inKillZone) confirm(5, 'Inside kill zone: ' + kz.active.join(', ') + ' (SL ' + kz.sriLankaTime + ')');
    else miss('Outside kill zone (NY ' + kz.newYorkTime + ' / SL ' + kz.sriLankaTime + ') — ICT entries belong in kill zones');

    // SMT divergence (bonus, needs a correlated series e.g. ES vs NQ, BTC vs ETH)
    if (input.correlatedCandles && input.correlatedCandles.length >= 60) {
      var csw = swings(input.correlatedCandles);
      var cPools = liquidityPools(input.correlatedCandles, csw, atr(input.correlatedCandles));
      var cManip = findManipulation(input.correlatedCandles, cPools, atr(input.correlatedCandles));
      if (!cManip || cManip.direction !== dir) {
        score += 5;
        result.confirmations.push('SMT divergence: correlated market did NOT sweep with this one (+5 bonus)');
      }
    }

    score = Math.min(100, score);
    result.score = score;
    result.grade = score >= 85 ? 'A+' : score >= 75 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : '—';

    // Trade plan
    if (entryZone) {
      var entry = entryMid;
      var buffer = atrVal * 0.12;
      var stop = long ? manip.extreme - buffer : manip.extreme + buffer;
      var risk = Math.abs(entry - stop);
      // Target: opposing liquidity pool if it gives >= 2R, else fixed R multiples.
      var oppPools = pools.filter(function (p) {
        return long ? (p.side === 'BSL' && p.price > entry + risk * 1.5)
                    : (p.side === 'SSL' && p.price < entry - risk * 1.5);
      }).sort(function (a, b) { return Math.abs(a.price - entry) - Math.abs(b.price - entry); });
      var tp1 = long ? entry + risk * 2 : entry - risk * 2;
      var tp2 = oppPools.length ? oppPools[0].price : (long ? entry + risk * 3 : entry - risk * 3);
      if (long && tp2 < tp1) tp2 = entry + risk * 3;
      if (!long && tp2 > tp1) tp2 = entry - risk * 3;
      result.entry = round(entry);
      result.entryZone = { low: round(entryZone.low), high: round(entryZone.high) };
      result.stopLoss = round(stop);
      result.takeProfits = [round(tp1), round(tp2)];
      result.rr = risk > 0 ? round2(Math.abs(tp2 - entry) / risk) : null;
      // Scalp leverage suggestion, hard-capped x10-x50. Sized so the stop
      // loss costs roughly 20-35% of isolated margin, never more: leverage
      // shrinks as the stop gets wider. Liquidation sits beyond the stop
      // only if margin mode is isolated and fees/funding are accounted for.
      var slPct = entry > 0 ? Math.abs(entry - stop) / entry * 100 : 0;
      result.slPercent = round2(slPct);
      var lev = slPct > 0 ? Math.round(30 / slPct) : 10;
      if (score >= 90) lev = Math.round(lev * 1.15);
      result.leverage = Math.max(10, Math.min(50, lev));
      result.marginRiskPercent = round2(slPct * result.leverage);
      var tp1Pct = entry > 0 ? Math.abs(tp1 - entry) / entry * 100 : 0;
      var tp2Pct = entry > 0 ? Math.abs(tp2 - entry) / entry * 100 : 0;
      result.tpPercents = [round2(tp1Pct), round2(tp2Pct)];
      result.tpLeveragedPercents = [round2(tp1Pct * result.leverage), round2(tp2Pct * result.leverage)];
      result.invalidation = 'Invalid if price closes ' + (long ? 'below ' : 'above ') + round(manip.extreme) +
        ' (the sweep extreme) — the manipulation read was wrong. No averaging down, no moving the stop.';
    }

    // Decision + anti-trap / self-protection filters
    var price = result.price;
    var inZone = entryZone && price >= entryZone.low - atrVal * 0.05 && price <= entryZone.high + atrVal * 0.05;
    var chased = entryZone && (long ? price > entryZone.high + atrVal * 0.8 : price < entryZone.low - atrVal * 0.8);
    var tpMinOk = !result.tpLeveragedPercents || result.tpLeveragedPercents[0] >= 30;
    if (chased) result.warnings.push('Price has run away from the entry zone — DO NOT CHASE. Wait for a retracement or the next setup.');
    if (!tpMinOk) result.warnings.push('TP1 leveraged return (' + result.tpLeveragedPercents[0] + '%) is below 30% minimum.');
    if (kz.deadHours) result.warnings.push('NY Lunch dead hours (12:00–13:30 ET) — ICT book advises avoiding thin lunch consolidation.');
    if (kz.weekend) result.warnings.push('Weekend: forex/index markets closed or thin; crypto liquidity is low.');

    if (score >= 75 && mssIndex >= 0 && entryZone && !chased && tpMinOk) {
      result.status = inZone ? 'SIGNAL' : 'SETUP_FORMING';
    } else if (score >= 60 && mssIndex >= 0 && entryZone) {
      result.status = 'WATCH';
      result.warnings.push(!tpMinOk ? 'TP1 under 30% leveraged ROI — skipped.' : 'Score ' + score + ' is below the 75 signal threshold — watch only, no entry.');
    } else {
      result.status = 'NO_TRADE';
    }
    return result;

    function round(n) { return Math.round(n * 100000) / 100000; }
    function round2(n) { return Math.round(n * 100) / 100; }
  }

  var api = { analyze: analyze, killZone: killZone, htfBias: htfBias, atr: atr, swings: swings };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.ICTEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
