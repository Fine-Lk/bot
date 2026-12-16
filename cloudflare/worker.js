/* 24/7 Free Cloud Runner for ICT Signal Bot (Cloudflare Workers Cron).
   Runs every 5 minutes even when your browser is closed and PC is off.
   Required secret (wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON):
     FIREBASE_SERVICE_ACCOUNT_JSON  (service account JSON for project botfire-a4710) */
const { runOnce } = require('../bot/run-signal');

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runOnce(env).catch((e) => {
        console.error('Scheduled runOnce failed:', e && e.stack ? e.stack : e);
      })
    );
  },

  async fetch(request, env) {
    return new Response(
      JSON.stringify({
        ok: true,
        service: 'ict-signal-bot-worker',
        note: 'Runs automatically on Cloudflare Cron every 5 minutes (24/7).'
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  }
};
