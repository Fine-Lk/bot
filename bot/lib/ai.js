/* Optional AI second-opinion layer.
   Providers (owner chooses; keys ONLY from secrets/env, never code):
   - "gemini"    Google AI Studio key  -> generativelanguage.googleapis.com
   - "anthropic" Anthropic-compatible baseURL (e.g. the owner's provider
                 config) with x-api-key
   - "openai"    OpenAI-compatible baseURL with Bearer key
   The AI can only APPROVE or VETO a setup the ICT engine already scored
   >= threshold. It can never invent an entry, move a stop, or override
   risk rules. If AI is off or fails, the engine decision stands. */

function prompt(result, headlines, aiLessons) {
  const learnedBlock = aiLessons && aiLessons.lessons && aiLessons.lessons.length
    ? '\nSelf-trained rules from past virtual trades (apply strictly):\n' +
      aiLessons.lessons.map(l => '- ' + l).join('\n')
    : '';
  return [
    'You are a risk reviewer for an ICT (Inner Circle Trader) scalp/day signal bot.',
    'The deterministic engine follows the ICT Trading Complete Book (Liquidity Sweep -> MSS -> Displacement -> FVG/OB/Breaker -> OTE, Kill Zones, avoid NY Lunch 12:00-13:30 ET).',
    'Decide APPROVE or VETO only.',
    'Veto if: news risk is high, confirmations contradict each other, or the',
    'setup is counter-trend without exceptional manipulation evidence.',
    'Reply with ONLY JSON: {"decision":"APPROVE"|"VETO","confidence":0-100,"reason":"short"}',
    learnedBlock,
    '',
    JSON.stringify({
      symbol: result.symbol, direction: result.direction, score: result.score,
      grade: result.grade, entry: result.entry, stopLoss: result.stopLoss,
      takeProfits: result.takeProfits, rr: result.rr, leverage: result.leverage,
      manipulation: result.manipulation, bias: result.bias,
      killZone: result.killZone.active,
      confirmations: result.confirmations, missing: result.missing,
      warnings: result.warnings
    }),
    '',
    'Recent headlines: ' + (headlines && headlines.length
      ? headlines.slice(0, 8).map(h => '- ' + h.title).join('\n') : 'none')
  ].join('\n');
}

function parseDecision(text, model) {
  const m = (text || '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (j.decision !== 'APPROVE' && j.decision !== 'VETO') return null;
    return {
      decision: j.decision,
      confidence: Math.max(0, Math.min(100, +j.confidence || 0)),
      reason: String(j.reason || '').slice(0, 240),
      model
    };
  } catch (e) { return null; }
}

async function callGemini(config, text) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(config.model) + ':generateContent?key=' +
    encodeURIComponent(config.apiKey);
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text }] }] })
  });
  if (!r.ok) throw new Error('Gemini HTTP ' + r.status);
  const j = await r.json();
  return (((j.candidates || [])[0] || {}).content || {}).parts
    ? j.candidates[0].content.parts.map(p => p.text || '').join('')
    : '';
}

async function callAnthropic(config, text) {
  const base = (config.baseURL || 'https://api.anthropic.com/v1').replace(/\/$/, '');
  const r = await fetch(base + '/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: config.model, max_tokens: 300,
      messages: [{ role: 'user', content: text }]
    })
  });
  if (!r.ok) throw new Error('Anthropic-compatible HTTP ' + r.status);
  const j = await r.json();
  return (j.content || []).map(c => c.text || '').join('');
}

async function callOpenAi(config, text) {
  const base = (config.baseURL || 'https://api.openai.com/v1').replace(/\/$/, '');
  const r = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + config.apiKey
    },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: 'user', content: text }]
    })
  });
  if (!r.ok) throw new Error('OpenAI-compatible HTTP ' + r.status);
  const j = await r.json();
  return (((j.choices || [])[0] || {}).message || {}).content || '';
}

async function callProvider(config, text) {
  if (!config || !config.apiKey || !config.model || !config.provider) return null;
  if (config.provider === 'gemini') return callGemini(config, text);
  if (config.provider === 'anthropic') return callAnthropic(config, text);
  if (config.provider === 'openai') return callOpenAi(config, text);
  return null;
}

/* config: {provider, model, apiKey, baseURL} — from env/secrets. */
async function review(result, headlines, config, aiLessons) {
  if (!config || !config.apiKey || !config.model || !config.provider) return null;
  try {
    const out = await callProvider(config, prompt(result, headlines, aiLessons));
    return out != null ? parseDecision(out, config.model) : null;
  } catch (e) {
    console.error('AI review failed (engine decision stands):', e.message);
    return null;
  }
}

