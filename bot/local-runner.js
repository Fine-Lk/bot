/* PC mode (optional, no GitHub): run the bot on your own computer.
   Reads secrets from environment variables or bot/.env (never commit .env).
   Usage: node bot/local-runner.js   (or double-click start-bot.bat) */
const fs = require('fs');
const path = require('path');
const { runOnce } = require('./run-signal');

try {
  const envFile = path.join(__dirname, '.env');
  if (fs.existsSync(envFile)) {
    for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '');
    }
  }
} catch (e) { console.error('.env read failed:', e.message); }

const EVERY_MINUTES = +(process.env.RUN_EVERY_MINUTES || 5);
let running = false;
async function cycle() {
  if (running) return;
  running = true;
  try { await runOnce(process.env); }
  catch (e) { console.error('Cycle failed:', e.message); }
  running = false;
}
console.log('ICT Signal Bot PC mode — scanning every ' + EVERY_MINUTES +
  ' minutes. Keep this window open. Ctrl+C to stop.');
cycle();
setInterval(cycle, EVERY_MINUTES * 60000);
