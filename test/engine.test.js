// Synthetic manipulation scenario: equal lows form, price sweeps them
// (Judas swing), snaps back, displaces up through structure leaving an FVG,
// then retraces into the FVG. The engine should read LONG with a high score.
// Run: node test/engine.test.js
const { analyze } = require('../public/js/ict-engine.js');

let t = Date.UTC(2026, 11, 15, 13, 0); // 08:00 New York (EST) = NY kill zone
const candles = [];
function push(o, h, l, c) { candles.push({ time: t, open: o, high: h, low: l, close: c, volume: 100 }); t += 5 * 60000; }

// Ranging / drifting down, equal lows at 100 twice, swing highs ~102
for (let i = 0; i < 55; i++) {
  const base = 101.2 + Math.sin(i / 4) * 0.35;
  push(base, base + 0.3, base - 0.3, base + (i % 2 ? 0.12 : -0.12));
}
push(101.2, 101.6, 100.0, 100.5); // equal low #1
push(100.5, 101.4, 100.4, 101.1);
push(101.1, 101.9, 100.8, 101.5);
push(101.5, 101.7, 100.0, 100.6); // equal low #2
push(100.6, 101.3, 100.5, 100.9);
push(100.9, 101.2, 100.4, 100.7);
// MANIPULATION: sweep below 100 to 99.3, close back above at 100.6 (long wick)
push(100.7, 100.9, 99.3, 100.6);
// Displacement up through the last swing high, leaving a bullish FVG
push(100.6, 100.8, 100.5, 100.75);
push(100.75, 102.6, 100.7, 102.4); // displacement through swing high 101.9 = MSS
push(102.4, 103.1, 101.3, 102.6);  // low 101.3 > high two back (100.8) => FVG 100.8-101.3
// Retracement into the FVG
push(102.6, 102.65, 101.7, 101.85);
push(101.85, 102.0, 101.05, 101.15); // price inside FVG zone

// HTF: bullish structure
const htf = [];
let ht = t - 200 * 3600000;
for (let i = 0; i < 80; i++) {
  const base = 90 + i * 0.18 + Math.sin(i / 5) * 1.2;
  htf.push({ time: ht, open: base, high: base + 0.8, low: base - 0.8, close: base + 0.3, volume: 100 });
  ht += 3600000;
}

const r = analyze({ symbol: 'TEST', candles, htfCandles: htf, now: new Date(Date.UTC(2026, 11, 15, 13, 30)) });
console.log(JSON.stringify(r, null, 2));
const ok = r.direction === 'LONG' && r.manipulation && r.score >= 60 && r.entry && r.stopLoss < r.entry;
console.log(ok ? '\nPASS: manipulation read as LONG setup, score ' + r.score + ', status ' + r.status
               : '\nFAIL: engine did not read the manipulation scenario');
process.exit(ok ? 0 : 1);
