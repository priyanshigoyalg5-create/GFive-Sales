import Anthropic from '@anthropic-ai/sdk';
import { bearer, verifyJwUser } from '@/lib/server/verify-jw';
import { JW_PROMPTS } from '@/lib/jw-prompts';

export const runtime = 'nodejs';
export const maxDuration = 60;

type Got = { data?: unknown; status?: number; error?: string };

/** pull the JSON object out of a model answer (may come wrapped in ``` or with words around it) */
function parseJson(text: string): unknown {
  const t = text.replace(/```json|```/g, '').trim();
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error('not json');
  }
}

async function readGemini(key: string, image: string, prompt: string): Promise<Got> {
  // gemini-2.5-flash is closed to new projects (404) — use the current stable Flash, then the "latest" alias
  const models = [process.env.JW_AI_MODEL, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-flash-latest'].filter((m, i, a): m is string => !!m && a.indexOf(m) === i);
  let r: Response | null = null;
  for (const model of models) {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ inline_data: { mime_type: 'image/jpeg', data: image } }, { text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
    });
    if (r.status !== 404) break; // 404 = model not available for this key, try the next one
  }
  if (!r || !r.ok) {
    const detail = r ? ((await r.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message || '' : '';
    console.error('jw ai-read gemini', r?.status, detail);
    return { status: r?.status || 502, error: detail.slice(0, 120) };
  }
  const j = (await r.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  try {
    return { data: parseJson(text) };
  } catch {
    return { status: 502, error: 'AI answer was not readable.' };
  }
}

/** backup reader: Claude (used when Gemini has no credit / quota or fails) */
async function readClaude(image: string, prompt: string): Promise<Got> {
  try {
    const client = new Anthropic();
    const res = await client.messages.create({
      model: process.env.JW_CLAUDE_MODEL || 'claude-haiku-5-5',
      max_tokens: 4000,
      temperature: 0,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
            { type: 'text', text: prompt + '\n\nReply with the JSON object only, no other words.' },
          ],
        },
      ],
    });
    const text = res.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
    return { data: parseJson(text) };
  } catch (e) {
    const err = e as { status?: number; message?: string };
    console.error('jw ai-read claude', err.status, err.message);
    return { status: err.status || 502, error: String(err.message || 'Claude read failed').slice(0, 120) };
  }
}

const friendly = (g: Got) =>
  g.status === 402 || /credit|billing|prepayment/i.test(g.error || '')
    ? 'AI ka balance khatam hai (credits). Admin AI Studio me recharge kare. Abhi hath se bhariye.'
    : g.status === 429
      ? 'AI abhi busy hai (limit). 1 minute baad photo dobara try karein.'
      : `AI ${g.status || ''} ${g.error || ''}`.trim();

/** Job Work app: read a bill / challan / job card photo with Gemini (Claude as backup). Keys stay on the server. */
/** Job Work app is also served from Firebase Hosting (<project>.web.app) - allow that origin */
function allowed(origin: string | null): string | null {
  const pid = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!origin || !pid) return null;
  return origin === `https://${pid}.web.app` || origin === `https://${pid}.firebaseapp.com` ? origin : null;
}
function withCors(req: Request, res: Response): Response {
  const o = allowed(req.headers.get('origin'));
  if (o) {
    res.headers.set('Access-Control-Allow-Origin', o);
    res.headers.set('Vary', 'Origin');
  }
  return res;
}
export async function OPTIONS(req: Request) {
  return withCors(req, new Response(null, { status: 204, headers: { 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' } }));
}
export async function POST(req: Request) {
  return withCors(req, await handle(req));
}

/** Any "add new" form: the app sends the form's own field labels, the AI fills only those. */
function fieldsPrompt(f: unknown): string {
  if (!Array.isArray(f)) return '';
  const labels = f.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80).slice(0, 30);
  if (!labels.length) return '';
  return (
    'This is a photo from a textile / salwar suit business in India: a visiting card, letterhead, bill, challan, tag, label, register page or a filled form. ' +
    'Fill this form from it. Return ONLY a JSON object whose keys are exactly these field labels (copy them character for character): ' +
    JSON.stringify(labels) +
    '. Values: plain text; numbers as digits only (no Rs, /-, commas); dates as YYYY-MM-DD (Indian dates are day/month/year); phone as a 10-digit Indian mobile without +91 or spaces; GSTIN as 15 characters; names in capital letters as written. ' +
    'Some rates are written in a letter code (A=1 B=2 C=3 D=4 E=5 F=6 G=7 H=8 I=9 O=0): write such a rate as its digits, e.g. HIE = 895. ' +
    'A field about a name means the business or person the paper is FROM (the seller / karigar / party), not GFive Designers Couture. Omit fields that are not written. Never guess.'
  );
}

async function handle(req: Request): Promise<Response> {
  const user = await verifyJwUser(bearer(req)).catch(() => null);
  if (!user) return Response.json({ error: 'Please login again (Job Work user only).' }, { status: 401 });
  const gKey = process.env.GEMINI_API_KEY;
  const hasClaude = !!process.env.ANTHROPIC_API_KEY;
  if (!gKey && !hasClaude) return Response.json({ error: 'AI reading is not set up (GEMINI_API_KEY).' }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as { image?: string; kind?: string; fields?: unknown };
  const prompt = body.kind === 'fields' ? fieldsPrompt(body.fields) : JW_PROMPTS[body.kind || ''];
  if (!prompt || !body.image || !/^[A-Za-z0-9+/=]+$/.test(body.image) || body.image.length > 4_000_000) return Response.json({ error: 'Bad photo.' }, { status: 400 });

  let g: Got = gKey ? await readGemini(gKey, body.image, prompt) : { status: 503, error: 'no Gemini key' };
  if (!('data' in g) && hasClaude) {
    const c = await readClaude(body.image, prompt);
    if ('data' in c) return Response.json({ data: c.data, via: 'claude' });
    if (!gKey) g = c;
  }
  if ('data' in g) return Response.json({ data: g.data });
  return Response.json({ error: friendly(g) }, { status: 502 });
}
