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

function newsMessage(item) {
  return [
    '📰 NEWS ALERT' + (item.highImpact ? ' — HIGH IMPACT' : ''),
    '',
    item.title,
    item.source + (item.link ? '\n' + item.link : ''),
    item.highImpact
      ? '\n⚠️ High-impact news: new entries paused for 30 minutes. Protect open trades.'
      : ''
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

module.exports = { entryMessage, tpHitMessage, slHitMessage, updateMessage, newsMessage, storageAlertMessage, sendTo, broadcast, fmt, pct };
