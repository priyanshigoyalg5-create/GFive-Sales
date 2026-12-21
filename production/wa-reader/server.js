// GFive Production WhatsApp Reader - standalone (own folder, own WhatsApp session, port 3100, only this computer).
// Reads the Production WhatsApp group and sends challans / receive memos / job cards to the GFive Job Work app inbox.
'use strict';
const express = require('express'), fs = require('fs'), path = require('path'), QR = require('qrcode');
const { Client, LocalAuth } = process.env.FAKE_WA ? require('./fake-wa.js') : require('whatsapp-web.js');
const ROOT = __dirname, PORT = Number(process.env.PORT || 3100);
fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
const LOGF = path.join(ROOT, 'data', 'log.txt');
const log = m => { const l = new Date().toLocaleString() + '  ' + m; console.log(l); try { fs.appendFileSync(LOGF, l + '\n'); } catch (e) {} };
const app = express(); app.use(express.json({ limit: '200kb' })); app.use(express.static(path.join(ROOT, 'public')));
const wa = { state: 'starting', note: '', qr: null, me: '' };
const CH = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe')].find(f => { try { return fs.existsSync(f); } catch (e) { return false; } });
let client = null, PRD = null;
function start() {
  client = new Client({ authStrategy: new LocalAuth({ clientId: 'gfive-production', dataPath: path.join(ROOT, 'wa_session') }), authTimeoutMs: 300000, takeoverOnConflict: true, deviceName: 'GFive Production Reader',
    puppeteer: { headless: true, executablePath: CH, protocolTimeout: 300000, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] } });
  client.on('qr', async q => { wa.state = 'qr'; wa.note = 'QR scan karein'; wa.qr = await QR.toDataURL(q, { width: 300, margin: 3 }); });
  client.on('authenticated', () => { wa.state = 'authenticated'; wa.qr = null; wa.note = 'Chats load ho rahe hain...'; });
  client.on('loading_screen', p => { wa.state = 'loading'; wa.note = (p || 0) + '%'; });
  client.on('ready', () => { wa.state = 'ready'; wa.qr = null; wa.note = ''; try { wa.me = client.info && client.info.wid ? client.info.wid.user : ''; } catch (e) {} log('WhatsApp ready ' + wa.me); });
  client.on('auth_failure', m => { wa.state = 'auth_failure'; wa.note = String(m || ''); log('Auth failed: ' + m); });
  client.on('disconnected', r => { wa.state = 'disconnected'; wa.note = String(r || ''); log('Disconnected: ' + r); setTimeout(() => { try { client.destroy(); } catch (e) {} start(); }, 15000); });
  client.on('message_create', m => { try { if (PRD) PRD.onMsg(m); } catch (e) {} });
  client.initialize().catch(e => { wa.state = 'error'; wa.note = String(e.message || e); log('Start failed: ' + (e.message || e)); });
}
PRD = require('./reader.js')({ app, ROOT, log, getClient: () => client, waState: () => wa.state });
app.get('/api/wa', (q, r) => r.json(wa));
app.post('/api/wa/logout', async (q, r) => { try { await client.logout(); } catch (e) {} r.json({ ok: 1 }); });
// only this computer can open the page (the service account and AI key are set here)
app.listen(PORT, '127.0.0.1', () => { log('GFive Production Reader: http://localhost:' + PORT); if (process.platform === 'win32' && !process.env.NO_OPEN) require('child_process').exec('start "" http://localhost:' + PORT); });
start();
