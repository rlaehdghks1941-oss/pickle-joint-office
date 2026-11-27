// ai-proxy — 합동실 웹앱의 AI 사원 호출을 대신 중계하는 Supabase Edge Function
//
// 브라우저(iOS Safari)가 Google/OpenAI/Anthropic 으로 직접 fetch 할 때 CORS·네트워크 문제로
// "TypeError: Load failed" 가 나는 것을 막기 위해, 앱은 이 함수를 거쳐 호출한다.
//
// 요청(JSON): { provider: "gemini" | "claude" | "openai", apiKey, model, sys, user }
// 응답(JSON): { ok: boolean, status: number, text: string, error?: string }
//   - ok=true  → text 가 곧바로 화면에 보여 줄 답변
//   - ok=false → status/text 는 제공자가 돌려준 상태·본문(앱이 한국어 안내로 바꿔 보여 준다)
//
// apiKey 는 이 함수에 저장하지 않고, 그 요청을 중계하는 동안만 메모리에서 쓴다.

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400'
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' }
  });
}

type Payload = { provider?: string; apiKey?: string; model?: string; sys?: string; user?: string };
type Result = { status: number; text: string };

function pickText(j: any): string {
  try {
    const cand = (j.candidates || [])[0];
    return (((cand && cand.content && cand.content.parts) || []) as any[])
      .map((p) => p.text || '').join('').trim();
  } catch (_e) {
    return '';
  }
}

async function callGemini(apiKey: string, model: string, sys: string, user: string): Promise<Result> {
  const m = (model || 'gemini-3.8-flash').trim();
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
  const payload = {
    system_instruction: { parts: [{ text: sys }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: { maxOutputTokens: 2048 }
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const raw = await res.text();
  if (!res.ok) return { status: res.status, text: raw };
  let answer = '';
  try { answer = pickText(JSON.parse(raw)); } catch (_e) { return { status: 502, text: raw }; }
  return { status: 200, text: answer };
}

async function callClaude(apiKey: string, model: string, sys: string, user: string): Promise<Result> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: model || 'claude-3-5-haiku-latest',
      max_tokens: 800,
      system: sys,
      messages: [{ role: 'user', content: user }]
    })
  });
  const raw = await res.text();
  if (!res.ok) return { status: res.status, text: raw };
  try {
    const j = JSON.parse(raw);
    const text = ((j.content || []) as any[]).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { status: 200, text };
  } catch (_e) {
    return { status: 502, text: raw };
  }
}

async function callOpenAI(apiKey: string, model: string, sys: string, user: string): Promise<Result> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
    body: JSON.stringify({
      model: model || 'gpt-4o-mini',
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
      temperature: 0.7
    })
  });
  const raw = await res.text();
  if (!res.ok) return { status: res.status, text: raw };
  try {
    const j = JSON.parse(raw);
    const ch = (j.choices || [])[0];
    return { status: 200, text: ((ch && ch.message && ch.message.content) || '').trim() };
  } catch (_e) {
    return { status: 502, text: raw };
  }
}

Deno.serve(async (req: Request) => {
  // 프리플라이트: 204 응답에는 본문을 넣을 수 없어(게이트웨이가 500을 낸다) 200 + 짧은 본문으로 답한다.
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, status: 405, text: '', error: 'POST only' }, 200);

  let body: Payload;
  try {
    body = await req.json();
  } catch (_e) {
    return json({ ok: false, status: 400, text: '', error: 'invalid json body' }, 200);
  }

  const provider = String(body.provider || '').toLowerCase();
  const apiKey = String(body.apiKey || '').trim();
  const model = String(body.model || '').trim();
  const sys = String(body.sys || '');
  const user = String(body.user || '');

  if (!apiKey) return json({ ok: false, status: 400, text: '', error: 'apiKey required' }, 200);
  if (!user) return json({ ok: false, status: 400, text: '', error: 'user prompt required' }, 200);

  try {
    let r: Result;
    if (provider === 'gemini') r = await callGemini(apiKey, model, sys, user);
    else if (provider === 'claude') r = await callClaude(apiKey, model, sys, user);
    else if (provider === 'openai') r = await callOpenAI(apiKey, model, sys, user);
    else return json({ ok: false, status: 400, text: '', error: 'unknown provider: ' + provider }, 200);

    const ok = r.status >= 200 && r.status < 300;
    // 키가 응답 본문에 섞여 나오는 경우를 대비해 그대로 되돌리지 않는다
    const text = apiKey && r.text.includes(apiKey) ? r.text.split(apiKey).join('[key]') : r.text;
    return json({ ok, status: r.status, text, error: ok ? undefined : 'provider error' }, 200);
  } catch (e) {
    return json({ ok: false, status: 0, text: '', error: String((e && (e as Error).message) || e).slice(0, 300) }, 200);
  }
});
