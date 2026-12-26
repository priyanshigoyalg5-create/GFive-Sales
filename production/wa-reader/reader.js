// reader.js - GFive Production WhatsApp Reader (standalone tool, own folder - has nothing to do with Ledger Sender)
// Reads the PRODUCTION WhatsApp group(s): photos of jobber issue challans, receive memos and job cards (TNA cards),
// and short text messages ("2477 SD11613 50 pc Jamal ko diya"). Each one is read by AI (Gemini or Claude) and put
// into the GFive Job Work app inbox (Firestore collection jw_wa_inbox). NOTHING is entered automatically:
// in the app, "WhatsApp inbox" checks every item against the existing Issue / Receive / TNA entries and shows only
// what is missing; staff tick and save. Re-sending the same photo never makes a second entry.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const PROMPT = 'You read the PRODUCTION WhatsApp group of a salwar suit factory in India (GFive, Kolkata). The input is a photo of a paper, or a short text message (Hindi / Hinglish / English). ' +
  'Return ONLY a JSON object with a key "type" and the fields for that type. ' +
  'type "issue" = goods SENT to a karigar / jobber / dyer (JOBBER ISSUE challan, Bill of Supply, handwritten issue challan, or a message like "2477 SD11613 50 pc Jamal ko diya"): challan (number), date, karigar (jobber name as written), process (work type such as Dyeing, Hand work, Katha, Computer, Stitching), design (if ONE design number is written for the whole challan, e.g. at the top or in a heading), items (array, one per goods line: design (copy the challan design here if the line has none), item (what is written on the line, e.g. Top Pure Organza, Dupatta, Bottom crepe), colour, qty (pieces), mtr (metres if the line is in metres), unit (Pcs or Mtr), topFab, topMtr, dupFab, dupMtr (F numbers like F158 and metres per piece), rate (job rate per piece)). Dyer challans often list Top / Dupatta / Bottom fabric lines, sometimes with only the fabric name and no design or F number - keep each line with its fabric name in item. ' +
  'type "receive" = goods RECEIVED BACK from a karigar (JOBBER RECEIVE memo, receipt, or a message like "2477 se 30 pc aaya"): rcvNo (receive memo number), date, karigar, challan (the ISSUE challan number, if one number is written for the whole memo), items (array: challan (the ISSUE challan number the goods came against, "Chl No (I)"), design, item (fabric / goods name as written, e.g. Pure Organza, Crepe, Top, Dupatta), colour, qty (pieces received), mtr (metres if in metres)). Dyer memos often have no design or F number, only the fabric name - keep the fabric name in item. ' +
  'type "jobcard" = a hand-filled printed JOB CARD (TNA card) with DATE, S. NO (job card such as PRD/27), DESIGN NO, QTY, COLORS, FABRIC, SIZE CUT, CUTTING, DYING and WORK blocks: jobCard (S. NO as written), kind (PRD / SMP / SBS if written), date, design, qty, colours (array of {code, qty}), topFab, dupFab, botFab, topMtr, dupMtr, botMtr, stages (array in card order, one per DYING block and per WORK block that has a challan or a name: {type: "dyeing" or "work", work (e.g. Hand), karigar (DYER or KAARIGAR name), challan, issueDate, qtyOut (ditto marks = same number as before), received (array of {date, qty}: for DYING the CH REC DATE with QTY RCD; for WORK only the filled CH RC DATE table rows)}). ' +
  'type "inward" = a vendor BILL / tax invoice / challan for FABRIC PURCHASE (goods coming IN from a seller / mill / trader), or our handwritten "FABRIC / SUIT PC STOCK" inward card: date, bill (bill / invoice / challan number), po, vendor (seller name from the header), gstin (seller GSTIN), item, qty, unit ("Mtr" or "Pcs"), rate, courier, fabNo / fabDup / fabBot (our F numbers like F1323 if written by hand), rac (RAC number), partyDno, partyDup, partyBot (vendor design numbers), dupRate, botRate, dupQty, botQty, items (array, one per goods line: partyDno, desc, colour, fabNo, pcs, cut, mtr, rate, amount; leave out freight, packing, tax and total lines), total (bill total amount). ' +
  'type "other" = anything else (greetings, design photos, chat, questions): return {"type":"other"}. ' +
  'Rules: dates as YYYY-MM-DD (Indian dates are day/month/year, 7/12/26 = 2026-12-07); design numbers are letters then digits without spaces (SD 11613 -> SD11613, RZ-319 -> RZ319); numbers as digits only; omit anything unreadable; never guess. ' +
  'Some rates are written in a letter code (A=1 B=2 C=3 D=4 E=5 F=6 G=7 H=8 I=9 O=0, HIE = 895): return such a rate as the letters, exactly as written.';

