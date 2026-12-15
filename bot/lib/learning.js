/* Self-training from virtual (paper) trade results.
   Honest version: no magic. The bot measures what actually worked —
   win rate and average R by score band, kill zone and direction — and
   adapts ONE bounded knob: the signal score threshold (70-85).
   It needs >= 20 closed virtual trades before it trusts its own stats,
   and every adjustment is reported, never silent. */

function stats(trades) {
  const closed = trades.filter(t => t.status === 'CLOSED' &&
    ['WIN_TP2', 'WIN_TP1_BE', 'LOSS_SL'].includes(t.result));
  const wins = closed.filter(t => t.result !== 'LOSS_SL');
  const by = keyFn => {
    const groups = {};
    for (const t of closed) {
      const k = keyFn(t);
      groups[k] = groups[k] || { trades: 0, wins: 0, totalR: 0 };
      groups[k].trades++;
      if (t.result !== 'LOSS_SL') groups[k].wins++;
      groups[k].totalR += t.rMultiple || 0;
    }
    for (const k of Object.keys(groups)) {
      const g = groups[k];
      g.winRate = Math.round(g.wins / g.trades * 100);
      g.avgR = Math.round(g.totalR / g.trades * 100) / 100;
    }
    return groups;
  };
  return {
    closedTrades: closed.length,
    wins: wins.length,
    losses: closed.length - wins.length,
    winRate: closed.length ? Math.round(wins.length / closed.length * 100) : null,
    avgR: closed.length
      ? Math.round(closed.reduce((a, t) => a + (t.rMultiple || 0), 0) / closed.length * 100) / 100
      : null,
    totalR: Math.round(closed.reduce((a, t) => a + (t.rMultiple || 0), 0) * 100) / 100,
    byScoreBand: by(t => t.score >= 90 ? '90-100' : t.score >= 85 ? '85-89' :
                         t.score >= 80 ? '80-84' : t.score >= 75 ? '75-79' : '70-74'),
    byDirection: by(t => t.direction),
    byKillZone: by(t => (t.killZone && t.killZone[0]) || 'none')
  };
}

/* Bounded adaptation: losing systems get stricter, proven systems may
   relax slightly. Never below 70, never above 85. */
function adaptedThreshold(baseThreshold, s) {
  if (!s || s.closedTrades < 20) {
    return { threshold: baseThreshold, reason: 'Only ' + (s ? s.closedTrades : 0) +
      '/20 closed virtual trades — keeping base threshold while learning.' };
  }
  let t = baseThreshold, reason;
  if (s.avgR < 0) { t = Math.min(85, baseThreshold + 5); reason = 'Avg R negative (' + s.avgR + ') — raising threshold, being pickier.'; }
  else if (s.avgR < 0.3) { t = Math.min(85, baseThreshold + 2); reason = 'Avg R weak (' + s.avgR + ') — slightly stricter.'; }
  else if (s.avgR > 0.8 && s.winRate >= 55) { t = Math.max(70, baseThreshold - 3); reason = 'Proven edge (avg R ' + s.avgR + ', win ' + s.winRate + '%) — relaxing slightly.'; }
  else reason = 'Performance acceptable (avg R ' + s.avgR + ') — threshold unchanged.';
  return { threshold: t, reason };
}

function reportMessage(s, adaptation) {
  const lines = [
    '🧠 SELF-TRAINING REPORT',
    '',
    'Closed virtual trades: ' + s.closedTrades +
      ' · Wins ' + s.wins + ' · Losses ' + s.losses,
    'Win rate: ' + (s.winRate === null ? '-' : s.winRate + '%') +
      ' · Avg R: ' + (s.avgR === null ? '-' : s.avgR) + ' · Total R: ' + s.totalR,
    'Signal threshold now: ' + adaptation.threshold,
    adaptation.reason
  ];
  const bands = Object.entries(s.byScoreBand)
    .map(([k, g]) => k + ': ' + g.trades + ' trades, ' + g.winRate + '% win, avg ' + g.avgR + 'R');
  if (bands.length) lines.push('', 'By score band:', ...bands);
  return lines.join('\n');
}

module.exports = { stats, adaptedThreshold, reportMessage };