/* Import the model list after a key is entered (dashboard + runner). */
async function listModels(config) {
  if (config.provider === 'gemini') {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' +
      encodeURIComponent(config.apiKey));
    if (!r.ok) throw new Error('Gemini models HTTP ' + r.status);
    const j = await r.json();
    return (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''));
  }
  const base = (config.baseURL || '').replace(/\/$/, '');
  if (!base) throw new Error('baseURL required for model import');
  const headers = config.provider === 'anthropic'
    ? { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: 'Bearer ' + config.apiKey };
  const r = await fetch(base + '/models', { headers });
  if (!r.ok) throw new Error('Models HTTP ' + r.status);
  const j = await r.json();
  return (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
}

function configFromEnv(env) {
  env = env || {};
  if (env.GEMINI_API_KEY) {
    return { provider: 'gemini', apiKey: env.GEMINI_API_KEY, model: env.AI_MODEL || 'gemini-2.0-flash' };
  }
  if (env.AI_API_KEY && env.AI_PROVIDER) {
    return {
      provider: env.AI_PROVIDER, apiKey: env.AI_API_KEY,
      model: env.AI_MODEL || '', baseURL: env.AI_BASE_URL || ''
    };
  }
  return null;
}

/* Settings entered inside the website (Firestore settings/ai, written by
   the dashboard, read only by the runner via service account). */
function configFromSettings(settings) {
  if (!settings || !settings.apiKey || !settings.model || !settings.provider) return null;
  return {
    provider: settings.provider, apiKey: settings.apiKey,
    model: settings.model, baseURL: settings.baseURL || ''
  };
}

async function summarizeNews(item, config) {
  if (!config || !config.apiKey || !config.model) return null;
  const ask = [
    'Analyze this crypto news headline for a USDT.P futures trader.',
    'Reply ONLY JSON: {"impact":"High"|"Medium"|"Low","simpleDesc":"1-2 simple English sentences explaining market effect"}',
    'Headline: ' + item.title,
    'Source: ' + (item.source || '')
  ].join('\n');
  try {
    const raw = await callProvider(config, ask);
    const m = (raw || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const valid = ['High', 'Medium', 'Low'];
    const impact = valid.includes(j.impact) ? j.impact : item.impactLevel;
    return {
      impactLevel: impact,
      highImpact: impact === 'High',
      delayMinutes: impact === 'High' ? 30 : (impact === 'Medium' ? 10 : 0),
      simpleDesc: String(j.simpleDesc || item.simpleDesc || '').slice(0, 260)
    };
  } catch (e) {
    return null;
  }
}

/* Analyze closed virtual trades with the configured AI model so future reviews learn from real wins/losses. */
async function trainFromHistory(stats, closedTrades, config) {
  if (!config || !config.apiKey || !config.model || !config.provider) return null;
  if (!closedTrades || !closedTrades.length) return null;
  const sample = closedTrades.slice(-20).map(t => ({
    symbol: t.symbol, direction: t.direction, result: t.result,
    r: t.rMultiple, levPnl: t.leveragedPnlPercent, score: t.score,
    grade: t.grade, manipulation: t.manipulation, killZone: t.killZone
  }));
  const ask = [
    'You are training an ICT Crypto Perpetuals bot using its closed virtual trade history.',
    'Review the wins and losses below against ICT rules (Liquidity Sweep, MSS, Displacement, FVG/OB/Breaker, Kill Zones, NY Lunch dead hours).',
    'Reply ONLY JSON: {"lessons":["rule 1","rule 2","rule 3"],"focusRule":"1 short sentence of highest-priority rule"}',
    'Stats: ' + JSON.stringify(stats),
    'Recent closed trades: ' + JSON.stringify(sample)
  ].join('\n');
  try {
    const raw = await callProvider(config, ask);
    const m = (raw || '').match(/\{[\s\S]*\}/);
    if (!m) return null;
    const j = JSON.parse(m[0]);
    const lessons = Array.isArray(j.lessons) ? j.lessons.slice(0, 4).map(x => String(x).slice(0, 160)).filter(Boolean) : [];
    const focusRule = String(j.focusRule || lessons[0] || '').slice(0, 200);
    if (!lessons.length && !focusRule) return null;
    return {
      lessons,
      focusRule,
      model: config.model,
      trainedTrades: closedTrades.length,
      trainedAt: new Date().toISOString()
    };
  } catch (e) {
    console.error('AI self-training failed:', e.message);
    return null;
  }
}

module.exports = { review, summarizeNews, trainFromHistory, listModels, parseDecision, configFromEnv, configFromSettings };
