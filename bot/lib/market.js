/* Binance USDT perpetuals (USDT.P) public market data — free, no key.
   Universe = liquid perpetuals only: ranked by 24h quote volume, stablecoin
   and leveraged-token bases excluded, minimum volume floor applied. */
const FAPI = 'https://fapi.binance.com';
const CRYPTOBUBBLES_URL = 'https://cryptobubbles.net/backend/data/bubbles1000.usd.json';
const EXCLUDE_BASES = new Set(['USDC', 'BUSD', 'TUSD', 'FDUSD', 'DAI', 'USDP', 'AEUR', 'EURI']);

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'ict-signal-bot' } });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
  return r.json();
}

function displaySymbol(symbol) {
  // BTCUSDT -> BTC/USDT.P
  return symbol.replace(/USDT$/, '') + '/USDT.P';
}

async function perpetualUniverse(limit = 40, minQuoteVolume = 20_000_000) {
  const [info, tickers] = await Promise.all([
    getJson(FAPI + '/fapi/v1/exchangeInfo'),
    getJson(FAPI + '/fapi/v1/ticker/24hr')
  ]);
  const valid = new Set(info.symbols
    .filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' &&
                 s.status === 'TRADING' && !EXCLUDE_BASES.has(s.baseAsset))
    .map(s => s.symbol));
  return tickers
    .filter(t => valid.has(t.symbol) && +t.quoteVolume >= minQuoteVolume)
    .sort((a, b) => +b.quoteVolume - +a.quoteVolume)
    .slice(0, limit)
    .map(t => ({
      symbol: t.symbol,
      display: displaySymbol(t.symbol),
      price: +t.lastPrice,
      quoteVolume: +t.quoteVolume,
      changePercent: +t.priceChangePercent
    }));
}

async function cryptoBubblesUniverse(limit = 40, minQuoteVolume = 15_000_000) {
  try {
    const [bubblesRaw, info, tickers] = await Promise.all([
      getJson(CRYPTOBUBBLES_URL),
      getJson(FAPI + '/fapi/v1/exchangeInfo'),
      getJson(FAPI + '/fapi/v1/ticker/24hr')
    ]);
    const valid = new Set(info.symbols
      .filter(s => s.contractType === 'PERPETUAL' && s.quoteAsset === 'USDT' &&
                   s.status === 'TRADING' && !EXCLUDE_BASES.has(s.baseAsset))
      .map(s => s.symbol));
    const tickerMap = new Map(tickers.map(t => [t.symbol, t]));
    const rows = Array.isArray(bubblesRaw) ? bubblesRaw : (bubblesRaw && bubblesRaw.value) || [];
    const seen = new Set();
    const matched = [];
    for (const c of rows) {
      if (!c || c.stable) continue;
      const bSym = c.symbols && c.symbols.binance;
      if (!bSym || !bSym.endsWith('_USDT')) continue;
      const symbol = bSym.replace('_', '');
      if (seen.has(symbol) || !valid.has(symbol)) continue;
      const t = tickerMap.get(symbol);
      if (!t || +t.quoteVolume < minQuoteVolume) continue;
      seen.add(symbol);
      const perf = c.performance || {};
      const momentum = Math.abs(perf.min15 || 0) * 2 + Math.abs(perf.hour || 0) + Math.abs(perf.min5 || 0);
      matched.push({
        symbol,
        display: displaySymbol(symbol),
        price: +t.lastPrice,
        quoteVolume: +t.quoteVolume,
        changePercent: +t.priceChangePercent,
        bubbleRank: c.rank || 9999,
        bubbleMomentum: +momentum.toFixed(2),
        bubblePerf: { min5: perf.min5 || 0, min15: perf.min15 || 0, hour: perf.hour || 0, day: perf.day || 0 },
        source: 'cryptobubbles'
      });
    }
    if (matched.length) {
      return matched
        .sort((a, b) => (b.bubbleMomentum - a.bubbleMomentum) || (b.quoteVolume - a.quoteVolume))
        .slice(0, limit);
    }
  } catch (e) {
    console.warn('CryptoBubbles fetch failed, falling back to Binance top volume:', e.message);
  }
  return perpetualUniverse(limit, minQuoteVolume);
}

async function klines(symbol, interval, limit = 200) {
  const rows = await getJson(
    `${FAPI}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  return rows.map(k => ({
    time: k[0], open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5]
  }));
}

async function price(symbol) {
  const t = await getJson(`${FAPI}/fapi/v1/ticker/price?symbol=${symbol}`);
  return +t.price;
}

module.exports = { perpetualUniverse, cryptoBubblesUniverse, klines, price, displaySymbol };
