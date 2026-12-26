// due.js - karigar-wise DUE CHALLAN report (challan-wise + item-wise) as PDF, sent to each karigar's WhatsApp group.
// Data comes from the GFive Job Work app (Firestore jw_issues / jw_receipts) - same balance rule as the app:
// balance = issue qty - received qty; overdue = past the due date, or older than the "overdue days" setting (default 15).
'use strict';
const fs = require('fs'), path = require('path');

module.exports = function initDue(ctx) {
  const { app, ROOT, log, getClient, waState, fsGet, MessageMedia } = ctx;
  const CF = path.join(ROOT, 'data', 'production', 'due.json');
  let C = { erp: {}, sendErp: true, mode: 'image+text', enabled: false, time: '10:30', days: [1, 2, 3, 4, 5, 6], onlyOverdue: false, map: {}, summaryGroup: '', last: {}, hidden: [], phones: {} };
  try { C = Object.assign(C, JSON.parse(fs.readFileSync(CF, 'utf8'))); } catch (e) {}
  const save = () => { try { fs.mkdirSync(path.dirname(CF), { recursive: true }); fs.writeFileSync(CF, JSON.stringify(C)); } catch (e) {} };
  const num = v => { const n = parseFloat(String(v == null ? '' : v).replace(/,/g, '')); return isFinite(n) ? n : 0; };
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const today = () => { const d = new Date(Date.now() + 5.5 * 3600e3); return d.toISOString().slice(0, 10); };
  const fmtD = d => { const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(d || '')); return m ? m[3] + '/' + m[2] + '/' + m[1] : String(d || ''); };
  const days = d => d ? Math.max(0, Math.round((new Date(today()) - new Date(String(d).slice(0, 10))) / 864e5)) : 0;
  const chNum = v => { const m = String(v || '').match(/(\d+)(?!.*\d)/); return m ? +m[1] : 0; };

  // karigar category: karigar master > name in brackets > most used process
  const CATS = [['Dye', /dye|dying|dyeing|dyer/i], ['Katha', /katha|khakha|kantha/i], ['Computer', /comp|computer|digital|machine/i], ['Hand', /hand|zari|aari|moti/i], ['Printing', /print/i], ['Latkan', /latkan|tassel/i], ['Tailor', /tailor|stitch|finish|silai/i], ['Fabric', /fabric|saree|boutique/i]];
  const catText = t => { const c = CATS.find(([, re]) => re.test(String(t || ''))); return c ? c[0] : ''; };
  function catOf(master, name, pc) { const m = catText(master); if (m) return m; const br = (String(name).match(/\(([^)]*)\)/g) || []).join(' '); const b = catText(br) || catText(name); if (b) return b; const top = Object.entries(pc || {}).sort((a, b) => b[1] - a[1]).map(x => catText(x[0])).find(Boolean); return top || 'Other'; }

  // ---------- data (cached 2 minutes) ----------
  let cache = null, cacheAt = 0;
  async function load(force) {
    if (!force && cache && Date.now() - cacheAt < 120000) return cache;
    const [iss, rcv, st, kar] = await Promise.all([
      fsGet('jw_issues', ['challan', 'date', 'karigar', 'proc', 'design', 'colour', 'qty', 'due', 'desc', 'topFab', 'unit', 'jobCard']),
      fsGet('jw_receipts', ['line', 'qty', 'date']),
      fsGet('jw_settings', ['od']), fsGet('jw_karigars', ['name', 'phone', 'proc']).catch(() => [])]);
    const KC = new Map(); kar.forEach(k => { if (k.name && k.proc) KC.set(String(k.name).trim().toUpperCase(), String(k.proc)); });
    const PH = new Map(); kar.forEach(k => { const d = String(k.phone || '').replace(/\D/g, '').slice(-10); if (k.name && d.length === 10) PH.set(String(k.name).trim().toUpperCase(), d); });
    const od = num((st.find(x => x.id === 'main') || {}).od) || 15;
    const R = new Map(); rcv.forEach(r => { if (r.line) R.set(r.line, (R.get(r.line) || 0) + num(r.qty)); });
    const K = new Map();
    iss.forEach(x => {
      const q = num(x.qty), got = R.get(x.id) || 0, bal = Math.round((q - got) * 100) / 100; if (bal <= 0.001) return;
      const k = String(x.karigar || '-').trim() || '-', dd = days(x.date), over = x.due ? today() > x.due : dd > od;
      let o = K.get(k); if (!o) K.set(k, o = { pc: {}, karigar: k, lines: [], bal: 0, odBal: 0, ch: new Set(), odCh: new Set(), old: 0 });
      o.lines.push({ ch: x.challan || x.id, date: x.date || '', proc: x.proc || '', design: x.design || '', item: [x.colour, x.desc, x.topFab].filter(Boolean).join(' | '), unit: x.unit || 'Pcs', q, got, bal, days: dd, over, due: x.due || '' });
      o.pc[x.proc || ''] = (o.pc[x.proc || ''] || 0) + 1; o.bal += bal; o.ch.add(String(x.challan || x.id)); if (over) { o.odBal += bal; o.odCh.add(String(x.challan || x.id)); } if (dd > o.old) o.old = dd;
    });
    const list = [...K.values()].map(o => Object.assign(o, { cat: catOf(KC.get(o.karigar.toUpperCase()) || '', o.karigar, o.pc), phone: PH.get(o.karigar.toUpperCase()) || '', nCh: o.ch.size, nOd: o.odCh.size, lines: o.lines.sort((a, b) => (a.date || '').localeCompare(b.date || '') || chNum(a.ch) - chNum(b.ch)) })).sort((a, b) => b.odBal - a.odBal || b.bal - a.bal);
    cache = { list, od, at: new Date().toISOString() }; cacheAt = Date.now(); return cache;
  }

  // ---------- report ----------
  // simple ledger: one line per challan - challan no, date, baaki, din (big bold letters, easy to read on a phone)
  const r2 = v => Math.round(v * 100) / 100;
  function chRows(o, onlyOver) {
    const L = onlyOver ? o.lines.filter(l => l.over) : o.lines, M = new Map();
    L.forEach(l => { const k = String(l.ch); let c = M.get(k); if (!c) M.set(k, c = { ch: k, date: l.date, bal: 0, days: 0, over: false, n: 0 }); c.bal += l.bal; c.n++; if (l.days > c.days) c.days = l.days; if (l.over) c.over = true; if (l.date && (!c.date || l.date < c.date)) c.date = l.date; });
    return [...M.values()].map(c => Object.assign(c, { bal: r2(c.bal) })).sort((a, b) => String(a.date).localeCompare(String(b.date)) || chNum(a.ch) - chNum(b.ch));
  }
  function html(o, od, onlyOver) {
    const R = chRows(o, onlyOver), tot = r2(R.reduce((a, c) => a + c.bal, 0)), nOd = R.filter(c => c.over).length;
    const rows = R.map((c, i) => '<tr class="' + (c.over ? 'od' : '') + '"><td class="n">' + (i + 1) + '</td><td class="ch">' + esc(c.ch) + '</td><td>' + esc(fmtD(c.date)) + '</td><td class="r b">' + c.bal + '</td><td class="r">' + c.days + (c.over ? ' <span class="red">⚠</span>' : '') + '</td></tr>').join('');
    return '<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:10mm}body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:14px;width:760px;font-size:18px}' +
      'h1{font-size:22px;margin:0}.co{font-size:13px;color:#444}.hd{border-bottom:3px solid #2f5d1f;padding-bottom:6px;margin-bottom:10px}h2{font-size:26px;margin:6px 0;font-weight:900}' +
      '.sum{font-size:20px;font-weight:700;margin:6px 0 10px}.sum span{display:inline-block;border:2px solid #2f5d1f;border-radius:8px;padding:4px 12px;margin:0 8px 6px 0}' +
      'table{width:100%;border-collapse:collapse}th{background:#2f5d1f;color:#fff;font-size:18px;padding:8px;text-align:left}td{border:1px solid #bbb;padding:8px;font-size:20px}.r{text-align:right}.b{font-weight:900}.ch{font-weight:900;font-size:22px}.n{color:#666;width:36px}' +
      'tr.od td{background:#fff0ee}.red{color:#c00;font-weight:900}tr.tot td{font-weight:900;font-size:22px;background:#e8f0e0}.ft{margin-top:12px;font-size:16px;font-weight:700}</style></head><body>' +
      '<div class="hd"><h1>GFIVE DESIGNERS COUTURE PVT LTD</h1><div class="co">113, Park Street, Poddar Point, Block-A, 3rd Floor, Kolkata - 700016, Paschimbanga (West Bengal)</div></div>' +
      '<h2>' + esc(o.karigar) + '</h2><div style="font-size:18px">' + (onlyOver ? 'OVERDUE' : 'BAAKI') + ' CHALLAN | Date: <b>' + esc(fmtD(today())) + '</b></div>' +
      '<div class="sum"><span>Kul challan: ' + R.length + '</span><span>Kul baaki: ' + tot + '</span>' + (nOd ? '<span class="red" style="border-color:#c00">⚠ Late: ' + nOd + '</span>' : '') + '</div>' +
      '<table><tr><th>#</th><th>Challan No</th><th>Date</th><th class="r">Baaki</th><th class="r">Din</th></tr>' + rows + '<tr class="tot"><td></td><td>KUL</td><td></td><td class="r">' + tot + '</td><td></td></tr></table>' +
      '<div class="ft">⚠ = ' + od + ' din se zyada / due date nikal gayi. Kripya baaki maal jaldi bhejein. - GFive</div></body></html>';
  }
  function text(o, onlyOver) {
    const R = chRows(o, onlyOver), tot = r2(R.reduce((a, c) => a + c.bal, 0));
    return '*' + o.karigar + '*\n' + (onlyOver ? 'OVERDUE' : 'BAAKI') + ' CHALLAN - ' + fmtD(today()) + '\n\n' + R.slice(0, 80).map((c, i) => (i + 1) + '. Challan *' + c.ch + '* (' + fmtD(c.date).slice(0, 5) + ') - baaki *' + c.bal + '*' + (c.over ? ' ⚠' : '')).join('\n') + (R.length > 80 ? '\n...aur ' + (R.length - 80) + ' challan' : '') +
      '\n\n*Kul challan: ' + R.length + ' | Kul baaki: ' + tot + '*\nKripya baaki maal jaldi bhejein. - GFive';
  }
  async function shot(o, od, onlyOver) {
    const cl = getClient(); let br = cl && cl.pupBrowser, own = null;
    if (!br) { const pp = require('puppeteer'); own = br = await pp.launch({ headless: true, executablePath: ctx.chromePath || undefined, args: ['--no-sandbox'] }); }
    const pg = await br.newPage();
    try { await pg.setViewport({ width: 790, height: 600, deviceScaleFactor: 1.5 }); await pg.setContent(html(o, od, onlyOver), { waitUntil: 'load' }); return await pg.screenshot({ type: 'jpeg', quality: 88, fullPage: true }); }
    finally { try { await pg.close(); } catch (e) {} if (own) try { await own.close(); } catch (e) {} }
  }
  async function pdf(o, od, onlyOver) {
    const cl = getClient(); let br = cl && cl.pupBrowser, own = null;
    if (!br) { const pp = require('puppeteer'); own = br = await pp.launch({ headless: true, executablePath: ctx.chromePath || undefined, args: ['--no-sandbox'] }); }
    const pg = await br.newPage();
    try { await pg.setContent(html(o, od, onlyOver), { waitUntil: 'load' }); return await pg.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } }); }
    finally { try { await pg.close(); } catch (e) {} if (own) try { await own.close(); } catch (e) {} }
  }
  const caption = (o, onlyOver) => '*' + (onlyOver ? 'OVERDUE' : 'DUE') + ' CHALLAN - ' + o.karigar + '*\n' + fmtD(today()) + '\nChallan: ' + (onlyOver ? o.nOd : o.nCh) + ' | Baaki: ' + Math.round((onlyOver ? o.odBal : o.bal) * 100) / 100 + (o.nOd ? '\nOverdue: ' + o.nOd + ' challan (' + Math.round(o.odBal * 100) / 100 + ')' : '') + '\nKripya baaki maal jaldi bhejein. - GFive';
  const fname = o => ('Due_' + o.karigar.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 40) + '_' + today() + '.pdf');
  async function sendOne(k, why) {
    const cl = getClient(); if (!cl || waState() !== 'ready') throw new Error('WhatsApp ready nahi hai');
    const gid = C.map[k]; if (!gid) throw new Error('Is karigar ka group set nahi hai');
    const { list, od } = await load(true), o = list.find(x => x.karigar === k);
    if (!o) return 'Koi due nahi';
    if (C.onlyOverdue && !o.nOd) return 'Overdue nahi';
    const mode = C.mode || 'image+text';
    if (/image/.test(mode)) { const im = await shot(o, od, C.onlyOverdue); await cl.sendMessage(gid, new MessageMedia('image/jpeg', Buffer.from(im).toString('base64'), fname(o).replace(/\.pdf$/, '.jpg')), /text/.test(mode) ? {} : { caption: caption(o, C.onlyOverdue) }); }
    if (/pdf/.test(mode)) { const b = await pdf(o, od, C.onlyOverdue); await cl.sendMessage(gid, new MessageMedia('application/pdf', Buffer.from(b).toString('base64'), fname(o)), { caption: /text/.test(mode) ? '' : caption(o, C.onlyOverdue), sendMediaAsDocument: true }); }
    if (/text/.test(mode)) await cl.sendMessage(gid, text(o, C.onlyOverdue));
    const ef = (C.erp || {})[k];
    if (C.sendErp !== false && ef) { try { const fp = path.join(EDIR, ef.file); const d = fs.readFileSync(fp); await new Promise(z => setTimeout(z, 2500)); await cl.sendMessage(gid, new MessageMedia(ef.mime || 'application/pdf', d.toString('base64'), ef.name), { caption: 'Success ERP ledger - ' + k, sendMediaAsDocument: !/^image\//.test(ef.mime || '') }); } catch (e) { log('ERP ledger send ' + k + ': ' + (e.message || e)); } }
    C.last[k] = today() + ' ' + new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(11, 16); save(); log('Due sent (' + (C.mode || 'image+text') + '): ' + k + ' (' + why + ')'); return 'Bhej diya';
  }
  async function sendSummary(why) {
    const cl = getClient(); if (!cl || waState() !== 'ready' || !C.summaryGroup) return;
    const { list: all } = await load(true), list = all.filter(o => !(C.hidden || []).includes(o.karigar)); if (!list.length) return;
    const t = '*DUE CHALLAN - SAB KARIGAR* (' + fmtD(today()) + ')\n' + list.slice(0, 40).map((o, i) => (i + 1) + '. ' + o.karigar + ': ' + o.nCh + ' challan, baaki ' + Math.round(o.bal) + (o.nOd ? ' | ⚠ overdue ' + o.nOd + ' (' + Math.round(o.odBal) + ')' : '')).join('\n');
    await cl.sendMessage(C.summaryGroup, t); log('Due summary sent (' + why + ')');
  }
  // ---------- schedule: once a day at C.time on C.days ----------
  let runDay = '';
  setInterval(async () => {
    try {
      if (!C.enabled || waState() !== 'ready') return;
      const now = new Date(Date.now() + 5.5 * 3600e3), d = now.toISOString().slice(0, 10), hm = now.toISOString().slice(11, 16), wd = now.getUTCDay();
      if (runDay === d || hm < (C.time || '10:30') || !(C.days || []).includes(wd)) return;
      runDay = d; log('Due report: daily run');
      for (const k of Object.keys(C.map).filter(k => !(C.hidden || []).includes(k))) { if (String(C.last[k] || '').startsWith(d)) continue; try { await sendOne(k, 'daily'); } catch (e) { log('Due ' + k + ': ' + (e.message || e)); } await new Promise(z => setTimeout(z, 8000 + Math.random() * 7000)); }
      try { await sendSummary('daily'); } catch (e) {}
    } catch (e) {}
  }, 60000);

  // ---------- Success ERP ledger files (PDF / photo) attached per karigar, sent after the due challan ----------
  const EDIR = path.join(ROOT, 'data', 'production', 'erp'); try { fs.mkdirSync(EDIR, { recursive: true }); } catch (e) {}
  const express = require('express');
  app.post('/api/due/erp', express.raw({ type: () => true, limit: '25mb' }), (q, r) => {
    try { const k = String(q.query.k || ''), name = String(q.query.name || 'ERP_ledger.pdf').replace(/[^\w.() -]+/g, '_').slice(0, 80), mime = String(q.headers['content-type'] || 'application/pdf');
      if (!k) return r.json({ ok: 0, m: 'Karigar chunein' }); if (!q.body || !q.body.length) return r.json({ ok: 0, m: 'File khali hai' });
      if (!/pdf|image\/(jpeg|png)/.test(mime)) return r.json({ ok: 0, m: 'Sirf PDF ya photo (jpg/png)' });
      const old = (C.erp || {})[k]; if (old) try { fs.unlinkSync(path.join(EDIR, old.file)); } catch (e) {}
      const file = Date.now().toString(36) + '_' + name; fs.writeFileSync(path.join(EDIR, file), q.body);
      C.erp = C.erp || {}; C.erp[k] = { file, name, mime, at: today(), size: q.body.length }; save(); r.json({ ok: 1, m: k + ': ERP ledger juda', erp: C.erp[k] }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); } });
  app.post('/api/due/erp-del', (q, r) => { const k = String((q.body || {}).k || ''), o = (C.erp || {})[k]; if (o) { try { fs.unlinkSync(path.join(EDIR, o.file)); } catch (e) {} delete C.erp[k]; save(); } r.json({ ok: 1 }); });
  app.get('/api/due/erp', (q, r) => { const o = (C.erp || {})[String(q.query.k || '')]; if (!o) return r.status(404).send('Nahi hai'); r.setHeader('Content-Type', o.mime || 'application/pdf'); r.setHeader('Content-Disposition', 'inline; filename="' + o.name + '"'); r.end(fs.readFileSync(path.join(EDIR, o.file))); });

  // ---------- APIs ----------
  const pub = () => ({ erp: C.erp || {}, sendErp: C.sendErp !== false, mode: C.mode || 'image+text', phones: C.phones || {}, hidden: C.hidden || [], enabled: C.enabled, time: C.time, days: C.days, onlyOverdue: C.onlyOverdue, map: C.map, summaryGroup: C.summaryGroup, last: C.last });
  const C0 = () => { try { return !!ctx.saReady(); } catch (e) { return true; } };
  app.get('/api/due/list', async (q, r) => { try { if (!C0()) return r.json({ ok: 0, m: 'Pehle upar "2. GFive Firebase service account" JSON daal kar Save karein' }); const { list, od, at } = await load(q.query.f === '1'); r.json({ ok: 1, od, at, cfg: pub(), list: list.map(o => ({ cat: o.cat, phone: (C.phones || {})[o.karigar] || o.phone || '', phoneM: o.phone || '', karigar: o.karigar, nCh: o.nCh, nOd: o.nOd, bal: Math.round(o.bal * 100) / 100, odBal: Math.round(o.odBal * 100) / 100, old: o.old })) }); } catch (e) { log('Due list: ' + (e.message || e)); r.json({ ok: 0, m: 'Firebase se data nahi aaya: ' + String(e.message || e) }); } });
  app.get('/api/due/pdf', async (q, r) => { try { const { list, od } = await load(); const o = list.find(x => x.karigar === q.query.k); if (!o) return r.status(404).send('Koi due nahi'); const b = await pdf(o, od, q.query.o === '1'); r.setHeader('Content-Type', 'application/pdf'); r.setHeader('Content-Disposition', 'inline; filename="' + fname(o) + '"'); r.end(Buffer.from(b)); } catch (e) { r.status(500).send(String(e.message || e)); } });
  app.get('/api/due/img', async (q, r) => { try { const { list, od } = await load(); const o = list.find(x => x.karigar === q.query.k); if (!o) return r.status(404).send('Koi due nahi'); const b = await shot(o, od, q.query.o === '1'); r.setHeader('Content-Type', 'image/jpeg'); r.end(Buffer.from(b)); } catch (e) { r.status(500).send(String(e.message || e)); } });
  app.get('/api/due/text', async (q, r) => { try { const { list } = await load(); const o = list.find(x => x.karigar === q.query.k); r.json({ ok: 1, t: o ? text(o, q.query.o === '1') : 'Koi due nahi' }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); } });
  app.get('/api/due/html', async (q, r) => { try { const { list, od } = await load(); const o = list.find(x => x.karigar === q.query.k); if (!o) return r.send('<p style="font-family:Arial">Koi due nahi</p>'); r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.send(html(o, od, q.query.o === '1')); } catch (e) { r.status(500).send(String(e.message || e)); } });
  app.post('/api/due/cfg', (q, r) => { const b = q.body || {};
    if (typeof b.enabled === 'boolean') C.enabled = b.enabled;
    if (typeof b.time === 'string' && /^\d\d:\d\d$/.test(b.time)) C.time = b.time;
    if (Array.isArray(b.days)) C.days = b.days.map(Number).filter(x => x >= 0 && x <= 6);
    if (typeof b.onlyOverdue === 'boolean') C.onlyOverdue = b.onlyOverdue;
    if (typeof b.sendErp === 'boolean') C.sendErp = b.sendErp;
    if (typeof b.mode === 'string' && ['pdf', 'image', 'text', 'image+text', 'pdf+text'].includes(b.mode)) C.mode = b.mode;
    if (b.map && typeof b.map === 'object') { C.map = {}; Object.entries(b.map).forEach(([k, v]) => { if (v && /@g\.us$/.test(String(v))) C.map[String(k)] = String(v); }); }
    if (b.phones && typeof b.phones === 'object') { C.phones = {}; Object.entries(b.phones).forEach(([k, v]) => { const d = String(v || '').replace(/\D/g, '').slice(-10); if (d.length === 10) C.phones[String(k)] = d; }); }
    if (Array.isArray(b.hidden)) { C.hidden = [...new Set(b.hidden.map(String))].slice(0, 2000); (C.hidden || []).forEach(k => { delete C.map[k]; }); }
    if (typeof b.summaryGroup === 'string') C.summaryGroup = /@g\.us$/.test(b.summaryGroup) ? b.summaryGroup : '';
    save(); r.json({ ok: 1, m: 'Saved', cfg: pub() }); });
  app.post('/api/due/send', async (q, r) => { try { const k = String((q.body || {}).k || ''); if (k === '*summary*') { await sendSummary('button'); return r.json({ ok: 1, m: 'Summary bhej di' }); } r.json({ ok: 1, m: await sendOne(k, 'button') }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); } });
  return { load };
};
