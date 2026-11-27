// ai-proxy — 합동실 웹앱의 AI 사원 호출을 대신 중계하는 Supabase Edge Function
//
// 브라우저(iOS Safari)가 Google/OpenAI/Anthropic 등으로 직접 fetch 할 때 CORS·네트워크 문제로
// "TypeError: Load failed" 가 나는 것을 막기 위해, 앱은 이 함수를 거쳐 호출한다.
//
// 요청(JSON): { provider: "gemini"|"claude"|"openai"|"groq"|"openrouter"|"mistral"|"cerebras"|"nvidia", apiKey, model, sys, user }
// 응답(JSON): { ok: boolean, status: number, text: string, error?: string, model?: string }
//   - ok=true  → text 가 곧바로 화면에 보여 줄 답변, model 은 실제로 답한 모델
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
type Result = { status: number; text: string; model?: string };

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

// OpenAI 호환 제공자들 — 같은 요청 형식(model·messages·Bearer 키)을 쓴다.
// 모델명이 사라졌을 때를 대비해 후보를 순서대로 시도한다.
const OA_COMPAT: Record<string, { url: string; extra?: Record<string, string>; models: string[] }> = {
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    // llama-3.3-70b-versatile 은 2026-08-16 지원 종료 → gpt-oss 계열을 기본으로
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    extra: {
      'HTTP-Referer': 'https://rlaehdghks1941-oss.github.io/pickle-joint-office/',
      // 헤더 값은 ASCII 만 허용된다(한글을 넣으면 Request 생성이 실패한다)
      'X-Title': 'Joint Office'
    },
    models: ['openrouter/free', 'google/gemma-4-31b-it:free']
  },
  mistral: {
    url: 'https://api.mistral.ai/v1/chat/completions',
    models: ['mistral-small-latest']
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    models: ['gpt-4o-mini']
  },
  // Cerebras — 2026-11 기준 공유 추론 모델은 gpt-oss-120b, qwen-3.8-27b 두 개.
  // 무료 체험은 결제 수단 인증 뒤 주는 5달러 크레딧(30일)이라, 키가 살아 있는 동안만 답한다.
  cerebras: {
    url: 'https://api.cerebras.ai/v1/chat/completions',
    models: ['qwen-3.8-27b', 'gpt-oss-120b']
  },
  // NVIDIA NIM — build.nvidia.com 무료 티어(카드 불필요), OpenAI 호환이라 같은 형식으로 부른다.
  nvidia: {
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    models: ['nvidia/nemotron-3.5-lightning-30b-a3b', 'z-ai/glm-5.3-flash', 'google/gemma-3-12b-it']
  }
};

// "모델이 없다" 류의 실패만 다음 후보로 넘긴다(키 오류·한도 초과는 바로 알린다)
function isModelMissing(status: number, body: string): boolean {
  if (status === 404) return true;
  return /model_not_found|model not found|does not exist|not a valid model|invalid model|decommission|deprecated|unknown model|no such model/i.test(body);
}

async function callCompat(provider: string, apiKey: string, model: string, sys: string, user: string) {
  const cfg = OA_COMPAT[provider];
  const list: string[] = [];
  for (const m of [model, ...cfg.models]) if (m && !list.includes(m)) list.push(m);
  let last: Result = { status: 0, text: '' };
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
        ...(cfg.extra || {})
      },
      body: JSON.stringify({
        model: m,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
        temperature: 0.7
      })
    });
    const raw = await res.text();
    if (!res.ok) {
      last = { status: res.status, text: raw };
      if (isModelMissing(res.status, raw) && i < list.length - 1) continue;
      return { ...last, model: m };
    }
    try {
      const j = JSON.parse(raw);
      const ch = (j.choices || [])[0];
      const text = ((ch && ch.message && ch.message.content) || '').trim();
      // OpenRouter 는 가끔 reasoning 만 있는 응답을 준다 → 비어 있으면 다음 후보 시도
      if (!text && i < list.length - 1) { last = { status: 200, text: '' }; continue; }
      return { status: 200, text, model: m };
    } catch (_e) {
      return { status: 502, text: raw, model: m };
    }
  }
  return last;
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
    else if (OA_COMPAT[provider]) r = await callCompat(provider, apiKey, model, sys, user);
    else return json({ ok: false, status: 400, text: '', error: 'unknown provider: ' + provider }, 200);

    const ok = r.status >= 200 && r.status < 300;
    // 키가 응답 본문에 섞여 나오는 경우를 대비해 그대로 되돌리지 않는다
    const text = apiKey && r.text.includes(apiKey) ? r.text.split(apiKey).join('[key]') : r.text;
    return json({ ok, status: r.status, text, model: r.model || model, error: ok ? undefined : 'provider error' }, 200);
  } catch (e) {
    return json({ ok: false, status: 0, text: '', error: String((e && (e as Error).message) || e).slice(0, 300) }, 200);
  }
});
