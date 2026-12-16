/* State + settings storage, three runtimes, one interface:
   - Firestore (service account) — PC mode / GitHub mode; Telegram groups
     added inside the dashboard live in settings/telegram.
   - Local JSON file — PC mode without Firebase admin; groups from
     bot/settings.json or TELEGRAM_CHAT_ID env.
   - Cloudflare KV — free cloud mode without GitHub.
   State: { trades: [], seenNews: [], newsPauseUntil: null, lastReportDay: '' } */
const EMPTY = () => ({ trades: [], seenNews: [], newsPauseUntil: null, lastReportDay: '', dailySignals: { date: '', count: 0 } });

function envDestinations(env) {
  const ids = (env.TELEGRAM_CHAT_IDS || env.TELEGRAM_CHAT_ID || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  return ids.map(chatId => ({
    chatId, name: chatId, enabled: true, signals: true, news: true, updates: true
  }));
}

function firestoreStore(env) {
  const { FirestoreRest } = require('./firestore-rest');
  const db = new FirestoreRest(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  return {
    kind: 'firestore',
    async loadState() {
      const doc = await db.getDoc('botState', 'main');
      return doc ? Object.assign(EMPTY(), doc) : EMPTY();
    },
    async saveState(state) { await db.setDoc('botState', 'main', state); },
    async loadDestinations() {
      try {
        const doc = await db.getDoc('settings', 'telegram');
        const groups = doc ? (doc.groups || []) : [];
        const active = groups.filter(g => g && g.chatId && g.enabled !== false);
        return active.length ? active : envDestinations(env);
      } catch (e) {
        console.error('Loading Telegram groups failed:', e.message);
        return envDestinations(env);
      }
    },
    async clearTestRequests() {
      try {
        const doc = await db.getDoc('settings', 'telegram');
        if (!doc) return [];
        const groups = doc.groups || [];
        const tests = groups.filter(g => g.testRequested && g.chatId);
        if (tests.length) {
          await db.setDoc('settings', 'telegram',
            { groups: groups.map(g => ({ ...g, testRequested: false })) });
        }
        return tests;
      } catch (e) { return []; }
    },
    async loadAiConfig() {
      try { return await db.getDoc('settings', 'ai'); } catch (e) { return null; }
    },
    async loadTelegramToken() {
      try {
        const doc = await db.getDoc('settings', 'telegramSecret');
        return doc && doc.token ? doc.token : null;
      } catch (e) { return null; }
    },
    async saveSignal(doc) { await db.addDoc('signals', doc); },
    async loadEntrySignals() {
      try {
        const docs = await db.listDocs('entrySignals', 300);
        return docs.map(decodeDoc).filter(Boolean);
      } catch (e) { return []; }
    },
    async saveEntrySignal(item) {
      if (!item || !item.id) return;
      await db.setDoc('entrySignals', item.id, item);
    },
    async loadPreWatches() {
      try {
        const docs = await db.listDocs('preWatches', 100);
        return docs.map(decodeDoc).filter(Boolean);
      } catch (e) { return []; }
    },
    async deletePreWatch(id) {
      if (!id) return;
      await db.deleteDoc('preWatches', id).catch(() => {});
    },
    async saveNews(item) {
      await db.setDoc('news', item.id.replace(/\//g, '_').slice(0, 200), item);
    },
    async saveLearning(s) {
      await db.setDoc('learningStats', 'latest',
        { ...s, updatedAt: new Date().toISOString() });
    },
    async measureStorage() {
      const cols = ['signals', 'entrySignals', 'preWatches', 'news', 'botState', 'settings', 'learningStats', 'storageStats', 'liveSync'];
      const breakdown = [];
      let totalBytes = 0;
      let totalDocs = 0;
      for (const c of cols) {
        const docs = await db.listDocs(c, 300).catch(() => []);
        let colBytes = 0;
        for (const d of docs) {
          colBytes += Buffer.byteLength(JSON.stringify(d.fields || {}), 'utf8') + 128;
        }
        totalBytes += colBytes;
        totalDocs += docs.length;
        breakdown.push({ collection: c, docs: docs.length, bytes: colBytes, kb: +(colBytes / 1024).toFixed(2) });
      }
      const quotaMB = 1024;
      const usedMB = +(totalBytes / (1024 * 1024)).toFixed(4);
      const remainingMB = +Math.max(0, quotaMB - usedMB).toFixed(4);
      return {
        quotaMB, usedBytes: totalBytes, usedMB, remainingMB, totalDocs,
        lowAlert: remainingMB < 100, breakdown, updatedAt: new Date().toISOString()
      };
    },
    async saveStorage(st) {
      await db.setDoc('storageStats', 'latest', st);
    }
  };
}

function localStore(env) {
  const fs = require('fs');
  const path = require('path');
  const stateFile = path.join(__dirname, '..', 'state.json');
  const settingsFile = path.join(__dirname, '..', 'settings.json');
  return {
    kind: 'local-file',
    async loadState() {
      try { return Object.assign(EMPTY(), JSON.parse(fs.readFileSync(stateFile, 'utf8'))); }
      catch (e) { return EMPTY(); }
    },
    async saveState(state) { fs.writeFileSync(stateFile, JSON.stringify(state, null, 2)); },
    async loadDestinations() {
      try {
        const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        if (s.telegramGroups && s.telegramGroups.length) return s.telegramGroups;
      } catch (e) { /* fall through to env */ }
      return envDestinations(env);
    },
    async clearTestRequests() { return []; },
    async loadAiConfig() {
      try {
        const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        return s.ai || null;
      } catch (e) { return null; }
    },
    async loadTelegramToken() {
      try {
        const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        return s.telegramToken || null;
      } catch (e) { return null; }
    },
    async saveSignal() {},
    async loadEntrySignals() { return []; },
    async saveEntrySignal() {},
    async loadPreWatches() { return []; },
    async deletePreWatch() {},
    async saveNews() {},
    async saveLearning() {},
    async measureStorage() { return null; },
    async saveStorage() {}
  };
}

function kvStore(env, kv) {
  return {
    kind: 'cloudflare-kv',
    async loadState() {
      const raw = await kv.get('state');
      return raw ? Object.assign(EMPTY(), JSON.parse(raw)) : EMPTY();
    },
    async saveState(state) { await kv.put('state', JSON.stringify(state)); },
    async loadDestinations() {
      const raw = await kv.get('telegramGroups');
      if (raw) {
        try { const g = JSON.parse(raw); if (g.length) return g; } catch (e) {}
      }
      return envDestinations(env);
    },
    async clearTestRequests() { return []; },
    async loadAiConfig() {
      const raw = await kv.get('aiConfig');
      try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
    },
    async loadTelegramToken() { return kv.get('telegramToken'); },
    async saveSignal() {},
    async loadEntrySignals() { return []; },
    async saveEntrySignal() {},
    async loadPreWatches() { return []; },
    async deletePreWatch() {},
    async saveNews() {},
    async saveLearning(s) { await kv.put('learningStats', JSON.stringify(s)); },
    async measureStorage() { return null; },
    async saveStorage() {}
  };
}

function createStore(env, kv) {
  if (kv) return kvStore(env, kv);
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try { return firestoreStore(env); }
    catch (e) { console.error('Firestore store failed, using local file:', e.message); }
  }
  return localStore(env);
}

module.exports = { createStore, envDestinations, EMPTY };
