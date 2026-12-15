/* Telegram delivery to the owner's group/channel.
   The bot must be an ADMIN of the group/channel with "Post messages"
   permission. Token comes only from the TELEGRAM_BOT_TOKEN secret;
   destinations come from Firestore settings (added inside the dashboard)
   with TELEGRAM_CHAT_ID as fallback. Message formats follow the owner's
   requested layout. */
const { displaySymbol } = require('./market');

function fmt(n) {
  if (n === null || n === undefined) return '-';
  return n >= 100 ? n.toLocaleString('en-US', { maximumFractionDigits: 2 })
                  : n.toLocaleString('en-US', { maximumFractionDigits: 6 });
}
function pct(n) { return (n >= 0 ? '+' : '') + n.toFixed(2) + '%'; }

function entryMessage(r, ai) {
  const modeTag = r.tradeType ? ' (' + r.tradeType + ')' : '';
  const lines = [
    '🚨 SIGNAL INCOMING ...',
    '',
    (r.direction === 'LONG' ? '🟢 LONG ENTRY' : '🔴 SHORT ENTRY') + modeTag,
    displaySymbol(r.symbol),
    r.direction,
    'ENTRY PRICE: ' + fmt(r.entry),
    'STOP LOSS: ' + fmt(r.stopLoss),
    'TP 1: ' + fmt(r.takeProfits[0]),
    'TP 2: ' + fmt(r.takeProfits[1]),
    '',
    'LEVERAGE: x' + r.leverage + ' (isolated)',
    'SCORE: ' + r.score + '/100 (' + r.grade + ') · RR 1:' + r.rr,
    'MANIPULATION: ' + (r.manipulation ? r.manipulation.type : '-'),
    'KILL ZONE: ' + (r.killZone.active.join(', ') || '-') +
      ' · SL time ' + r.killZone.sriLankaTime
  ];
  if (ai && ai.decision) {
    lines.push('AI CHECK (' + ai.model + '): ' + ai.decision +
      (ai.reason ? ' — ' + ai.reason : ''));
  }
  lines.push('', 'Virtual tracking started. Updates will follow here.',
    'Risk max 0.5-1%. Not financial advice.');
  return lines.join('\n');
}

function tpHitMessage(trade, tpNumber, priceNow) {
  const move = trade.direction === 'LONG'
    ? (priceNow - trade.entry) / trade.entry * 100
    : (trade.entry - priceNow) / trade.entry * 100;
  return [
    '🎯 TP HIT',
    '',
    displaySymbol(trade.symbol) + ' HIT TP ' + tpNumber,
    'ENTRY: ' + fmt(trade.entry) + ' → NOW: ' + fmt(priceNow),
    'PROFIT: ' + pct(move) + ' · LEVERAGED (x' + trade.leverage + '): ' +
      pct(move * trade.leverage),
    tpNumber === 1
      ? 'Stop loss moved to BREAKEVEN. TP 2 still running.'
      : 'Trade closed in profit. Virtual result recorded for self-training.'
  ].join('\n');
}

function slHitMessage(trade, priceNow) {
  const move = trade.direction === 'LONG'
    ? (priceNow - trade.entry) / trade.entry * 100
    : (trade.entry - priceNow) / trade.entry * 100;
  return [
    '🛑 SL HIT',
    '',
    displaySymbol(trade.symbol) + ' HIT SL',
    'ENTRY: ' + fmt(trade.entry) + ' → NOW: ' + fmt(priceNow),
    'LOSS: ' + pct(move) + ' · LEVERAGED (x' + trade.leverage + '): ' +
      pct(move * trade.leverage),
    'Trade closed. Result recorded — the bot learns from this. No revenge entry on this coin.'
  ].join('\n');
}

function updateMessage(trade, text) {
  return 'ℹ️ UPDATE\n\n' + displaySymbol(trade.symbol) + ' ' + trade.direction + '\n' + text;
}

function slTimeStr(date) {
  return new Date(date).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Colombo', hour: '2-digit', minute: '2-digit', hour12: false
  });
}

