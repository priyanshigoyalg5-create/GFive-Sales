// GFive Production WhatsApp Reader - standalone (own folder, own WhatsApp session, port 3100, only this computer).
// Reads the Production WhatsApp group and sends challans / receive memos / job cards to the GFive Job Work app inbox.
'use strict';
const express = require('express'), fs = require('fs'), path = require('path'), QR = require('qrcode');
const { Client, LocalAuth, MessageMedia } = process.env.FAKE_WA ? require('./fake-wa.js') : require('whatsapp-web.js');
const ROOT = __dirname, PORT = Number(process.env.PORT || 3100);
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
const LOGF = path.join(ROOT, 'data', 'log.txt');
const log = m => { const l = new Date().toLocaleString() + '  ' + m; console.log(l); try { fs.appendFileSync(LOGF, l + '\n'); } catch (e) {} };
const app = express(); app.use(express.json({ limit: '200kb' })); app.use(express.static(path.join(ROOT, 'public')));
const wa = { state: 'starting', note: '', qr: null, me: '' };
const CH = process.env.CHROME_PATH || ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')].find(f => { try { return fs.existsSync(f); } catch (e) { return false; } });
let client = null, PRD = null, since = Date.now(), starting = false;
const WA_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// a Chrome that was killed (restart / power cut) leaves lock files behind - then WhatsApp hangs at "starting"
function clearLocks() { const d = path.join(ROOT, 'wa_session', 'session-gfive-production'); for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort']) { try { fs.unlinkSync(path.join(d, f)); } catch (e) {} } }
const setSt = (st, note) => { if (wa.state !== st) since = Date.now(); wa.state = st; if (note !== undefined) wa.note = note; };
async function restart(why) { log('WhatsApp restart: ' + why); setSt('restarting', why); try { if (client) await Promise.race([client.destroy(), new Promise(z => setTimeout(z, 15000))]); } catch (e) {} client = null; setTimeout(start, 3000); }
function start() {
  if (starting) return; starting = true; setTimeout(() => { starting = false; }, 5000);
  clearLocks(); setSt('starting', 'Browser shuru ho raha hai...'); wa.qr = null;
  client = new Client({ authStrategy: new LocalAuth({ clientId: 'gfive-production', dataPath: path.join(ROOT, 'wa_session') }), authTimeoutMs: 300000, qrMaxRetries: 0, takeoverOnConflict: true, takeoverTimeoutMs: 10000, deviceName: 'GFive Production Reader', userAgent: WA_UA,
    puppeteer: { headless: true, executablePath: CH, protocolTimeout: 300000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-blink-features=AutomationControlled'] } });
  client.on('qr', async q => { setSt('qr'); wa.note = 'QR scan karein'; wa.qr = await QR.toDataURL(q, { width: 300, margin: 3 }); });
  client.on('authenticated', () => { setSt('authenticated'); wa.qr = null; wa.note = 'Chats load ho rahe hain...'; });
  client.on('loading_screen', p => { setSt('loading'); wa.note = (p || 0) + '%'; });
  client.on('ready', () => { setSt('ready'); wa.qr = null; wa.note = ''; try { wa.me = client.info && client.info.wid ? client.info.wid.user : ''; } catch (e) {} log('WhatsApp ready ' + wa.me); });
  client.on('auth_failure', m => { setSt('auth_failure'); wa.note = String(m || ''); log('Auth failed: ' + m); });
  client.on('disconnected', r => { setSt('disconnected', String(r || '')); log('Disconnected: ' + r); setTimeout(() => restart('disconnected ' + r), 10000); });
  client.on('message_create', m => { try { if (PRD) PRD.onMsg(m); } catch (e) {} });
  client.initialize().catch(e => { setSt('error', String(e.message || e)); log('Start failed: ' + (e.message || e)); setTimeout(() => restart('start failed'), 30000); });
}
PRD = require('./reader.js')({ app, ROOT, log, getClient: () => client, waState: () => wa.state });
// karigar-wise due challan PDF -> karigar WhatsApp groups (daily + button)
try { require('./due.js')({ app, ROOT, log, getClient: () => client, waState: () => wa.state, fsGet: PRD.fsGet, saReady: PRD.saReady, MessageMedia, chromePath: CH }); } catch (e) { log('Due report not loaded: ' + e.message); }
// watchdog: stuck in starting / authenticated / loading for 3 minutes -> check, else restart
setInterval(async () => {
  try {
    if (!client || wa.state === 'ready' || wa.state === 'qr' || wa.state === 'restarting') return;
    let st = ''; try { st = await Promise.race([client.getState(), new Promise(z => setTimeout(() => z(''), 10000))]); } catch (e) {}
    if (st === 'CONNECTED') { setSt('ready', ''); wa.qr = null; try { wa.me = client.info && client.info.wid ? client.info.wid.user : ''; } catch (e) {} log('WhatsApp ready (state check)'); return; }
    if (Date.now() - since > 180000) restart('3 minute se "' + wa.state + '" par atka tha');
  } catch (e) {}
}, 30000);
app.get('/api/wa', (q, r) => { let logTail = ''; try { logTail = fs.readFileSync(LOGF, 'utf8').split('\n').filter(Boolean).slice(-8).join('\n'); } catch (e) {} r.json(Object.assign({}, wa, { secs: Math.round((Date.now() - since) / 1000), log: logTail })); });
app.post('/api/wa/restart', (q, r) => { restart('button'); r.json({ ok: 1 }); });
app.post('/api/wa/logout', async (q, r) => { try { await client.logout(); } catch (e) {} r.json({ ok: 1 }); });
// only this computer can open the page (the service account and AI key are set here)
const srv = app.listen(PORT, '127.0.0.1', () => { log('GFive Production Reader: http://localhost:' + PORT); if (process.platform === 'win32' && !process.env.NO_OPEN) require('child_process').exec('start "" http://localhost:' + PORT); });
srv.on('error', e => { if (e.code === 'EADDRINUSE') { console.log('Reader pehle se chal raha hai (port ' + PORT + '). Ye window band kar dein - http://localhost:' + PORT); setTimeout(() => process.exit(0), 600000); } else { log('Server error: ' + e.message); process.exit(1); } });
srv.on('listening', start);
