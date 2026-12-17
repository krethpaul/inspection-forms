// Forwards a demo submission to Jotform from the server instead of the visitor's
// browser.
//
// Why: Jotform scores submissions by the IP they arrive from, and it refuses
// traffic coming through iCloud Private Relay — which Safari on iPhone uses by
// default for iCloud+ subscribers. The refusal is not about the data: a form of
// ours with no required fields at all came back "Please Complete Submit Form".
// Posting from here means Jotform sees Netlify's address, so a visitor's privacy
// settings no longer decide whether their submission is kept.
//
// The visitor's own IP is deliberately NOT forwarded; passing it on would hand
// Jotform the very address it rejects.

const ALLOWED_ORIGINS = ['https://forms.inspectionreadykitchens.com'];

// Only these forms may be posted to, so this cannot be used as an open relay
// to submit to arbitrary Jotform forms.
const ALLOWED_FORMS = new Set([
  '262795248075064', // 60-Second Demo - Step 1 Alert v2
  '262828121534051'  // 60-Second Demo - Step 1 Temps (silent drop-off log)
]);

const MAX_FIELDS = 20;
const MAX_VALUE = 500;

const json = (status, obj, origin) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': ALLOWED_ORIGINS.includes(origin) ? origin : ''
    }
  });

export default async (req) => {
  const origin = req.headers.get('origin') || '';

  if (req.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': ALLOWED_ORIGINS.includes(origin) ? origin : '',
        'access-control-allow-methods': 'POST, OPTIONS',
        'access-control-allow-headers': 'content-type'
      }
    });
  }

  if (req.method !== 'POST') return json(405, { error: 'Method not allowed' }, origin);

  const referer = req.headers.get('referer') || '';
  const fromSite =
    ALLOWED_ORIGINS.includes(origin) ||
    (!origin && ALLOWED_ORIGINS.some((o) => referer.startsWith(o + '/')));
  if (!fromSite) return json(403, { error: 'Forbidden' }, origin);

  let body;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: 'Bad request' }, origin);
  }

  const formId = String(body && body.formId || '');
  if (!ALLOWED_FORMS.has(formId)) return json(400, { error: 'Unknown form' }, origin);

  const fields = (body && body.fields && typeof body.fields === 'object') ? body.fields : null;
  if (!fields) return json(400, { error: 'Missing fields' }, origin);

  const keys = Object.keys(fields);
  if (!keys.length || keys.length > MAX_FIELDS) return json(400, { error: 'Bad field count' }, origin);

  const form = new URLSearchParams();
  form.set('formID', formId);
  form.set('simple_spc', formId + '-' + formId);
  for (const k of keys) {
    const v = fields[k];
    if (v === null || v === undefined) continue;
    if (typeof v === 'object') return json(400, { error: 'Bad field value' }, origin);
    form.set(String(k).slice(0, 80), String(v).slice(0, MAX_VALUE));
  }

  let res, text;
  try {
    res = await fetch('https://submit.jotform.com/submit/' + formId + '/', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    text = await res.text();
  } catch (e) {
    return json(502, { error: 'Jotform unreachable' }, origin);
  }

  // Jotform answers 200 even when it does not keep the entry, so only its
  // saved-confirmation wording counts as success.
  const received = /submission has been received/i.test(text);
  if (res.ok && received) return json(200, { ok: true }, origin);

  const detail = text
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  console.log('Jotform refused', formId, res.status, detail);
  return json(502, { ok: false, error: 'Jotform ' + res.status + ': ' + (detail || 'empty reply') }, origin);
};
