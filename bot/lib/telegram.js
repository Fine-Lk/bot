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
  const lev = r.leverage || 10;
  const slMove = r.entry ? Math.abs(r.entry - r.stopLoss) / r.entry * 100 : 0;
  const tp1Move = r.entry && r.takeProfits[0] ? Math.abs(r.takeProfits[0] - r.entry) / r.entry * 100 : 0;
  const tp2Move = r.entry && r.takeProfits[1] ? Math.abs(r.takeProfits[1] - r.entry) / r.entry * 100 : 0;
  const lines = [
    '🚨 SIGNAL INCOMING ...',
    '',
    (r.direction === 'LONG' ? '🟢 LONG ENTRY' : '🔴 SHORT ENTRY') + modeTag,
    displaySymbol(r.symbol),
    r.direction,
    'ENTRY PRICE: ' + fmt(r.entry),
    'STOP LOSS: ' + fmt(r.stopLoss) + ' (-' + slMove.toFixed(2) + '% | -' + (slMove * lev).toFixed(1) + '% at x' + lev + ')',
    'TP 1: ' + fmt(r.takeProfits[0]) + ' (+' + tp1Move.toFixed(2) + '% | +' + (tp1Move * lev).toFixed(1) + '% ROI at x' + lev + ')',
    'TP 2: ' + fmt(r.takeProfits[1]) + ' (+' + tp2Move.toFixed(2) + '% | +' + (tp2Move * lev).toFixed(1) + '% ROI at x' + lev + ')',
    '',
    'LEVERAGE: x' + lev + ' (isolated)',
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
    tpNumber === 2 ? '🏆 ALL TARGETS DONE (PROFIT TRADE)' : '🎯 TP HIT — PROFIT TRADE',
    '',
    displaySymbol(trade.symbol) + ' HIT TP ' + tpNumber,
    'ENTRY: ' + fmt(trade.entry) + ' → NOW: ' + fmt(priceNow),
    'PROFIT: ' + pct(move) + ' · LEVERAGED (x' + trade.leverage + '): ' +
      pct(move * trade.leverage) + ' ROI',
    tpNumber === 1
      ? '✅ Profit Trade locked! Stop loss moved to BREAKEVEN. TP 2 still running.'
      : '🏆 All Targets Done! Trade closed in profit.'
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
  const impact = item.impactLevel || (item.highImpact ? 'High' : 'Medium');
  const icon = impact === 'High' ? '🔴' : (impact === 'Medium' ? '🟡' : '🟢');
  const delay = item.delayMinutes != null ? item.delayMinutes : (impact === 'High' ? 30 : (impact === 'Medium' ? 10 : 0));
  const nextTime = delay > 0 ? ' (Next Entry: ' + slTimeStr(new Date(now.getTime() + delay * 60000)) + ' SL)' : '';
  return [
    '📰✨ CRYPTO NEWS ALERT ✨📰',
    '',
    '📌 Headline : ' + item.title,
    '📝 NEWS SHORTLY : ' + (item.simpleDesc || 'Market update from ' + (item.source || 'RSS') + '.'),
    '⚡ Impact : ' + icon + ' ' + impact,
    '⏳ Signal Delay Time : ' + (delay > 0 ? delay + ' min' + nextTime : 'No delay'),
    '',
    '🔗 LINK : ' + (item.link || item.source || '-')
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
  const lev = r.leverage || 10;
  const slMove = r.entry ? Math.abs(r.entry - r.stopLoss) / r.entry * 100 : 0;
  const tp1Move = r.entry && r.takeProfits[0] ? Math.abs(r.takeProfits[0] - r.entry) / r.entry * 100 : 0;
  const tp2Move = r.entry && r.takeProfits[1] ? Math.abs(r.takeProfits[1] - r.entry) / r.entry * 100 : 0;
  return [
    "⏳ PRE-SIGNAL ALERT (DON'T ENTER)",
    '',
    displaySymbol(r.symbol),
    r.direction + modeTag,
    'LEVERAGE: x' + lev,
    'Current Price: ' + fmt(r.price),
    'Watch Zone: ' + (r.entryZone ? fmt(r.entryZone.low) + ' – ' + fmt(r.entryZone.high) : fmt(r.entry)),
    'SL: ' + fmt(r.stopLoss) + ' (-' + slMove.toFixed(2) + '% | -' + (slMove * lev).toFixed(1) + '% at x' + lev + ')',
    'TP 1: ' + fmt(r.takeProfits[0]) + ' (+' + tp1Move.toFixed(2) + '% | +' + (tp1Move * lev).toFixed(1) + '% ROI at x' + lev + ')',
    'TP 2: ' + fmt(r.takeProfits[1]) + ' (+' + tp2Move.toFixed(2) + '% | +' + (tp2Move * lev).toFixed(1) + '% ROI at x' + lev + ')',
    'SCORE: ' + r.score + '/100 (' + r.grade + ')',
    '',
    "Wait for price to tap Watch Zone — DO NOT ENTER until entry signal confirms."
  ].join('\n');
}

function entryMissedMessage(w, priceNow, reason) {
  return [
    '⚠️ ENTRY MISSED — DO NOT ENTER',
    '',
    displaySymbol(w.symbol) + ' (' + w.direction + (w.tradeType ? ' · ' + w.tradeType : '') + ')',
    'Reason: ' + reason,
    'Current Price: ' + fmt(priceNow),
    'Watch Zone was: ' + (w.entryZone ? fmt(w.entryZone.low) + ' – ' + fmt(w.entryZone.high) : fmt(w.entry)),
    '',
    '❌ Entry Missing — do not chase this trade!'
  ].join('\n');
}

async function sendTo(chatId, text, token, replyToMessageId) {
  token = token || (typeof process !== 'undefined' && process.env
    ? process.env.TELEGRAM_BOT_TOKEN : null);
  if (!token || !chatId) return false;
  const payload = { chat_id: chatId, text, disable_web_page_preview: true };
  if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    console.error('Telegram send failed for', chatId, r.status, body.slice(0, 200));
    return false;
  }
  try {
    const j = await r.json();
    return (j && j.result && j.result.message_id) ? j.result.message_id : true;
  } catch (e) { return true; }
}

