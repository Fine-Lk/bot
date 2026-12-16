/* Virtual trade tracker (paper trading state machine).
   Rules from the owner:
   - A signal starts a virtual trade that the bot follows to the end.
   - ONE open trade per coin: no new entry on that coin until TP/SL closes it.
   - TP1 hit -> update + stop moves to breakeven; TP2 hit -> closed win.
   - SL hit -> closed loss. Every close feeds self-training. */

function openTrade(result, now) {
  return {
    id: result.symbol + '-' + now.getTime(),
    symbol: result.symbol,
    direction: result.direction,
    status: result.status === 'SIGNAL' ? 'OPEN' : 'PENDING', // PENDING = limit zone not filled
    entry: result.entry,
    entryZone: result.entryZone,
    stopLoss: result.stopLoss,
    originalStopLoss: result.stopLoss,
    takeProfits: result.takeProfits,
    leverage: result.leverage,
    score: result.score,
    grade: result.grade,
    killZone: result.killZone.active,
    manipulation: result.manipulation ? result.manipulation.type : null,
    tp1Hit: false,
    beMoved: false,
    tradeType: result.tradeType || 'SCALP',
    livePrice: result.price || result.entry,
    openedAt: now.toISOString(),
    updatedAtMs: now.getTime(),
    expiresAt: new Date(now.getTime() + 2 * 3600 * 1000).toISOString(),
    closedAt: null,
    result: null,      // WIN_TP2 | WIN_TP1_BE | LOSS_SL | EXPIRED | INVALIDATED
    rMultiple: null,
    pnlPercent: 0,
    leveragedPnlPercent: 0
  };
}

function pnl(trade, price) {
  const move = trade.direction === 'LONG'
    ? (price - trade.entry) / trade.entry * 100
    : (trade.entry - price) / trade.entry * 100;
  const riskPct = Math.abs(trade.entry - trade.originalStopLoss) / trade.entry * 100;
  return {
    pnlPercent: round2(move),
    leveragedPnlPercent: round2(move * trade.leverage),
    rMultiple: riskPct > 0 ? round2(move / riskPct) : 0
  };
}

function close(trade, result, price, now) {
  trade.status = 'CLOSED';
  trade.result = result;
  trade.closedAt = now.toISOString();
  Object.assign(trade, pnl(trade, price));
  return { type: result, trade, price };
}

/* Advance one trade with the latest price. Returns an event or null.
   Events: FILLED, TP1, TP2, SL, EXPIRED, INVALIDATED. */
function advance(trade, price, now) {
  const long = trade.direction === 'LONG';
  if (trade.status === 'PENDING') {
    if (price >= trade.entryZone.low && price <= trade.entryZone.high) {
      trade.status = 'OPEN';
      trade.entry = price; // filled inside the zone
      return { type: 'FILLED', trade, price };
    }
    if (long ? price <= trade.stopLoss : price >= trade.stopLoss) {
      return close(trade, 'INVALIDATED', price, now);
    }
    if (now > new Date(trade.expiresAt)) return close(trade, 'EXPIRED', price, now);
    return null;
  }
  if (trade.status !== 'OPEN') return null;
  const slHit = long ? price <= trade.stopLoss : price >= trade.stopLoss;
  const tp2Hit = long ? price >= trade.takeProfits[1] : price <= trade.takeProfits[1];
  const tp1Hit = long ? price >= trade.takeProfits[0] : price <= trade.takeProfits[0];
  const stats = pnl(trade, price);
  trade.livePrice = price;
  trade.updatedAtMs = now.getTime();
  Object.assign(trade, stats);
  if (tp2Hit) return close(trade, 'WIN_TP2', price, now);
  if (slHit) {
    return close(trade, (trade.tp1Hit || trade.beMoved) ? 'WIN_TP1_BE' : 'LOSS_SL', price, now);
  }
  if (tp1Hit && !trade.tp1Hit) {
    trade.tp1Hit = true;
    trade.beMoved = true;
    trade.stopLoss = trade.entry; // breakeven
    return { type: 'TP1', trade, price };
  }
  if (!trade.beMoved && !trade.tp1Hit && stats.leveragedPnlPercent >= 15) {
    trade.beMoved = true;
    trade.stopLoss = trade.entry;
    return { type: 'BE_MOVE', trade, price };
  }
  return null;
}

function hasOpenTrade(trades, symbol) {
  return trades.some(t => t.symbol === symbol && (t.status === 'OPEN' || t.status === 'PENDING'));
}

function round2(n) { return Math.round(n * 100) / 100; }

module.exports = { openTrade, advance, hasOpenTrade, pnl };
