/**
 * (release after FIREBASE_SERVICE_ACCOUNT was added to Vercel, 10 Dec 2026)
 * Publishes the Job Work app to Firebase Hosting (https://<project>.web.app/production/)
 * as a second address next to Vercel. Runs inside the Vercel production build, so the
 * owner never types anything: it reads FIREBASE_SERVICE_ACCOUNT (already in Vercel env).
 * The service account needs the "Firebase Hosting Admin" role. Never fails the build.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const API = 'https://firebasehosting.googleapis.com/v1beta1';

function walk(dir, base = dir, out = []) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p, base, out);
    else out.push('/' + path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

async function token(sa) {
  const { JWT } = await import('google-auth-library');
  const c = new JWT({ email: sa.client_email, key: sa.private_key.replace(/\\n/g, '\n'), scopes: ['https://www.googleapis.com/auth/firebase.hosting', 'https://www.googleapis.com/auth/cloud-platform'] });
  const t = await c.authorize();
  return t.access_token;
}

export async function deployFirebaseHosting(dir, site) {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT || '';
  if (!raw) throw new Error('SKIPPED: FIREBASE_SERVICE_ACCOUNT is not available during the Vercel build (add it in Vercel > Settings > Environment Variables, Production)');
  const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
  site = site || sa.project_id;
  const tk = await token(sa);
  const call = async (url, opt = {}) => {
    const r = await fetch(url, { ...opt, headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json', ...(opt.headers || {}) } });
    const t = await r.text();
    if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 300)}`);
    return t ? JSON.parse(t) : {};
  };
  const config = {
    // Firebase matches redirect globs with or without the trailing slash, so a '/production' -> '/production/' redirect loops.
    // Let Hosting add the slash itself instead.
    trailingSlashBehavior: 'ADD',
    redirects: [{ glob: '/', statusCode: 302, location: '/production/' }],
    headers: [
      { glob: '/production/sw.js', headers: { 'Cache-Control': 'no-cache' } },
      { glob: '/production/index.html', headers: { 'Cache-Control': 'no-cache' } },
    ],
  };
  const v = await call(`${API}/sites/${site}/versions`, { method: 'POST', body: JSON.stringify({ config }) });
  const files = {}, byHash = {};
  for (const f of walk(dir)) {
    const gz = zlib.gzipSync(fs.readFileSync(path.join(dir, f)), { level: 9 });
    const h = crypto.createHash('sha256').update(gz).digest('hex');
    files[f] = h; byHash[h] = gz;
  }
  const pop = await call(`${API}/${v.name}:populateFiles`, { method: 'POST', body: JSON.stringify({ files }) });
  for (const h of pop.uploadRequiredHashes || []) {
    const r = await fetch(`${pop.uploadUrl}/${h}`, { method: 'POST', headers: { Authorization: `Bearer ${tk}`, 'Content-Type': 'application/octet-stream' }, body: byHash[h] });
    if (!r.ok) throw new Error(`upload ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  await call(`${API}/${v.name}?update_mask=status`, { method: 'PATCH', body: JSON.stringify({ status: 'FINALIZED' }) });
  const rel = await call(`${API}/sites/${site}/releases?versionName=${encodeURIComponent(v.name)}`, { method: 'POST', body: JSON.stringify({ message: 'Job Work ' + (process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) }) });
  // check from outside that the page is really served
  let check = '';
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const r = await fetch(`https://${site}.web.app/production/?v=${Date.now()}`, { cache: 'no-store' }).catch((e) => ({ status: 0, text: async () => String(e) }));
    const t = await r.text();
    check = `${r.status} ${/GFive Job-Work/.test(t) ? 'GFive page' : /Site Not Found/.test(t) ? 'Site Not Found' : t.slice(0, 60).replace(/\s+/g, ' ')}`;
    if (/GFive page/.test(check)) break;
  }
  const info = `site=${site} version=${v.name.split('/').pop()} release=${(rel.name || '').split('/').pop()} files=${Object.keys(files).length} uploaded=${(pop.uploadRequiredHashes || []).length} check=${check}`;
  console.log('[firebase-hosting]', info);
  return info;
}
