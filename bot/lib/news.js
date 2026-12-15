/* Auto news capture from free crypto RSS feeds (no key).
   High-impact keyword filter: market-moving events pause new entries. */
const FEEDS = [
  { source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/' },
  { source: 'Cointelegraph', url: 'https://cointelegraph.com/rss' },
  { source: 'Decrypt', url: 'https://decrypt.co/feed' }
];
const HIGH_IMPACT = [
  'fomc', 'federal reserve', 'fed ', 'interest rate', 'cpi', 'nfp',
  'hack', 'exploit', 'bankrupt', 'crash', 'war', 'emergency',
  'etf', 'sec ', 'inflation', 'liquidation', 'ban ', 'lawsuit',
  'approved', 'rejected', 'delist', 'tariff', 'recession'
];
const MEDIUM_IMPACT = [
  'bitcoin', 'btc', 'ethereum', 'eth', 'binance', 'tether', 'usdt',
  'listing', 'upgrade', 'mainnet', 'airdrop', 'whale', 'treasury',
  'approval', 'rally', 'surge', 'plunge', 'regulation'
];

function classifyImpact(title) {
  const lower = (title || '').toLowerCase();
  if (HIGH_IMPACT.some(k => lower.includes(k))) {
    return { impactLevel: 'High', highImpact: true, delayMinutes: 30 };
  }
  if (MEDIUM_IMPACT.some(k => lower.includes(k))) {
    return { impactLevel: 'Medium', highImpact: false, delayMinutes: 10 };
  }
  return { impactLevel: 'Low', highImpact: false, delayMinutes: 0 };
}

function isRelevantNews(item, activeSymbols) {
  const lower = (item.title || '').toLowerCase();
  const bases = (activeSymbols || []).map(s => String(s).replace(/USDT$/i, '').toLowerCase()).filter(Boolean);
  if (bases.some(b => lower.includes(b))) return true;
  if (item.impactLevel === 'High') return true;
  return MEDIUM_IMPACT.some(k => lower.includes(k));
}

function decode(s) {
  return (s || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, '').trim();
}

function parseRss(xml, source) {
  const items = [];
  const blocks = xml.split(/<item[\s>]/).slice(1);
  for (const b of blocks) {
    const title = decode((b.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const link = decode((b.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
    const date = decode((b.match(/<pubDate>([\s\S]*?)<\/pubDate>/) || [])[1]);
    if (!title) continue;
    const cls = classifyImpact(title);
    items.push({
      id: (link || title).slice(0, 180),
      title, link, source,
      publishedAt: date ? new Date(date).toISOString() : new Date().toISOString(),
      highImpact: cls.highImpact,
      impactLevel: cls.impactLevel,
      delayMinutes: cls.delayMinutes,
      simpleDesc: 'Crypto market news from ' + source + '. ' +
        (cls.highImpact ? 'Expect higher volatility and spread spikes.' : 'Standard market update.')
    });
  }
  return items;
}

async function fetchNews(maxAgeMinutes = 90) {
  const cutoff = Date.now() - maxAgeMinutes * 60000;
  const all = [];
  for (const feed of FEEDS) {
    try {
      const r = await fetch(feed.url, { headers: { 'User-Agent': 'ict-signal-bot' } });
      if (!r.ok) continue;
      const xml = await r.text();
      all.push(...parseRss(xml, feed.source));
    } catch (e) {
      console.error('News feed failed:', feed.source, e.message);
    }
  }
  const seen = new Set();
  return all
    .filter(i => new Date(i.publishedAt).getTime() >= cutoff)
    .filter(i => (seen.has(i.id) ? false : seen.add(i.id)))
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
}

module.exports = { fetchNews, parseRss, classifyImpact, isRelevantNews, HIGH_IMPACT, MEDIUM_IMPACT };