/* destinations: [{chatId, name, signals, news, updates}] from dashboard
   settings; kind filters which toggles apply. */
async function broadcastDetail(destinations, kind, text, token, replyMap) {
  let sent = 0;
  const messageIds = {};
  for (const d of destinations || []) {
    if (d.enabled === false) continue;
    if (kind === 'signal' && d.signals === false) continue;
    if (kind === 'news' && d.news === false) continue;
    if (kind === 'update' && d.updates === false) continue;
    const replyId = replyMap && replyMap[d.chatId] ? replyMap[d.chatId] : undefined;
    const res = await sendTo(d.chatId, text, token, replyId);
    if (res) {
      sent++;
      if (typeof res === 'number') messageIds[d.chatId] = res;
    }
  }
  return { sent, messageIds };
}

async function broadcast(destinations, kind, text, token, replyMap) {
  const res = await broadcastDetail(destinations, kind, text, token, replyMap);
  return res.sent;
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

function signalIncomingText() {
  return '🚨 SIGNAL INCOMING ...';
}

function signalChartUrl(r, candles) {
  const slice = (candles || []).slice(-36);
  const labels = slice.map((_, i) => String(i + 1));
  const closes = slice.map(c => c.close);
  if (!closes.length && r.price) { labels.push('1'); closes.push(r.price); }
  const flat = (v) => labels.map(() => v);
  const datasets = [
    { label: 'Price', data: closes, borderColor: '#e2e8f0', borderWidth: 2, pointRadius: 0, fill: false }
  ];
  if (r.entry) datasets.push({ label: 'Entry ' + fmt(r.entry), data: flat(r.entry), borderColor: '#38bdf8', borderDash: [4, 4], borderWidth: 1.5, pointRadius: 0, fill: false });
  if (r.stopLoss) datasets.push({ label: 'SL ' + fmt(r.stopLoss), data: flat(r.stopLoss), borderColor: '#ef4444', borderWidth: 1.5, pointRadius: 0, fill: false });
  if (r.takeProfits && r.takeProfits[0]) datasets.push({ label: 'TP1 ' + fmt(r.takeProfits[0]), data: flat(r.takeProfits[0]), borderColor: '#22c55e', borderWidth: 1.5, pointRadius: 0, fill: false });
  if (r.takeProfits && r.takeProfits[1]) datasets.push({ label: 'TP2 ' + fmt(r.takeProfits[1]), data: flat(r.takeProfits[1]), borderColor: '#16a34a', borderDash: [6, 3], borderWidth: 1.5, pointRadius: 0, fill: false });
  const cfg = {
    type: 'line',
    data: { labels, datasets },
    options: {
      plugins: {
        title: { display: true, text: displaySymbol(r.symbol) + ' · ' + r.direction + ' x' + (r.leverage || 10) + ' (' + r.score + '/100 ' + r.grade + ')', color: '#ffffff' },
        legend: { labels: { color: '#cbd5e1' } }
      },
      scales: {
        x: { display: false },
        y: { ticks: { color: '#94a3b8' }, grid: { color: 'rgba(148,163,184,0.12)' } }
      }
    }
  };
  return 'https://quickchart.io/chart?width=800&height=420&backgroundColor=%230a0f1f&c=' +
    encodeURIComponent(JSON.stringify(cfg));
}

async function sendPhotoTo(chatId, photoUrl, caption, token, replyToMessageId) {
  token = token || (typeof process !== 'undefined' && process.env
    ? process.env.TELEGRAM_BOT_TOKEN : null);
  if (!token || !chatId) return false;
  const payload = { chat_id: chatId, photo: photoUrl, caption: String(caption || '').slice(0, 1020) };
  if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
  const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!r.ok) return false;
  try {
    const j = await r.json();
    return (j && j.result && j.result.message_id) ? j.result.message_id : true;
  } catch (e) { return true; }
}

async function broadcastSignal(destinations, r, ai, candles, token, replyMap) {
  // Step 1: Single "SIGNAL INCOMING" message
  await broadcast(destinations, 'signal', signalIncomingText(), token, replyMap);
  // Step 2: Chart Image + Clean Details caption (fallback to text if image fails)
  const caption = entryMessage(r, ai).replace(/^🚨 SIGNAL INCOMING \.\.\.\n\n/, '');
  const chartUrl = signalChartUrl(r, candles);
  let sent = 0;
  const messageIds = {};
  for (const d of destinations || []) {
    if (d.enabled === false || d.signals === false) continue;
    const replyId = replyMap && replyMap[d.chatId] ? replyMap[d.chatId] : undefined;
    let res = await sendPhotoTo(d.chatId, chartUrl, caption, token, replyId);
    if (!res) res = await sendTo(d.chatId, caption, token, replyId);
    if (res) {
      sent++;
      if (typeof res === 'number') messageIds[d.chatId] = res;
    }
  }
  return { sent, messageIds };
}

module.exports = {
  entryMessage, tpHitMessage, slHitMessage, updateMessage, newsMessage,
  dailyScheduleMessage, preSignalMessage, entryMissedMessage, storageAlertMessage,
  signalIncomingText, signalChartUrl, sendPhotoTo, broadcastSignal,
  sendTo, broadcast, broadcastDetail, fmt, pct
};
