// due.js - karigar-wise DUE CHALLAN report (challan-wise + item-wise) as PDF, sent to each karigar's WhatsApp group.
// Data comes from the GFive Job Work app (Firestore jw_issues / jw_receipts) - same balance rule as the app:
// balance = issue qty - received qty; overdue = past the due date, or older than the "overdue days" setting (default 15).
'use strict';
const fs = require('fs'), path = require('path');

module.exports = function initDue(ctx) {
  const { app, ROOT, log, getClient, waState, fsGet, MessageMedia } = ctx;
  const CF = path.join(ROOT, 'data', 'production', 'due.json');
  let C = { enabled: false, time: '10:30', days: [1, 2, 3, 4, 5, 6], onlyOverdue: false, map: {}, summaryGroup: '', last: {}, hidden: [], phones: {} };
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
  function html(o, od, onlyOver) {
    const L = onlyOver ? o.lines.filter(l => l.over) : o.lines;
    const byCh = new Map(); L.forEach(l => { const k = String(l.ch); if (!byCh.has(k)) byCh.set(k, []); byCh.get(k).push(l); });
    let rows = '', sum = 0;
    for (const [ch, ls] of byCh) {
      ls.forEach((l, i) => { sum += l.bal; rows += '<tr class="' + (l.over ? 'od' : '') + '">' + (i === 0 ? '<td rowspan="' + ls.length + '"><b>' + esc(ch) + '</b><br><span class="s">' + esc(fmtD(l.date)) + '</span></td>' : '') +
        '<td>' + esc(l.proc) + '</td><td><b>' + esc(l.design || '-') + '</b>' + (l.item ? '<br><span class="s">' + esc(l.item) + '</span>' : '') + '</td><td class="r">' + l.q + '</td><td class="r">' + l.got + '</td><td class="r"><b>' + l.bal + '</b> <span class="s">' + esc(String(l.unit).toLowerCase() === 'mtr' ? 'mtr' : 'pc') + '</span></td><td class="r">' + l.days + 'd' + (l.over ? '<br><b class="red">OVERDUE</b>' : '') + '</td></tr>'; });
    }
    return '<!doctype html><html><head><meta charset="utf-8"><style>@page{size:A4;margin:12mm}body{font-family:Arial,sans-serif;font-size:11px;color:#222}h1{font-size:16px;margin:0}h2{font-size:14px;margin:8px 0 2px}.hd{border-bottom:2px solid #2f5d1f;padding-bottom:6px;margin-bottom:8px}.s{color:#666;font-size:10px}table{width:100%;border-collapse:collapse;margin-top:6px}th{background:#2f5d1f;color:#fff;padding:5px;text-align:left;font-size:10.5px}td{border-bottom:1px solid #ddd;padding:4px 5px;vertical-align:top}.r{text-align:right}tr.od td{background:#fff1f0}.red{color:#b3261e}.box{display:inline-block;border:1px solid #ccc;border-radius:6px;padding:5px 10px;margin:4px 6px 0 0}.ft{margin-top:10px;color:#666;font-size:10px}</style></head><body>' +
      '<div class="hd"><h1>GFIVE DESIGNERS COUTURE PRIVATE LIMITED</h1><div class="s">113, Park Street, Poddar Point, Block-A, 3rd Floor, Kolkata - 700016, Paschimbanga (West Bengal)</div></div>' +
      '<h2>' + (onlyOver ? 'OVERDUE' : 'DUE') + ' CHALLAN - ' + esc(o.karigar) + '</h2><div class="s">Date: ' + esc(fmtD(today())) + ' | Overdue = due date nikal gayi, ya ' + od + ' din se zyada</div>' +
      '<div><span class="box">Challan: <b>' + byCh.size + '</b></span><span class="box">Balance: <b>' + Math.round(sum * 100) / 100 + '</b></span><span class="box red">Overdue challan: <b>' + o.nOd + '</b> (' + Math.round(o.odBal * 100) / 100 + ')</span><span class="box">Sabse purana: <b>' + o.old + ' din</b></span></div>' +
      '<table><tr><th>Challan / date</th><th>Kaam</th><th>Design / item</th><th class="r">Issue</th><th class="r">Aaya</th><th class="r">Baaki</th><th class="r">Din</th></tr>' + rows + '</table>' +
      '<div class="ft">Kripya baaki maal jaldi bhejein. Koi galti ho to GFive office ko batayein. - GFive Job Work</div></body></html>';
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
    const b = await pdf(o, od, C.onlyOverdue);
    await cl.sendMessage(gid, new MessageMedia('application/pdf', Buffer.from(b).toString('base64'), fname(o)), { caption: caption(o, C.onlyOverdue), sendMediaAsDocument: true });
    C.last[k] = today() + ' ' + new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(11, 16); save(); log('Due PDF sent: ' + k + ' (' + why + ')'); return 'Bhej diya';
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

  // ---------- APIs ----------
  const pub = () => ({ phones: C.phones || {}, hidden: C.hidden || [], enabled: C.enabled, time: C.time, days: C.days, onlyOverdue: C.onlyOverdue, map: C.map, summaryGroup: C.summaryGroup, last: C.last });
  const C0 = () => { try { return !!ctx.saReady(); } catch (e) { return true; } };
  app.get('/api/due/list', async (q, r) => { try { if (!C0()) return r.json({ ok: 0, m: 'Pehle upar "2. GFive Firebase service account" JSON daal kar Save karein' }); const { list, od, at } = await load(q.query.f === '1'); r.json({ ok: 1, od, at, cfg: pub(), list: list.map(o => ({ cat: o.cat, phone: (C.phones || {})[o.karigar] || o.phone || '', phoneM: o.phone || '', karigar: o.karigar, nCh: o.nCh, nOd: o.nOd, bal: Math.round(o.bal * 100) / 100, odBal: Math.round(o.odBal * 100) / 100, old: o.old })) }); } catch (e) { log('Due list: ' + (e.message || e)); r.json({ ok: 0, m: 'Firebase se data nahi aaya: ' + String(e.message || e) }); } });
  app.get('/api/due/pdf', async (q, r) => { try { const { list, od } = await load(); const o = list.find(x => x.karigar === q.query.k); if (!o) return r.status(404).send('Koi due nahi'); const b = await pdf(o, od, q.query.o === '1'); r.setHeader('Content-Type', 'application/pdf'); r.setHeader('Content-Disposition', 'inline; filename="' + fname(o) + '"'); r.end(Buffer.from(b)); } catch (e) { r.status(500).send(String(e.message || e)); } });
  app.get('/api/due/html', async (q, r) => { try { const { list, od } = await load(); const o = list.find(x => x.karigar === q.query.k); if (!o) return r.send('<p style="font-family:Arial">Koi due nahi</p>'); r.setHeader('Content-Type', 'text/html; charset=utf-8'); r.send(html(o, od, q.query.o === '1')); } catch (e) { r.status(500).send(String(e.message || e)); } });
  app.post('/api/due/cfg', (q, r) => { const b = q.body || {};
    if (typeof b.enabled === 'boolean') C.enabled = b.enabled;
    if (typeof b.time === 'string' && /^\d\d:\d\d$/.test(b.time)) C.time = b.time;
    if (Array.isArray(b.days)) C.days = b.days.map(Number).filter(x => x >= 0 && x <= 6);
    if (typeof b.onlyOverdue === 'boolean') C.onlyOverdue = b.onlyOverdue;
    if (b.map && typeof b.map === 'object') { C.map = {}; Object.entries(b.map).forEach(([k, v]) => { if (v && /@g\.us$/.test(String(v))) C.map[String(k)] = String(v); }); }
    if (b.phones && typeof b.phones === 'object') { C.phones = {}; Object.entries(b.phones).forEach(([k, v]) => { const d = String(v || '').replace(/\D/g, '').slice(-10); if (d.length === 10) C.phones[String(k)] = d; }); }
    if (Array.isArray(b.hidden)) { C.hidden = [...new Set(b.hidden.map(String))].slice(0, 2000); (C.hidden || []).forEach(k => { delete C.map[k]; }); }
    if (typeof b.summaryGroup === 'string') C.summaryGroup = /@g\.us$/.test(b.summaryGroup) ? b.summaryGroup : '';
    save(); r.json({ ok: 1, m: 'Saved', cfg: pub() }); });
  app.post('/api/due/send', async (q, r) => { try { const k = String((q.body || {}).k || ''); if (k === '*summary*') { await sendSummary('button'); return r.json({ ok: 1, m: 'Summary bhej di' }); } r.json({ ok: 1, m: await sendOne(k, 'button') }); } catch (e) { r.json({ ok: 0, m: String(e.message || e) }); } });
  return { load };
};