function newsMessage(item, now) {
  now = now || new Date();
  const impact = item.impactLevel || (item.highImpact ? 'High' : 'Normal');
  const delay = item.delayMinutes != null ? item.delayMinutes : (item.highImpact ? 30 : 0);
  const nextTime = delay > 0 ? slTimeStr(new Date(now.getTime() + delay * 60000)) + ' SL' : 'Immediate (no pause)';
  return [
    '📰 NEWS ALERT',
    '',
    'Headline: ' + item.title,
    'Simple English: ' + (item.simpleDesc || 'Market update from ' + (item.source || 'RSS') + '.'),
    'Impact: ' + impact,
    'Trade entry Late time: ' + (delay > 0 ? delay + ' minutes pause' : '0 minutes (No delay)'),
    'Next Trade entry Gave time: ' + nextTime,
    item.source + (item.link ? '\n' + item.link : '')
  ].join('\n');
}

function dailyScheduleMessage(now) {
  now = now || new Date();
  const slDate = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
  return [
    '📅 DAILY AUTO-TRADING TIME TABLE (' + slDate + ')',
    '',
    'All times in Sri Lanka Time (UTC+5:30):',
    '• Asian Range (Accumulation): 06:30 – 10:30 SL',
    '• London Kill Zone (Manipulation): 12:30 – 15:30 SL',
    '• NY AM Kill Zone (Expansion): 17:30 – 20:30 SL',
    '• NY Silver Bullet Window: 20:30 – 21:30 SL',
    '• London Close (Reversal): 20:30 – 22:30 SL',
    '• NY PM Silver Bullet: 00:30 – 01:30 SL',
    '',
    'Active Modes: SCALP (5m/15m) + DAY TRADE (15m/1h)',
    'Top-Down MTF Check: 1D → 1H → 30m → 15m → 5m → 1m',
    'Limits: Max 6 signals/day · Max 6 running · PDH/PDL liquidity active'
  ].join('\n');
}

function preSignalMessage(r) {
  const modeTag = r.tradeType ? ' (' + r.tradeType + ')' : '';
  return [
    '⏳ PRE-SIGNAL ALERT (~5 MIN BEFORE ENTRY)',
    '',
    displaySymbol(r.symbol) + ' — ' + r.direction + modeTag + ' SETUP FORMING',
    'CURRENT PRICE: ' + fmt(r.price),
    'WATCH ENTRY ZONE: ' + (r.entryZone ? fmt(r.entryZone.low) + ' – ' + fmt(r.entryZone.high) : fmt(r.entry)),
    'PLANNED SL: ' + fmt(r.stopLoss) + ' · TP1: ' + fmt(r.takeProfits[0]),
    'SCORE: ' + r.score + '/100 (' + r.grade + ') · LEVERAGE: x' + r.leverage,
    '',
    'Prepare now — full entry signal will fire if price taps the zone.'
  ].join('\n');
}

async function sendTo(chatId, text, token) {
  token = token || (typeof process !== 'undefined' && process.env
    ? process.env.TELEGRAM_BOT_TOKEN : null);
  if (!token || !chatId) return false;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true })
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    console.error('Telegram send failed for', chatId, r.status, body.slice(0, 200));
    return false;
  }
  return true;
}

/* destinations: [{chatId, name, signals, news, updates}] from dashboard
   settings; kind filters which toggles apply. */
async function broadcast(destinations, kind, text, token) {
  let sent = 0;
  for (const d of destinations || []) {
    if (d.enabled === false) continue;
    if (kind === 'signal' && d.signals === false) continue;
    if (kind === 'news' && d.news === false) continue;
    if (kind === 'update' && d.updates === false) continue;
    if (await sendTo(d.chatId, text, token)) sent++;
  }
  return sent;
}

function storageAlertMessage(st) {
  return [
    '⚠️ STORAGE LOW ALERT — Firebase Free Plan',
    '',
    'TOTAL QUOTA: ' + st.quotaMB + ' MB (1 GiB)',
    'USED: ' + st.usedMB.toFixed(2) + ' MB (' + st.totalDocs + ' docs)',
    'REMAINING: ' + st.remainingMB.toFixed(2) + ' MB (BELOW 100 MB!)',
    '',
    'Clean up old signals/news in Firestore so the bot keeps saving.'
  ].join('\n');
}

module.exports = {
  entryMessage, tpHitMessage, slHitMessage, updateMessage, newsMessage,
  dailyScheduleMessage, preSignalMessage, storageAlertMessage,
  sendTo, broadcast, fmt, pct
};
