// v2 tests: virtual tracker, Telegram formats, news parsing, AI parsing,
// self-training, Firestore REST encoding, leverage bounds.
// Run: node test/v2.test.js
const assert = require('assert');
const tracker = require('../bot/lib/tracker');
const telegram = require('../bot/lib/telegram');
const news = require('../bot/lib/news');
const ai = require('../bot/lib/ai');
const learning = require('../bot/lib/learning');
const { encodeDoc, decodeDoc } = require('../bot/lib/firestore-rest');
const { displaySymbol } = require('../bot/lib/market');

const now = new Date('2026-12-15T13:30:00Z');
const result = {
  symbol: 'XMRUSDT', direction: 'LONG', status: 'SIGNAL', score: 88, grade: 'A+',
  entry: 100, entryZone: { low: 99.5, high: 100.5 }, stopLoss: 98,
  takeProfits: [104, 106], rr: 3, leverage: 15,
  manipulation: { type: 'Sell-side liquidity sweep (Judas swing down)' },
  killZone: { active: ['New York Kill Zone'], sriLankaTime: '19:00' }
};

// Telegram entry format (owner layout)
const msg = telegram.entryMessage(result, { decision: 'APPROVE', model: 'test-model', reason: 'clean sweep' });
assert(msg.includes('SIGNAL INCOMING'), 'signal incoming header');
assert(msg.includes('XMR/USDT.P'), 'USDT.P display');
assert(msg.includes('ENTRY PRICE: 100') && msg.includes('STOP LOSS: 98'));
assert(msg.includes('TP 1: 104') && msg.includes('TP 2: 106'));
assert(msg.includes('LEVERAGE: x15'));

// Virtual trade: one per coin, TP1 -> breakeven, TP2 -> win
let trade = tracker.openTrade(result, now);
assert.strictEqual(trade.status, 'OPEN');
assert(tracker.hasOpenTrade([trade], 'XMRUSDT'), 'coin locked while open');
let ev = tracker.advance(trade, 104.2, now);
assert.strictEqual(ev.type, 'TP1');
assert.strictEqual(trade.stopLoss, 100, 'SL moved to breakeven');
assert(telegram.tpHitMessage(trade, 1, 104.2).includes('HIT TP 1'));
ev = tracker.advance(trade, 106.1, now);
assert.strictEqual(ev.type, 'WIN_TP2');
assert(trade.rMultiple > 2.9 && trade.rMultiple < 3.2, 'R multiple ~3, got ' + trade.rMultiple);
assert(!tracker.hasOpenTrade([trade], 'XMRUSDT'), 'coin free after close');

// SL hit path + percentage message
let t2 = tracker.openTrade({ ...result, symbol: 'MPDUSDT', direction: 'SHORT', entry: 50,
  entryZone: { low: 49.5, high: 50.5 }, stopLoss: 51, takeProfits: [48, 47], leverage: 30 }, now);
ev = tracker.advance(t2, 51.1, now);
assert.strictEqual(ev.type, 'LOSS_SL');
assert(telegram.slHitMessage(t2, 51.1).includes('HIT SL'));
assert(t2.leveragedPnlPercent < -60, 'leveraged loss % computed');

// 15%-20% ROI Breakeven SL rule (before TP1)
let tBe = tracker.openTrade({ ...result, symbol: 'NEARUSDT', direction: 'LONG', entry: 100,
  entryZone: { low: 99.5, high: 100.5 }, stopLoss: 98, takeProfits: [104, 106], leverage: 20 }, now);
ev = tracker.advance(tBe, 100.85, now); // +0.85% * x20 = +17% ROI -> moves SL to entry
assert.strictEqual(ev.type, 'BE_MOVE', 'BE move triggers at 15%-20% leveraged ROI');
assert.strictEqual(tBe.stopLoss, 100, 'SL moved to entry price');
assert(telegram.beMoveMessage(tBe, 100.85).includes('Move Stop Loss to Entry Price'));
ev = tracker.advance(tBe, 99.9, now); // returns to BE SL -> closed cleanly as BE, not LOSS_SL
assert.strictEqual(ev.type, 'WIN_TP1_BE');
assert(!tracker.hasOpenTrade([tBe], 'NEARUSDT'), 'coin unlocked after BE close');

// Pending limit setup fills inside zone, expires outside
let t3 = tracker.openTrade({ ...result, status: 'SETUP_FORMING' }, now);
assert.strictEqual(t3.status, 'PENDING');
assert.strictEqual(tracker.advance(t3, 100.2, now).type, 'FILLED');

// News RSS parse + high impact flag
const items = news.parseRss(
  '<rss><channel><item><title>SEC approves Bitcoin ETF</title>' +
  '<link>https://example.com/a</link><pubDate>Tue, 15 Dec 2026 13:00:00 GMT</pubDate></item>' +
  '<item><title>Local meetup announced</title><link>https://example.com/b</link></item></channel></rss>',
  'Test');
assert.strictEqual(items.length, 2);
assert.strictEqual(items[0].highImpact, true);
assert.strictEqual(items[1].highImpact, false);

// AI decision parsing (approve/veto only)
assert.strictEqual(ai.parseDecision('{"decision":"VETO","confidence":80,"reason":"news"}', 'm').decision, 'VETO');
assert.strictEqual(ai.parseDecision('no json here', 'm'), null);
assert.strictEqual(ai.configFromEnv({ GEMINI_API_KEY: 'k' }).provider, 'gemini');
assert.strictEqual(ai.configFromEnv({ AI_PROVIDER: 'anthropic', AI_API_KEY: 'k', AI_MODEL: 'x' }).provider, 'anthropic');
// Website-entered AI settings (Firestore settings/ai)
assert.strictEqual(ai.configFromSettings(
  { provider: 'gemini', apiKey: 'k', model: 'gemini-2.0-flash' }).model, 'gemini-2.0-flash');
assert.strictEqual(ai.configFromSettings({ provider: 'gemini', model: 'x' }), null);

// Self-training: threshold adapts only with enough evidence, bounded
const few = learning.stats([trade]);
assert.strictEqual(learning.adaptedThreshold(75, few).threshold, 75);
const manyLosses = Array.from({ length: 25 }, (_, i) => ({
  status: 'CLOSED', result: 'LOSS_SL', rMultiple: -1, score: 80,
  direction: 'LONG', killZone: ['New York Kill Zone']
}));
const s = learning.stats(manyLosses);
assert.strictEqual(s.winRate, 0);
assert.strictEqual(learning.adaptedThreshold(75, s).threshold, 80, 'losing system gets stricter');

// Firestore REST encode/decode round-trip
const doc = { a: 1, b: 1.5, c: 'x', d: [1, 'y'], e: { f: true }, g: null };
assert.deepStrictEqual(decodeDoc(encodeDoc(doc)), doc);

assert.strictEqual(displaySymbol('BTCUSDT'), 'BTC/USDT.P');
console.log('PASS: v2 tracker, Telegram formats, news, AI parse, self-training, Firestore encoding');