module.exports = function init(ctx) {
  const { app, ROOT, log, getClient, waState, adminLocked = () => false, denyAdmin = r => r.status(403).json({ m: 'Locked' }), aiKeyFallback = () => ({}) } = ctx;
  const DIR = path.join(ROOT, 'data', 'production');
  fs.mkdirSync(DIR, { recursive: true });
  const CF = path.join(DIR, 'config.json'), LF = path.join(DIR, 'log.json');
  let C = { enabled: false, groups: '', groupIds: [], projectId: 'textile-samples', sa: null, apiKey: '', model: '', readText: true, minTextLen: 6 };
  const os = require('os'), EK = crypto.scryptSync(os.hostname() + '|' + os.userInfo().username + '|gfive-prd', 'gfive-wa-reader', 32);
  const enc = t => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', EK, iv), d = Buffer.concat([c.update(t, 'utf8'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'); };
  const dec = t => { if (!String(t).startsWith('v1:')) return t; const b = Buffer.from(t.slice(3), 'base64'), d = crypto.createDecipheriv('aes-256-gcm', EK, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
  try { C = Object.assign(C, JSON.parse(dec(fs.readFileSync(CF, 'utf8')))); } catch (e) {}
  let L = { seen: [], items: [], sent: 0, errs: 0, last: '' };
  try { L = Object.assign(L, JSON.parse(fs.readFileSync(LF, 'utf8'))); } catch (e) {}
  const seen = new Set(L.seen || []);
  const saveC = () => fs.writeFileSync(CF, enc(JSON.stringify(C)));
  const saveL = () => { L.seen = [...seen].slice(-4000); L.items = (L.items || []).slice(0, 200); fs.writeFileSync(LF, JSON.stringify(L)); };
  const nn = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const groupList = () => String(C.groups || '').split(/[,;\n]/).map(nn).filter(Boolean);
  const isProdGroup = (name, id) => { if (id && (C.groupIds || []).includes(id)) return true; const n = nn(name); return !!n && groupList().some(g => n === g || n.includes(g)); };

  // ---------- Google access token from the GFive (textile-samples) service account ----------
  let tok = '', tokExp = 0;
  const b64u = b => Buffer.from(b).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  async function accessToken() {
    if (!C.sa || !C.sa.client_email || !C.sa.private_key) throw new Error('GFive service account JSON missing');
    if (tok && Date.now() < tokExp - 60000) return tok;
    const now = Math.floor(Date.now() / 1000);
    const hdr = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const clm = b64u(JSON.stringify({ iss: C.sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const sig = b64u(crypto.createSign('RSA-SHA256').update(hdr + '.' + clm).sign(C.sa.private_key));
    const res = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + hdr + '.' + clm + '.' + sig });
    const j = await res.json();
    if (!res.ok || !j.access_token) throw new Error(j.error_description || j.error || 'OAuth failed');
    tok = j.access_token; tokExp = Date.now() + (j.expires_in || 3600) * 1000; return tok;
  }
  const fv = v => v === null || v === undefined ? { nullValue: null } : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'number' ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) };
  async function putInbox(id, doc, col) {
    const pid = C.projectId || (C.sa && C.sa.project_id) || 'textile-samples';
    const fields = {}; Object.entries(doc).forEach(([k, v]) => { if (v !== undefined && v !== '') fields[k] = fv(v); });
    const url = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(pid) + '/databases/(default)/documents/' + (col || 'jw_wa_inbox') + '?documentId=' + encodeURIComponent(id);
    const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
    if (r.status === 409) return 'dup';          // same message already in the inbox
    if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error((j.error && j.error.message) || ('Firestore ' + r.status)); }
    return 'ok';
  }

  // read a whole collection (only the fields asked for) - used by the due report
  const unv = v => v == null ? null : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue : 'booleanValue' in v ? v.booleanValue : 'timestampValue' in v ? v.timestampValue : 'nullValue' in v ? null : 'mapValue' in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, unv(x)])) : 'arrayValue' in v ? (v.arrayValue.values || []).map(unv) : null;
  async function fsGet(col, fields) {
    const pid = C.projectId || (C.sa && C.sa.project_id) || 'textile-samples', out = []; let pt = '';
    for (let i = 0; i < 60; i++) {
      const u = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(pid) + '/databases/(default)/documents/' + col + '?pageSize=1000' + (fields || []).map(f => '&mask.fieldPaths=' + encodeURIComponent(f)).join('') + (pt ? '&pageToken=' + encodeURIComponent(pt) : '');
      const r = await fetch(u, { headers: { Authorization: 'Bearer ' + await accessToken() } }); const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j.error && j.error.message) || ('Firestore ' + r.status));
      (j.documents || []).forEach(d => { const o = { id: d.name.split('/').pop() }; Object.entries(d.fields || {}).forEach(([k, v]) => { o[k] = unv(v); }); out.push(o); });
      if (!j.nextPageToken) break; pt = j.nextPageToken;
    }
    return out;
  }

  // ---------- AI (image or text) ----------
  const key = () => { if (C.apiKey) return { k: C.apiKey, m: C.model }; const f = aiKeyFallback() || {}; return { k: f.apiKey || '', m: f.model || '' }; };
  const parseJson = t => { t = String(t || '').replace(/```json|```/g, '').trim(); try { return JSON.parse(t); } catch (e) { const a = t.indexOf('{'), b = t.lastIndexOf('}'); if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1)); throw new Error('AI answer not readable'); } };
  async function aiRead(text, media) {
    const { k, m } = key();
    if (!k) throw new Error('AI key missing (Production reader settings)');
    const user = (text ? 'Message text: ' + text + '\n' : '') + (media ? 'A photo is attached.' : 'There is no photo.');
    if (!/^sk-ant/i.test(k)) {   // Google keys: AIza... or the newer AQ.... ; Anthropic keys start with sk-ant
      const models = [...new Set([m && !/^claude/i.test(m) ? m : '', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-flash-latest'].filter(Boolean))];
      const parts = []; if (media) parts.push({ inline_data: { mime_type: media.mimetype || 'image/jpeg', data: media.data } }); parts.push({ text: PROMPT + '\n\n' + user });
      let last = '';
      for (const model of models) {
        for (let a = 0; a < 3; a++) {
          const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k }, body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseMimeType: 'application/json', temperature: 0 } }) });
          const j = await r.json().catch(() => ({}));
          if (r.ok) return parseJson(((((j.candidates || [])[0] || {}).content || {}).parts || []).map(x => x.text || '').join(''));
          last = (j.error && j.error.message) || ('Gemini ' + r.status);
          if (r.status === 404) break;
          if ((r.status === 429 || r.status >= 500) && a < 2) { await new Promise(z => setTimeout(z, 6000 * (a + 1))); continue; }
          throw new Error(last);
        }
      }
      throw new Error(last || 'No Gemini model');
    }
    const content = []; if (media) content.push({ type: /pdf/i.test(media.mimetype || '') ? 'document' : 'image', source: { type: 'base64', media_type: media.mimetype || 'image/jpeg', data: media.data } }); content.push({ type: 'text', text: user });
    for (let a = 0; a < 3; a++) {
      const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': k, 'anthropic-version': '2023-06-01' }, body: JSON.stringify({ model: m && /^claude/i.test(m) ? m : 'claude-haiku-5-5', max_tokens: 4000, temperature: 0, system: PROMPT, messages: [{ role: 'user', content }] }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return parseJson((j.content || []).map(x => x.text || '').join(''));
      if ((r.status === 429 || r.status >= 500) && a < 2) { await new Promise(z => setTimeout(z, 8000 * (a + 1))); continue; }
      throw new Error((j.error && j.error.message) || ('Claude ' + r.status));
    }
  }

  // ---------- one message ----------
  const Q = []; let pumping = false;
  async function handle(msg, gname) {
    const id = msg.id && msg.id._serialized; if (!id || seen.has(id)) return 'seen';
    const text = String(msg.body || '').trim(), media0 = msg.hasMedia && /image|document/i.test(msg.type || '');
    if (!media0 && (!C.readText || text.length < (C.minTextLen || 6) || !/\d/.test(text))) { seen.add(id); return 'skip'; }   // text without any number is never a challan
    let media = null;
    if (media0) { try { media = await msg.downloadMedia(); } catch (e) {} if (media && !/image|pdf/i.test(media.mimetype || '')) media = null; }
    if (!media && !text) { seen.add(id); return 'skip'; }
    const data = await aiRead(media0 ? (msg.caption || text) : text, media);
    seen.add(id);
    const type = String(data && data.type || 'other');
    let who = (msg._data && msg._data.notifyName) || '';
    if (!who) { try { const ct = await msg.getContact(); who = ct.pushname || ct.name || ct.number || ''; } catch (e) {} }
    if (!who) who = String(msg.author || msg.from || '').split('@')[0];
    const at = new Date((msg.timestamp || Date.now() / 1000) * 1000).toISOString();
    const row = { at, group: gname, who, type, text: text.slice(0, 200) };
    if (type === 'other') { row.res = 'not production'; L.items.unshift(row); saveL(); return 'other'; }
    const img = media && media.data && media.data.length < 750000 ? media.data : '';     // keep the photo for checking in the app (Firestore limit 1 MB)
    const docId = 'wa_' + crypto.createHash('sha1').update(id).digest('hex').slice(0, 24);
    // the photo goes in its own collection, so the app's inbox list stays small and fast on phones
    if (img) { try { await putInbox(docId, { img, mime: media.mimetype || 'image/jpeg', ts: Date.now() }, 'jw_wa_img'); } catch (e) { log('Photo save: ' + (e.message || e)); } }
    const res = await putInbox(docId, { msgId: id, at, group: gname, who, type, text: text.slice(0, 1500), data: JSON.stringify(data), hasImg: !!img, mime: img ? (media.mimetype || 'image/jpeg') : '', by: 'gfive-wa-reader', ts: Date.now() });
    row.res = res === 'dup' ? 'already in inbox' : 'sent to app'; if (res === 'ok') L.sent++;
    L.items.unshift(row); L.last = at; saveL(); return res;
  }
  async function pump() {
    if (pumping) return; pumping = true;
    try { while (Q.length) { const [m, g] = Q.shift(); try { await handle(m, g); } catch (e) { L.errs++; L.items.unshift({ at: new Date().toISOString(), group: g, type: 'error', res: String(e.message || e).slice(0, 160) }); saveL(); log('Production reader: ' + (e.message || e)); } await new Promise(z => setTimeout(z, 1500)); } }
    finally { pumping = false; }
  }
  async function onMsg(msg) {
    try {
      if (!C.enabled || !msg || msg.from === 'status@broadcast') return;
      const gid = msg.fromMe ? msg.to : msg.from; if (!/@g\.us$/.test(String(gid || ''))) return;
      let gname = ''; try { const ch = await msg.getChat(); gname = String(ch && ch.name || ''); } catch (e) {}
      if (!isProdGroup(gname, gid)) return;
      Q.push([msg, gname]); pump();
    } catch (e) {}
  }
  // catch up: read the last N days of the production group(s) (PC was off, or first start)
  async function catchUp(days) {
    const cl = getClient(); if (!cl || waState() !== 'ready') return 'WhatsApp is not connected yet';
    const since = Date.now() / 1000 - Math.max(1, Math.min(15, days || 2)) * 86400;
    const chats = (await cl.getChats()).filter(c => c.isGroup && isProdGroup(c.name, c.id && c.id._serialized));
    if (!chats.length) return 'Production group not found - check the group name';
    let n = 0;
    for (const ch of chats) { const ms = await ch.fetchMessages({ limit: 400 }); ms.filter(m => (m.timestamp || 0) >= since && !seen.has(m.id && m.id._serialized)).forEach(m => { Q.push([m, ch.name]); n++; }); }
    pump(); return n + ' messages queued from ' + chats.map(c => c.name).join(', ');
  }

  // ---------- APIs ----------
  const pub = () => ({ enabled: C.enabled, groups: C.groups, groupIds: C.groupIds || [], projectId: C.projectId, saSet: !!(C.sa && C.sa.client_email), saEmail: C.sa ? C.sa.client_email : '', keySet: !!C.apiKey, fallbackKey: !C.apiKey && !!key().k, model: C.model, readText: C.readText, wa: waState(), sent: L.sent, errs: L.errs, last: L.last, queue: Q.length, items: (L.items || []).slice(0, 60) });
  app.get('/api/prod/state', (q, r) => r.json(pub()));
  app.post('/api/prod/cfg', (q, r) => {
    if (adminLocked(q)) return denyAdmin(r);
    const b = q.body || {};
    if (typeof b.enabled === 'boolean') C.enabled = b.enabled;
    if (typeof b.groups === 'string') C.groups = b.groups.slice(0, 500);
    let gmsg = '';
    if (Array.isArray(b.groupIds)) { const all = [...new Set(b.groupIds.map(String).filter(x => /@g\.us$/.test(x)))]; C.groupIds = all.slice(0, 500); gmsg = ' | ' + C.groupIds.length + ' group save' + (all.length > 500 ? ' (sirf pehle 500 - zyada nahi ho sakte)' : ''); }
    if (typeof b.projectId === 'string' && /^[a-z0-9-]{4,40}$/.test(b.projectId.trim())) C.projectId = b.projectId.trim();
    if (typeof b.readText === 'boolean') C.readText = b.readText;
    if (typeof b.model === 'string') C.model = b.model.trim().slice(0, 60);
    if (typeof b.apiKey === 'string' && b.apiKey.trim() && !/^\*+$/.test(b.apiKey.trim())) C.apiKey = b.apiKey.trim();
    if (b.clearKey) C.apiKey = '';
    if (typeof b.sa === 'string' && b.sa.trim()) {
      try { const s = JSON.parse(b.sa); if (!s.client_email || !s.private_key) throw new Error('x'); C.sa = { client_email: s.client_email, private_key: s.private_key, project_id: s.project_id || '' }; if (s.project_id) C.projectId = s.project_id; tok = ''; }
      catch (e) { return r.json({ ok: 0, m: 'This is not a Firebase service account JSON file' }); }
    }
    saveC(); r.json({ ok: 1, m: 'Saved' + gmsg, st: pub() });
  });
  // all WhatsApp groups this number is in - to tick the production group(s)
  // groups list is cached 10 minutes - getChats() is slow on a WhatsApp with many chats
  let GC = null, GCat = 0, GCp = null;
  app.get('/api/prod/groups', async (q, r) => {
    const cl = getClient(); if (!cl || waState() !== 'ready') return r.json({ ok: 0, m: 'WhatsApp abhi ready nahi hai (' + waState() + ') - 1-2 minute baad dobara dabayein' });
    if (GC && Date.now() - GCat < 600000 && q.query.f !== '1') return r.json({ ok: 1, groups: GC, cached: 1 });
    try {
      if (!GCp) GCp = cl.getChats().then(cs => cs.filter(c => c.isGroup).map(c => { const ps = (c.groupMetadata && c.groupMetadata.participants) || []; return { id: c.id._serialized, name: c.name || '', n: ps.length, m: ps.map(p => p && p.id && p.id.server === 'c.us' ? String(p.id.user || '').slice(-10) : '').filter(x => x.length === 10) }; }).sort((a, b) => a.name.localeCompare(b.name))).finally(() => { setTimeout(() => { GCp = null; }, 1000); });
      const gs = await Promise.race([GCp, new Promise((_, rej) => setTimeout(() => rej(new Error('WhatsApp se groups aane me 2 minute se zyada lag gaye - thodi der baad dobara dabayein')), 120000))]);
      GC = gs; GCat = Date.now(); r.json({ ok: 1, groups: gs });
    } catch (e) { log('Groups: ' + (e.message || e)); r.json({ ok: 0, m: String(e.message || e) }); }
  });
  app.post('/api/prod/test', async (q, r) => {
    try { await accessToken(); const t = await aiRead('2477 SD11613 50 pc Jamal ko diya hand work', null); r.json({ ok: 1, m: 'Firebase OK | AI OK: ' + JSON.stringify(t).slice(0, 160) }); }
    catch (e) { r.json({ ok: 0, m: String(e.message || e) }); }
  });
  app.post('/api/prod/catchup', async (q, r) => { if (adminLocked(q)) return denyAdmin(r); try { r.json({ ok: 1, m: await catchUp(Number((q.body || {}).days) || 2) }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); } });
  app.post('/api/prod/try', async (q, r) => {   // paste a message to see what the reader understands (nothing is sent)
    try { const t = String((q.body || {}).text || '').slice(0, 2000); if (!t) return r.json({ ok: 0, m: 'Empty' }); r.json({ ok: 1, data: await aiRead(t, null) }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); }
  });
  return { onMsg, catchUp, fsGet, saReady: () => !!(C.sa && C.sa.client_email) };
};
