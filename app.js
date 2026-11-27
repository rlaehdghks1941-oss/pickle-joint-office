/* =====================================================================
   합동실 · 공유 일정·메모·회의실 웹앱
   저장: localStorage (기본)  →  Supabase (선택)
   AI 사원: Supabase 함수(ai-proxy)를 거쳐 호출 (키는 이 기기에만 저장, 서버에 남기지 않음)
            Supabase 를 끈 기기에서는 예전처럼 브라우저에서 직접 호출
   ===================================================================== */
'use strict';

/* ---------------------------------------------------------------- 상수 */
const LS = {
  settings: 'pjo.settings.v1',
  memos: 'pjo.memos.v1',
  schedules: 'pjo.schedules.v1',
  messages: 'pjo.messages.v1',
  pickles: 'pjo.pickles.v1',
  ui: 'pjo.ui.v1'
};

const AI_STAFF = [
  { id: 'ai-chatgpt', name: 'ChatGPT', role: 'staff', kind: 'chatgpt', emoji: '💬', color: '#10a37f', provider: 'OpenAI' },
  { id: 'ai-claude',  name: 'Claude',  role: 'staff', kind: 'claude',  emoji: '🧠', color: '#d97757', provider: 'Anthropic' },
  { id: 'ai-gemini',  name: 'Gemini',  role: 'staff', kind: 'gemini',  emoji: '✨', color: '#4285f4', provider: 'Google' },
  { id: 'ai-groq',    name: 'Groq',    role: 'staff', kind: 'groq',    emoji: '⚡', color: '#ef4a26', provider: 'Groq' },
  { id: 'ai-openrouter', name: 'OpenRouter', role: 'staff', kind: 'openrouter', emoji: '🧭', color: '#8b7cf6', provider: 'OpenRouter' },
  { id: 'ai-cerebras', name: 'Cerebras', role: 'staff', kind: 'cerebras', emoji: '🚀', color: '#f97316', provider: 'Cerebras' },
  { id: 'ai-nvidia',  name: 'NVIDIA',  role: 'staff', kind: 'nvidia',  emoji: '🟩', color: '#76b900', provider: 'NVIDIA' },
  { id: 'ai-mistral', name: 'Mistral', role: 'staff', kind: 'mistral', emoji: '🌬️', color: '#ffa726', provider: 'Mistral' }
];

// OpenAI 호환 제공자(Groq·OpenRouter·Cerebras·NVIDIA·Mistral)는 같은 요청 형식을 쓴다
const OA_COMPAT_IDS = {
  'ai-groq': 'groq', 'ai-openrouter': 'openrouter', 'ai-cerebras': 'cerebras',
  'ai-nvidia': 'nvidia', 'ai-mistral': 'mistral'
};

const AI_CFG = {
  'ai-chatgpt': { label: 'ChatGPT', keyField: 'openaiKey', modelField: 'openaiModel', model: 'gpt-4o-mini' },
  'ai-claude':  { label: 'Claude',  keyField: 'anthropicKey', modelField: 'anthropicModel', model: 'claude-3-5-haiku-latest' },
  'ai-gemini':  { label: 'Gemini',  keyField: 'googleKey', modelField: 'googleModel', model: 'gemini-3.8-flash' },
  'ai-groq':    { label: 'Groq',    keyField: 'groqKey', modelField: 'groqModel', model: 'openai/gpt-oss-120b' },
  'ai-openrouter': { label: 'OpenRouter', keyField: 'openrouterKey', modelField: 'openrouterModel', model: 'openrouter/free' },
  'ai-cerebras': { label: 'Cerebras', keyField: 'cerebrasKey', modelField: 'cerebrasModel', model: 'qwen-3.8-27b' },
  'ai-nvidia': { label: 'NVIDIA', keyField: 'nvidiaKey', modelField: 'nvidiaModel', model: 'nvidia/nemotron-3.5-lightning-30b-a3b' },
  'ai-mistral': { label: 'Mistral', keyField: 'mistralKey', modelField: 'mistralModel', model: 'mistral-small-latest' }
};

// Gemini 모델명 정리 규칙
// 'models/' 접두사, 대문자, 앞뒤 공백, URL·API 키 붙여넣기 같은 실수를 앱이 먼저 바로잡는다.
// (그대로 보내면 Google 이 400 "unexpected model name format" 으로 거절한다)
const GEMINI_MODEL_RE = /^[a-z0-9][a-z0-9._-]*$/;
const RETIRED_GEMINI_MODELS = new Set([
  'gemini-2.0-flash', 'gemini-2.0-flash-001', 'gemini-2.0-flash-lite', 'gemini-2.0-flash-lite-001',
  'gemini-1.5-flash', 'gemini-1.5-flash-8b', 'gemini-1.5-flash-latest', 'gemini-1.5-pro',
  'gemini-pro', 'gemini-pro-vision'
]);
// 기본 모델이 언젠가 문을 닫아도 답이 끊기지 않게 순서대로 시도하는 후보
const GEMINI_FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-2.5-flash'];
// 모델이 없거나(404) 혼잡·한도(503·429)라 잠깐 안 될 때 다음 후보로 넘어갈 상태 코드
const GEMINI_FALLBACK_STATUS = new Set([404, 503, 429]);

function sanitizeGeminiModel(raw) {
  let m = String(raw == null ? '' : raw).trim();
  if (!m) return '';
  if (/^AIza[0-9A-Za-z_-]{10,}$/.test(m)) return ''; // API 키를 모델 칸에 넣은 경우
  if (/^https?:\/\//i.test(m) || /:generateContent/i.test(m)) {
    const hit = m.match(/models\/([A-Za-z0-9._-]+)/); // 요청 URL 통째로 붙여넣은 경우
    m = hit ? hit[1] : m.replace(/:.*$/, '').replace(/^.*\//, '').trim();
  } else {
    m = m.replace(/^models\//i, ''); // 'models/gemini-...' 접두사 제거
  }
  m = m.trim().toLowerCase();
  if (!GEMINI_MODEL_RE.test(m)) return '';
  if (!/^(gemini|gemma)-/.test(m)) return ''; // 다른 회사 모델명이 섞인 경우
  if (RETIRED_GEMINI_MODELS.has(m)) return ''; // 이미 문을 닫은 모델
  return m;
}
function geminiModelPlan(raw) {
  const chosen = sanitizeGeminiModel(raw);
  const list = chosen ? [chosen] : [];
  for (const m of GEMINI_FALLBACK_MODELS) if (!list.includes(m)) list.push(m);
  return { chosen, list };
}
function googleErrorHint(status, body) {
  const b = String(body || '');
  if (/API_KEY_INVALID|API key not valid/i.test(b)) return 'Google API 키가 올바르지 않습니다. ⚙️ 설정 → Gemini 의 API 키 칸에 aistudio.google.com 에서 발급한 AIza… 키를 넣어 주세요.';
  if (status === 403) return 'Google 키 권한이 막혀 있습니다(403). 키를 발급한 프로젝트에서 Generative Language API 사용 설정을 확인해 주세요.';
  if (status === 503) return '현재 해당 Gemini 모델에 요청이 몰려 일시적으로 혼잡합니다. 잠시 후 다시 시도하거나 다른 모델(예: gemini-3.5-flash-lite)을 선택해 주세요.';
  if (status === 429) return 'Gemini 무료 사용량 한도를 넘었습니다(429). 잠시 뒤 다시 시도해 주세요.';
  if (status === 404) return 'Gemini 모델을 찾지 못했습니다(404). 모델명 칸을 비워 두면 기본 모델로 답합니다.';
  if (/unexpected model name format/i.test(b)) return '모델명 형식이 올바르지 않습니다. 모델명은 비워 두거나 gemini-3.8-flash 처럼 정확히 적어 주세요.';
  return 'Google ' + status + ' ' + b.replace(/\s+/g, ' ').trim().slice(0, 200);
}

const STATUS_LABEL = { planned: '예정', doing: '진행 중', done: '완료' };
const KIND_LABEL = { leader: '팀장', pickle: '피클', chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', groq: 'Groq', openrouter: 'OpenRouter', cerebras: 'Cerebras', nvidia: 'NVIDIA', mistral: 'Mistral' };
const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

// 합동실 공용 백엔드 (Supabase · 무료 플랜 · Northeast Asia/서울 ap-northeast-2)
// 아래 두 값은 공개용 키입니다(anon/publishable). service_role 키는 절대 넣지 마세요.
const SUPABASE_DEFAULT = {
  url: 'https://rjidlzdvsfzyjkojjdfa.supabase.co',
  key: 'sb_publishable_iY4kftHEdDJ5MgGgeLgKxQ_pp33KAen'
};

const SETTINGS_DEFAULT = {
  leaderName: '김동환',
  openaiKey: '', openaiModel: 'gpt-4o-mini',
  anthropicKey: '', anthropicModel: 'claude-3-5-haiku-latest',
  googleKey: '', googleModel: 'gemini-3.8-flash',
  groqKey: '', groqModel: 'openai/gpt-oss-120b',
  openrouterKey: '', openrouterModel: 'openrouter/free',
  cerebrasKey: '', cerebrasModel: 'qwen-3.8-27b',
  nvidiaKey: '', nvidiaModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
  mistralKey: '', mistralModel: 'mistral-small-latest',
  // 사원 활성화: true/false 로 직접 정한 사원만 값이 있고, 값이 없는 사원은 '키가 있으면 켜짐'으로 본다.
  enabledStaff: {},
  sbUrl: SUPABASE_DEFAULT.url, sbKey: SUPABASE_DEFAULT.key
};

const TABLES = ['memos', 'schedules', 'messages'];

/* ---------------------------------------------------------------- 상태 */
const state = {
  settings: { ...SETTINGS_DEFAULT },
  memos: [],
  schedules: [],
  messages: [],
  pickles: [],
  sb: { on: false, url: '', key: '' },
  typing: new Set(),
  polling: null,
  ui: {
    view: 'schedule',
    schedView: 'calendar',
    cal: { y: new Date().getFullYear(), m: new Date().getMonth() },
    schedFilter: 'all',
    memoFilter: 'all',
    memoKind: 'memo',
    hideDone: false
  }
};

/* ---------------------------------------------------------------- 유틸 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad2 = (n) => String(n).padStart(2, '0');
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dateStr(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function todayStr() { return dateStr(new Date()); }
function parseDate(s) { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1, 12); }

function dayLabel(s, withYear = false) {
  const d = parseDate(s);
  return `${withYear ? d.getFullYear() + '년 ' : ''}${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAY[d.getDay()]})`;
}

function timeAgo(iso) {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60e3) return '방금';
  if (diff < 3600e3) return `${Math.floor(diff / 60e3)}분 전`;
  if (diff < 86400e3) return `${Math.floor(diff / 3600e3)}시간 전`;
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function clock(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/* ---------------------------------------------------------------- 명부 */
function leader() {
  return {
    id: 'leader', name: state.settings.leaderName || '김동환', role: 'leader',
    kind: 'leader', emoji: '👔', color: '#22394a', status: 'online'
  };
}
function members() { return [leader(), ...state.pickles, ...activeAIStaff()]; }
// 꺼 놓은 사원의 예전 메시지·일정도 이름표를 읽어야 하므로, 찾기는 전체 AI 사원까지 본다
function memberById(id) {
  return members().find((m) => m.id === id) || AI_STAFF.find((m) => m.id === id) || null;
}
function hasKey(id) { const c = AI_CFG[id]; return !!(c && (state.settings[c.keyField] || '').trim()); }

// 사원 활성화(대화창에 표시)
// 설정에서 직접 켜고 끈 값이 있으면 그것을 따르고, 정한 적이 없으면 '키가 있으면 표시'다.
// (키를 넣은 사원은 그대로 보이고, 키 없는 사원은 명부·멘션·드롭다운에서 빠져 방이 깔끔해진다)
function isStaffEnabled(id) {
  const map = state.settings.enabledStaff || {};
  const v = map[id];
  if (v === true || v === false) return v;
  return hasKey(id);
}
function activeAIStaff() { return AI_STAFF.filter((m) => isStaffEnabled(m.id)); }
function setStaffEnabled(id, on) {
  if (!state.settings.enabledStaff) state.settings.enabledStaff = {};
  state.settings.enabledStaff[id] = !!on;
}

function staffStatus(m) {
  if (m.role === 'leader') return 'online';
  if (AI_CFG[m.id]) return isStaffEnabled(m.id) && hasKey(m.id) ? 'ready' : 'off';
  return 'ready';
}

/* ---------------------------------------------------------------- 저장 */
function loadLocal() {
  try { state.settings = { ...SETTINGS_DEFAULT, ...(JSON.parse(localStorage.getItem(LS.settings) || '{}')) }; } catch (e) { /* ignore */ }
  // 예전에 빈 값으로 저장된 기기도 공용 보드에 바로 붙도록 기본값을 채워 준다
  if (!state.settings.sbUrl) state.settings.sbUrl = SUPABASE_DEFAULT.url;
  if (!state.settings.sbKey) state.settings.sbKey = SUPABASE_DEFAULT.key;
  // 예전 기본값(gemini-2.0-flash 등)이나 잘못 입력된 모델명이 저장돼 있으면 지금 기본값으로 되돌린다
  state.settings.googleModel = sanitizeGeminiModel(state.settings.googleModel) || AI_CFG['ai-gemini'].model;
  // 사원 활성화 값은 객체로만 쓴다(예전 저장값이 깨져 있어도 초기화)
  if (!state.settings.enabledStaff || typeof state.settings.enabledStaff !== 'object' || Array.isArray(state.settings.enabledStaff)) {
    state.settings.enabledStaff = {};
  }
  state.memos = safeParse(LS.memos, []);
  state.schedules = safeParse(LS.schedules, []);
  state.messages = safeParse(LS.messages, []);
  state.pickles = safeParse(LS.pickles, [{ id: 'pickle-koko', name: '코코', role: 'staff', kind: 'pickle', emoji: '🍀', color: '#7c5cff' }]);
}
function safeParse(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(v) ? v : fallback; } catch (e) { return fallback; }
}
function saveLocal() {
  try {
    localStorage.setItem(LS.memos, JSON.stringify(state.memos));
    localStorage.setItem(LS.schedules, JSON.stringify(state.schedules));
    localStorage.setItem(LS.messages, JSON.stringify(state.messages));
    localStorage.setItem(LS.pickles, JSON.stringify(state.pickles));
  } catch (e) { toast('이 브라우저에 저장하지 못했어요 (용량 초과일 수 있어요)'); }
}
function saveSettings() {
  try { localStorage.setItem(LS.settings, JSON.stringify(state.settings)); } catch (e) { /* ignore */ }
}

/* ---------------------------------------------------------------- Supabase */
async function sbFetch(path, opts = {}) {
  const base = state.sb.url.replace(/\/+$/, '');
  const headers = Object.assign({
    apikey: state.sb.key,
    Authorization: 'Bearer ' + state.sb.key,
    'Content-Type': 'application/json'
  }, opts.headers || {});
  const res = await fetch(base + '/rest/v1' + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body)
  });
  if (!res.ok) {
    const txt = (await res.text().catch(() => '')) || res.statusText;
    throw new Error(`${res.status} ${txt.slice(0, 220)}`);
  }
  if (res.status === 204) return null;
  const txt = await res.text();
  return txt ? JSON.parse(txt) : null;
}

async function connectSupabase({ silent = false } = {}) {
  const url = (state.settings.sbUrl || '').trim();
  const key = (state.settings.sbKey || '').trim();
  if (!url || !key) { disconnectSupabase(); return false; }

  state.sb = { on: true, url, key };
  try {
    const remote = {};
    for (const t of TABLES) remote[t] = await sbFetch(`/${t}?select=*&order=created_at.asc&limit=2000`) || [];

    // 원격이 비어 있고 이 기기에 내용이 있으면 올려서 시작
    const seeded = [];
    for (const t of TABLES) {
      if (remote[t].length === 0 && state[t].length > 0) {
        await sbFetch(`/${t}`, { method: 'POST', body: state[t], headers: { Prefer: 'return=minimal' } });
        remote[t] = state[t].slice();
        seeded.push(t);
      }
    }

    for (const t of TABLES) state[t] = remote[t];
    await pushMembers();

    saveLocal();
    updateSyncPill();
    renderAll();
    startPolling();
    if (!silent) toast(seeded.length ? '☁️ Supabase 연결 완료 · 이 기기 내용을 서버로 올렸어요' : '☁️ Supabase 연결 완료 · 이제 다른 기기와 함께 써요');
    setSbStatus('ok', `연결됨 · ${url.replace(/^https?:\/\//, '')}`);
    return true;
  } catch (e) {
    state.sb = { on: false, url: '', key: '' };
    stopPolling();
    updateSyncPill();
    renderAll();
    setSbStatus('bad', '연결 실패: ' + e.message);
    if (!silent) toast('☁️ 연결 실패 · URL·키와 테이블을 확인해 주세요');
    return false;
  }
}

function disconnectSupabase() {
  state.sb = { on: false, url: '', key: '' };
  stopPolling();
  updateSyncPill();
  setSbStatus('', '아직 연결되지 않았어요.');
}

async function pushMembers() {
  if (!state.sb.on) return;
  // 명부 참고용 표에는 꺼 둔 AI 사원도 status 'off' 로 올린다(다른 피클이 누가 있는지 볼 수 있게)
  const rows = [leader(), ...state.pickles, ...AI_STAFF].map((m) => ({
    id: m.id, name: m.name, role: m.role, kind: m.kind,
    emoji: m.emoji, color: m.color, status: staffStatus(m)
  }));
  try {
    await sbFetch('/members?on_conflict=id', {
      method: 'POST', body: rows,
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }
    });
  } catch (e) { /* members 는 참고용이라 실패해도 계속 */ }
}

function startPolling() {
  stopPolling();
  state.polling = setInterval(pullRemote, 7000);
}
function stopPolling() {
  if (state.polling) { clearInterval(state.polling); state.polling = null; }
}
async function pullRemote() {
  if (!state.sb.on || document.hidden) return;
  try {
    const next = {};
    for (const t of TABLES) next[t] = await sbFetch(`/${t}?select=*&order=created_at.asc&limit=2000`) || [];
    let changed = false;
    for (const t of TABLES) {
      if (stableString(next[t]) !== stableString(state[t])) { state[t] = next[t]; changed = true; }
    }
    if (changed) { saveLocal(); renderAll(); }
  } catch (e) { /* 조용히 넘어가고 다음 주기에 재시도 */ }
}

// 컬럼 순서 차이 때문에 같은 데이터가 계속 '변경됨'으로 보이지 않도록 키를 정렬해 비교
function stableString(arr) {
  return JSON.stringify((arr || []).map((o) => Object.keys(o).sort().reduce((acc, k) => { acc[k] = o[k]; return acc; }, {})));
}

async function dbInsert(table, row) {
  state[table].push(row);
  saveLocal(); renderAll();
  if (!state.sb.on) return true;
  try {
    await sbFetch('/' + table, { method: 'POST', body: [row], headers: { Prefer: 'return=minimal' } });
    return true;
  } catch (e) {
    toast('☁️ 서버 저장 실패 · 이 기기에는 저장됐어요');
    return false;
  }
}
async function dbUpdate(table, id, patch) {
  const item = state[table].find((x) => x.id === id);
  if (!item) return;
  Object.assign(item, patch);
  saveLocal(); renderAll();
  if (!state.sb.on) return;
  try {
    await sbFetch(`/${table}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: patch, headers: { Prefer: 'return=minimal' } });
  } catch (e) { toast('☁️ 서버 수정 실패 · 이 기기에는 반영됐어요'); }
}
async function dbDelete(table, id) {
  state[table] = state[table].filter((x) => x.id !== id);
  saveLocal(); renderAll();
  if (!state.sb.on) return;
  try {
    await sbFetch(`/${table}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
  } catch (e) { toast('☁️ 서버 삭제 실패 · 새로고침하면 다시 나타날 수 있어요'); }
}

/* ---------------------------------------------------------------- 렌더 공통 */
function renderAll() {
  renderStats();
  renderMembers();
  renderSelects();
  renderSchedule();
  renderMemo();
  renderChat();
  updateBrand();
  updateSyncPill();
}

function updateBrand() {
  $('#brandSub').textContent = `팀장 ${state.settings.leaderName || '김동환'} · AI 사원 합동 오피스`;
  $('#footMode').textContent = state.sb.on ? 'Supabase 공유 저장 모드' : '이 기기 저장 모드 (localStorage)';
}

function updateSyncPill() {
  const pill = $('#syncPill');
  if (!pill) return;
  if (state.sb.on) { pill.textContent = '☁️ Supabase 공유 중'; pill.className = 'pill pill-cloud'; }
  else { pill.textContent = '💾 이 기기에 저장'; pill.className = 'pill pill-local'; }
}

function avatarHTML(m, size) {
  const color = m.color || '#8b8175';
  return `<span class="avatar" style="background:${esc(color)}22;box-shadow:inset 0 0 0 1.5px ${esc(color)}55">${esc(m.emoji || '🙂')}</span>`;
}

/* ---------------------------------------------------------------- 요약 */
function openTodos() { return state.memos.filter((m) => m.kind === 'todo' && !m.done); }
function schedulesOn(dateS) { return state.schedules.filter((s) => s.date === dateS); }

function renderStats() {
  const today = todayStr();
  const todaySched = schedulesOn(today);
  const open = openTodos();
  const doing = todaySched.filter((s) => s.status === 'doing').length;
  const items = [
    { b: `${todaySched.length}건`, s: `오늘 · ${dayLabel(today)}`, cls: doing ? 'is-warn' : '' },
    { b: `${open.length}개`, s: '미완료 할 일', cls: open.length ? 'is-warn' : 'is-ok' },
    { b: `${state.schedules.length}건`, s: '전체 등록 일정', cls: '' },
    { b: `${members().length}명`, s: '함께하는 사원', cls: '' }
  ];
  $('#stats').innerHTML = items.map((i) => `<div class="stat ${i.cls}"><b>${esc(i.b)}</b><span>${esc(i.s)}</span></div>`).join('');
}

/* ---------------------------------------------------------------- 명부 */
function renderMembers() {
  const strip = $('#membersStrip');
  const list = members();
  strip.innerHTML = list.map((m) => {
    const status = staffStatus(m);
    const roleText = m.role === 'leader'
      ? '팀장 · 재실'
      : (AI_CFG[m.id] ? `AI 사원 · ${hasKey(m.id) ? '대기 중' : '키 필요'}` : '피클 사원 · 대기 중');
    const badge = m.role === 'leader'
      ? '<span class="badge badge-leader">팀장</span>'
      : `<span class="badge badge-staff">사원</span>`;
    return `<button class="member ${m.role === 'leader' ? 'is-leader' : ''}" type="button" data-member="${esc(m.id)}" title="${esc(m.name)}">
      <span class="avatar" style="background:${esc(m.color)}22;box-shadow:inset 0 0 0 1.5px ${esc(m.color)}55">
        ${esc(m.emoji || '🙂')}<span class="presence ${status === 'online' ? '' : status}"></span>
      </span>
      <span class="member-meta">
        <span class="member-name">${esc(m.name)} ${badge}</span>
        <span class="member-role">${esc(roleText)}</span>
      </span>
    </button>`;
  }).join('');
}

function renderSelects() {
  // 사라진 사원이 필터에 남아 있으면 전체로 되돌린다
  const all = members().map((m) => m.id);
  if (state.ui.schedFilter !== 'all' && !all.includes(state.ui.schedFilter)) state.ui.schedFilter = 'all';
  if (state.ui.memoFilter !== 'all' && !all.includes(state.ui.memoFilter)) state.ui.memoFilter = 'all';

  const authorSel = $('#memoAuthor');
  const keep = authorSel.value;
  authorSel.innerHTML = members().map((m) => `<option value="${esc(m.id)}">${esc(m.emoji)} ${esc(m.name)}${m.role === 'leader' ? ' (팀장)' : ''}</option>`).join('');
  authorSel.value = members().some((m) => m.id === keep) ? keep : 'leader';

  const assigneeSel = $('#schedAssignee');
  const keepA = assigneeSel.value;
  assigneeSel.innerHTML = members().map((m) => `<option value="${esc(m.id)}">${esc(m.emoji)} ${esc(m.name)}</option>`).join('');
  if (keepA && members().some((m) => m.id === keepA)) assigneeSel.value = keepA;

  // 필터 칩
  const chip = (id, label, active) => `<button class="chip ${active ? 'is-active' : ''}" type="button" data-filter-sched="${esc(id)}">${label}</button>`;
  $('#schedFilter').innerHTML = [chip('all', '전체', state.ui.schedFilter === 'all')]
    .concat(members().map((m) => chip(m.id, `${esc(m.emoji)} ${esc(m.name)}`, state.ui.schedFilter === m.id))).join('');

  const mchip = (id, label, active) => `<button class="chip ${active ? 'is-active' : ''}" type="button" data-filter-memo="${esc(id)}">${label}</button>`;
  $('#memoFilter').innerHTML = [mchip('all', '전체', state.ui.memoFilter === 'all')]
    .concat(members().map((m) => mchip(m.id, `${esc(m.emoji)} ${esc(m.name)}`, state.ui.memoFilter === m.id))).join('');

  // 멘션 칩 — 켜 둔 사원만 보인다(꺼진 사원은 명부·칩·전체 소집에서 빠진다)
  const active = activeAIStaff();
  $('#mentionRow').innerHTML = active.map((m) =>
    `<button class="chip" type="button" data-mention="${esc(m.name)}" style="border-color:${esc(m.color)}55">${esc(m.emoji)} @${esc(m.name)}</button>`
  ).join('') + (active.length
    ? `<button class="chip" type="button" data-mention="전체">📣 전체 소집</button>
       <button class="chip chip-talk" type="button" data-discuss="1">🤝 합동 토론</button>`
    : `<button class="chip" type="button" data-open-settings="1">⚙️ 사원 켜기</button>`);
}

/* ---------------------------------------------------------------- 일정 */
function filteredSchedules() {
  const f = state.ui.schedFilter;
  return state.schedules.filter((s) => f === 'all' || s.assignee_id === f);
}
function sortSchedules(list) {
  return list.slice().sort((a, b) => (a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')));
}

function renderSchedule() {
  $('#calendarWrap').classList.toggle('hidden', state.ui.schedView !== 'calendar');
  $('#timelineWrap').classList.toggle('hidden', state.ui.schedView === 'calendar');
  $$('[data-sched-view]').forEach((b) => b.classList.toggle('is-active', b.dataset.schedView === state.ui.schedView));
  renderCalendar();
  renderTimeline();
}

function renderCalendar() {
  const { y, m } = state.ui.cal;
  $('#monthLabel').textContent = `${y}년 ${m + 1}월`;
  $('#calHead').innerHTML = WEEKDAY.map((d) => `<div>${d}</div>`).join('');

  const first = new Date(y, m, 1, 12);
  const startDow = first.getDay();
  const daysInMonth = new Date(y, m + 1, 0, 12).getDate();
  const daysInPrev = new Date(y, m, 0, 12).getDate();
  const total = Math.ceil((startDow + daysInMonth) / 7) * 7;
  const today = todayStr();
  const list = filteredSchedules();

  let html = '';
  for (let i = 0; i < total; i++) {
    const dayOffset = i - startDow + 1;
    let cy = y, cm = m, cd = dayOffset, out = false;
    if (dayOffset < 1) { out = true; cd = daysInPrev + dayOffset; cm = m - 1; if (cm < 0) { cm = 11; cy = y - 1; } }
    else if (dayOffset > daysInMonth) { out = true; cd = dayOffset - daysInMonth; cm = m + 1; if (cm > 11) { cm = 0; cy = y + 1; } }
    const ds = `${cy}-${pad2(cm + 1)}-${pad2(cd)}`;
    const dow = i % 7;
    const dayList = sortSchedules(list.filter((s) => s.date === ds));
    const shown = dayList.slice(0, 3);
    const cls = ['cal-cell', out ? 'out' : '', ds === today ? 'today' : '', dow === 0 ? 'sun' : '', dow === 6 ? 'sat' : ''].join(' ');
    html += `<div class="${cls}" data-date="${ds}">
      <span class="cal-num">${cd}</span>
      ${shown.map((s) => `<span class="evt ${s.status === 'done' ? 'is-done' : ''}" data-evt="${esc(s.id)}"
          style="border-left-color:${esc(s.assignee_color || '#22394a')};background:${esc(s.assignee_color || '#22394a')}18;color:${esc(s.assignee_color || '#22394a')}">
          ${s.time ? `<span class="evt-time">${esc(s.time)}</span>` : ''}${esc(s.title)}
        </span>`).join('')}
      ${dayList.length > 3 ? `<span class="more-evt">+${dayList.length - 3}개 더</span>` : ''}
    </div>`;
  }
  $('#calGrid').innerHTML = html;
}

function renderTimeline() {
  const list = sortSchedules(filteredSchedules());
  const wrap = $('#timelineWrap');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty">아직 등록된 일정이 없어요.<br/>‘+ 일정 추가’로 첫 일정을 만들어 보세요.</div>`;
    return;
  }
  const byDate = new Map();
  list.forEach((s) => { if (!byDate.has(s.date)) byDate.set(s.date, []); byDate.get(s.date).push(s); });
  const today = todayStr();
  let html = '';
  for (const [ds, items] of byDate) {
    const isPast = ds < today;
    html += `<div class="tl-day">
      <div class="tl-day-head">
        <strong>${esc(dayLabel(ds))}</strong>
        ${ds === today ? '<span class="today-tag">오늘</span>' : (isPast ? '<em>지난 일정</em>' : '')}
        <em>${items.length}건</em>
      </div>
      ${items.map((s) => `<div class="tl-item ${s.status === 'done' ? 'is-done' : ''}" data-evt="${esc(s.id)}" style="border-left-color:${esc(s.assignee_color || '#22394a')}">
        <div class="tl-time">${s.time ? esc(s.time) : '종일'}</div>
        <div class="tl-main">
          <div class="tl-title">${esc(s.title)}</div>
          <div class="tl-sub">${esc(s.assignee_emoji || '🙂')} ${esc(s.assignee_name || '미지정')} · <span class="status status-${esc(s.status)}">${esc(STATUS_LABEL[s.status] || '예정')}</span></div>
          ${s.note ? `<div class="tl-note">${esc(s.note)}</div>` : ''}
        </div>
      </div>`).join('')}
    </div>`;
  }
  wrap.innerHTML = html;
}

function openScheduleModal(id, presetDate) {
  const form = $('#scheduleForm');
  form.reset();
  renderSelects();
  const item = id ? state.schedules.find((s) => s.id === id) : null;
  $('#scheduleModalTitle').textContent = item ? '일정 수정' : '일정 추가';
  $('#schedId').value = item ? item.id : '';
  $('#schedTitle').value = item ? item.title : '';
  $('#schedDate').value = item ? item.date : (presetDate || todayStr());
  $('#schedTime').value = item ? (item.time || '') : '';
  $('#schedStatus').value = item ? item.status : 'planned';
  const who = item ? item.assignee_id : 'leader';
  // 담당 사원을 꺼 둔 경우에도 수정할 때 담당자가 팀장으로 바뀌지 않도록 그 사원을 한 줄 넣어 둔다
  const sel = $('#schedAssignee');
  if (who && !members().some((m) => m.id === who)) {
    const extra = memberById(who) || { id: who, name: item.assignee_name || '이전 담당', emoji: item.assignee_emoji || '🙂' };
    const opt = document.createElement('option');
    opt.value = who;
    opt.textContent = `${extra.emoji || '🙂'} ${extra.name} (꺼짐)`;
    sel.appendChild(opt);
  }
  if (members().some((m) => m.id === who) || (item && who)) sel.value = who;
  $('#schedNote').value = item ? (item.note || '') : '';
  $('#btnDeleteSchedule').classList.toggle('hidden', !item);
  openModal('scheduleModal');
  setTimeout(() => $('#schedTitle').focus(), 60);
}

async function submitSchedule(ev) {
  ev.preventDefault();
  const id = $('#schedId').value;
  const title = $('#schedTitle').value.trim();
  if (!title) { toast('일정 제목을 입력해 주세요'); $('#schedTitle').focus(); return; }
  const m = memberById($('#schedAssignee').value) || leader();
  const patch = {
    title,
    date: $('#schedDate').value || todayStr(),
    time: $('#schedTime').value || '',
    assignee_id: m.id,
    assignee_name: m.name,
    assignee_emoji: m.emoji,
    assignee_color: m.color,
    status: $('#schedStatus').value,
    note: $('#schedNote').value.trim()
  };
  if (id) await dbUpdate('schedules', id, patch);
  else await dbInsert('schedules', { id: uid(), ...patch, created_by: 'leader', created_at: new Date().toISOString() });
  closeModal('scheduleModal');
  toast(id ? '일정을 수정했어요' : '일정을 추가했어요');
}

async function deleteSchedule() {
  const id = $('#schedId').value;
  if (!id) return;
  if (!confirm('이 일정을 삭제할까요?')) return;
  await dbDelete('schedules', id);
  closeModal('scheduleModal');
  toast('일정을 삭제했어요');
}

/* ---------------------------------------------------------------- 메모 */
function renderMemo() {
  const f = state.ui.memoFilter;
  let list = state.memos.filter((m) => f === 'all' || m.author_id === f);
  if (state.ui.hideDone) list = list.filter((m) => !m.done);
  list = list.slice().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  $('#hideDone').checked = state.ui.hideDone;
  $$('[data-memo-kind]').forEach((b) => b.classList.toggle('is-active', b.dataset.memoKind === state.ui.memoKind));

  const wrap = $('#memoList');
  if (!list.length) {
    wrap.innerHTML = `<div class="empty" style="grid-column:1/-1">아직 메모가 없어요. 위에서 첫 메모를 남겨 보세요.</div>`;
    return;
  }
  wrap.innerHTML = list.map((m) => {
    const isTodo = m.kind === 'todo';
    return `<article class="memo ${m.done ? 'is-done' : ''}" style="--mc:${esc(m.author_color || '#c8bda9')}">
      <div class="memo-head">
        <span class="avatar" style="background:${esc(m.author_color || '#8b8175')}22;box-shadow:inset 0 0 0 1.5px ${esc(m.author_color || '#8b8175')}55">${esc(m.author_emoji || '🙂')}</span>
        <span class="memo-who">${esc(m.author_name || '사원')}
          ${m.author_kind === 'leader' ? '<span class="badge badge-leader">팀장</span>' : '<span class="badge badge-staff">사원</span>'}
          ${isTodo ? '<span class="badge badge-kind">할 일</span>' : ''}
        </span>
        <span class="memo-time">${esc(timeAgo(m.created_at))}</span>
      </div>
      <div class="memo-body">${esc(m.text)}</div>
      <div class="memo-foot">
        ${isTodo ? `<label class="check"><input type="checkbox" data-toggle-memo="${esc(m.id)}" ${m.done ? 'checked' : ''}/> ${m.done ? '완료' : '완료 표시'}</label>` : '<span class="hint">공유 메모</span>'}
        <button class="memo-del" type="button" data-del-memo="${esc(m.id)}">삭제</button>
      </div>
    </article>`;
  }).join('');
}

async function addMemo() {
  const text = $('#memoText').value.trim();
  if (!text) { $('#memoText').focus(); return; }
  const who = memberById($('#memoAuthor').value) || leader();
  const row = {
    id: uid(),
    kind: state.ui.memoKind,
    text,
    done: false,
    done_at: null,
    author_id: who.id,
    author_name: who.name,
    author_kind: who.kind,
    author_emoji: who.emoji,
    author_color: who.color,
    created_at: new Date().toISOString()
  };
  $('#memoText').value = '';
  await dbInsert('memos', row);
  toast(state.ui.memoKind === 'todo' ? '할 일을 등록했어요' : '메모를 남겼어요');
}

/* ---------------------------------------------------------------- 회의실 */
function renderChat() {
  const log = $('#chatLog');
  const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const msgs = state.messages.slice().sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

  let html = '';
  if (!msgs.length) {
    const names = activeAIStaff().map((m) => `<b>@${esc(m.name)}</b>`).join('·');
    html += `<div class="msg is-system"><div class="msg-bubble">🏢 <b>합동실</b>에 오신 걸 환영합니다.<br/>
      ${names
        ? `팀장님은 사원들에게 일을 나눠 주고, ${names} 를 부르면 그 자리에서 답합니다.`
        : '아직 켜 둔 AI 사원이 없어요. <b>⚙️ 설정</b>에서 쓰고 싶은 사원을 켜면 여기서 부를 수 있어요.'}<br/>
      다른 피클은 <b>🔗 연동 가이드</b>의 방법으로 이 방과 보드에 함께할 수 있어요.<br/>
      마음에 들지 않는 메시지는 말풍선의 <b>×</b> 로 지울 수 있어요.</div></div>`;
  }
  for (const msg of msgs) html += messageHTML(msg);
  for (const id of state.typing) {
    const m = memberById(id) || AI_STAFF.find((x) => x.id === id);
    if (m) html += typingHTML(m);
  }
  log.innerHTML = html;

  const sub = $('#chatSub');
  const active = activeAIStaff();
  const ready = active.filter((m) => hasKey(m.id)).map((m) => m.name);
  sub.textContent = !active.length
    ? '⚙️ 설정에서 AI 사원을 켜면 이 방에서 부를 수 있어요'
    : ready.length
      ? `API 키 연결됨: ${ready.join(' · ')}${ready.length < active.length ? ' · 나머지는 데모 응답' : ''}`
      : '켜 둔 사원에 키가 없어 데모 응답으로 대화를 연습할 수 있어요';

  if (nearBottom) log.scrollTop = log.scrollHeight;
}

function messageHTML(m) {
  const isLeader = m.role === 'leader';
  if (m.kind === 'system') {
    return `<div class="msg is-system"><div class="msg-bubble">${esc(m.text)}</div></div>`;
  }
  return `<div class="msg ${isLeader ? 'is-leader' : ''}">
    <span class="avatar" style="background:${esc(m.author_color || '#8b8175')}22;box-shadow:inset 0 0 0 1.5px ${esc(m.author_color || '#8b8175')}55">${esc(m.author_emoji || '🙂')}</span>
    <div>
      <div class="msg-head">
        <span class="msg-name">${esc(m.author_name || '사원')}${isLeader ? ' <span class="badge badge-leader">팀장</span>' : ' <span class="badge badge-staff">사원</span>'}</span>
        <span class="msg-time">${esc(clock(m.created_at))}</span>
        <button class="msg-del" type="button" data-del-msg="${esc(m.id)}" title="이 메시지 지우기" aria-label="메시지 삭제">×</button>
      </div>
      <div class="msg-bubble">${esc(m.text)}</div>
    </div>
  </div>`;
}
function typingHTML(m) {
  return `<div class="msg typing">
    <span class="avatar" style="background:${esc(m.color || '#8b8175')}22;box-shadow:inset 0 0 0 1.5px ${esc(m.color || '#8b8175')}55">${esc(m.emoji || '🙂')}</span>
    <div class="msg-bubble"><span class="dots"><span></span><span></span><span></span></span> ${esc(m.name)} 입력 중…</div>
  </div>`;
}

async function postMessage({ text, author, kind }) {
  const m = author || leader();
  const row = {
    id: uid(),
    text,
    author_id: m.id,
    author_name: m.name,
    author_kind: m.kind,
    author_emoji: m.emoji,
    author_color: m.color,
    role: m.role === 'leader' ? 'leader' : 'staff',
    kind: kind || 'chat',
    created_at: new Date().toISOString()
  };
  await dbInsert('messages', row);
  return row;
}

function detectMentions(text) {
  const t = text.toLowerCase();
  const ids = [];
  if (/@\s*(chatgpt|챗gpt|챗지피티|gpt)/i.test(t)) ids.push('ai-chatgpt');
  if (/@\s*(claude|클로드)/i.test(t)) ids.push('ai-claude');
  if (/@\s*(gemini|제미나이)/i.test(t)) ids.push('ai-gemini');
  if (/@\s*(groq|그록|그로크)/i.test(t)) ids.push('ai-groq');
  if (/@\s*(openrouter|오픈라우터)/i.test(t)) ids.push('ai-openrouter');
  if (/@\s*(cerebras|세레브라스|세레브라)/i.test(t)) ids.push('ai-cerebras');
  if (/@\s*(nvidia|엔비디아)/i.test(t)) ids.push('ai-nvidia');
  if (/@\s*(mistral|미스트랄)/i.test(t)) ids.push('ai-mistral');
  return ids;
}

async function sendChat(rawText) {
  const text = (rawText ?? $('#chatInput').value).trim();
  if (!text) return;
  $('#chatInput').value = '';
  autoGrow($('#chatInput'));
  const found = detectMentions(text);
  const targets = found.filter(isStaffEnabled);
  await postMessage({ text, author: leader() });
  if (found.length && !targets.length) {
    toast('꺼 둔 사원이에요 · ⚙️ 설정에서 켜면 답해요');
    return;
  }
  if (targets.length) invokeStaff(targets, text);
}

async function summonAll() {
  if (discussion.running) { toast('합동 토론이 끝난 뒤에 소집해 주세요'); return; }
  const box = $('#chatInput');
  const typed = box.value.trim();
  const text = typed || '📣 전체 소집합니다. 각자 담당 관점에서 지금 보드 기준으로 확인할 일과 제안을 한 번씩 말해 주세요.';
  const targets = summonTargets();
  if (!targets.length) {
    // 켜 둔 사원이 없으면 부를 상대가 없다 → 빈 소집 메시지를 남기지 않는다
    toast('⚙️ 설정에서 AI 사원을 먼저 켜 주세요');
    openSettings();
    return;
  }
  box.value = '';
  autoGrow(box);
  await postMessage({ text, author: leader() });
  invokeStaff(targets, text);
}

// 전체 소집은 '켜 둔 사원'만 부른다(꺼 둔 사원은 빠진다).
// 켜 둔 사원에 키가 하나도 없으면 그 사원들로 데모 응답을 보여 준다.
function summonTargets() {
  const active = activeAIStaff().map((m) => m.id);
  const ready = active.filter((id) => hasKey(id));
  return ready.length ? ready : active;
}

/* ---------------------------------------------------------------- 합동 토론 */
// 사원들이 한 명씩 이어 말하는 릴레이 토론.
// 2026-11-28 개편: 항목 나열 보고서가 아니라, 회의실에서 동료끼리 주고받는 대화(티키타카)로 바꿨다.
// 앞사람의 답변이 곧바로 방에 올라가고(실시간), 다음 사원의 프롬프트에는 그 답까지 포함된
// 최신 대화가 들어간다. 무료 한도(429)를 피하려고 사원 사이에 잠깐 쉬며 순서대로 부른다.
const discussion = { running: false, stop: false, topic: '' };

// 발언 순서 짜기
//  1명   : 그 사원이 한 번에 마무리까지
//  2~3명 : 1라운드(모두 한 번씩) → 첫 발언자가 한 번 더 짧게 마무리 = 1.5라운드 (진짜 주고받는 느낌)
//  4명~  : 1라운드, 마지막 발언자가 대화체로 마무리 + 짧은 📋 정리
function talkPlan(targets) {
  const n = targets.length;
  if (!n) return [];
  if (n === 1) return [{ id: targets[0], round: 1, order: 1, wrap: true }];
  const turns = targets.map((id, i) => ({ id, round: 1, order: i + 1, wrap: n > 3 && i === n - 1 }));
  if (n <= 3) turns.push({ id: targets[0], round: 2, order: n + 1, wrap: true });
  return turns;
}

function updateDiscussButton() {
  const btn = $('#btnDiscuss');
  if (!btn) return;
  // 아이콘은 항상 보이고 글자는 넓은 화면에서만(버튼 안 span) — 휴대폰에서는 아이콘만 남는다
  btn.innerHTML = discussion.running
    ? '⏹<span class="btn-label"> 중단</span>'
    : '🤝<span class="btn-label"> 합동 토론</span>';
  btn.classList.toggle('is-running', discussion.running);
  const sum = $('#btnSummonAll');
  if (sum) sum.disabled = discussion.running; // 토론 중에 전원 소집이 끼어들지 않게
}

function latestLeaderText() {
  const last = state.messages.filter((m) => m.role === 'leader' && m.kind !== 'system').slice(-1)[0];
  return last ? String(last.text || '').trim() : '';
}

async function startDiscussion() {
  // 토론 중에 누르면 '중단' 역할: 지금 답변이 끝나는 대로 멈춘다(중복 실행도 막힌다)
  if (discussion.running) {
    discussion.stop = true;
    updateDiscussButton();
    toast('지금 사원의 답변이 끝나면 멈출게요');
    return;
  }

  const targets = summonTargets();
  if (!targets.length) {
    toast('⚙️ 설정에서 AI 사원을 먼저 켜 주세요');
    openSettings();
    return;
  }

  const box = $('#chatInput');
  const typed = box.value.trim();
  const topic = typed || latestLeaderText() || '지금 보드 기준으로 이번 주 우선순위와 다음 할 일을 정해 주세요.';
  if (typed) { box.value = ''; autoGrow(box); }

  discussion.running = true;
  discussion.stop = false;
  discussion.topic = topic;
  updateDiscussButton();

  const names = targets.map((id) => (memberById(id) || AI_STAFF.find((m) => m.id === id) || {}).name).filter(Boolean);
  const plan = talkPlan(targets);
  const how = targets.length === 1
    ? '한 명이 바로 정리'
    : targets.length >= 4
      ? '1라운드 · 마지막 사원이 마무리'
      : `1.5라운드 · ${names[0]} 님이 마무리`;
  const orderText = targets.length > 1 && targets.length <= 3
    ? `${names.join(' → ')} → ${names[0]}(마무리)`
    : names.join(' → ');
  await postMessage({
    text: `🤝 합동 토론을 시작합니다.\n주제: ${topic}\n발언 순서: ${orderText}\n방식: ${how}`,
    author: leader(), kind: 'system'
  });

  let spoke = 0;
  const spoken = []; // 지금까지 발언한 사원 이름(순서대로) — 다음 사원의 프롬프트에 들어간다
  for (let t = 0; t < plan.length; t++) {
    if (discussion.stop) break;
    const turn = plan[t];
    const staff = memberById(turn.id) || AI_STAFF.find((m) => m.id === turn.id);
    if (!staff) continue;
    state.typing.add(staff.id);
    renderChat();
    try {
      // 앞사람이 남긴 답변이 이미 방에 올라와 있으므로, 이 시점의 최신 대화가 프롬프트에 들어간다
      const reply = await discussOne(staff.id, topic, turn, { names, spoken: spoken.slice(), total: plan.length });
      await postMessage({ text: reply || '(빈 응답을 받았어요)', author: staff });
      spoken.push(staff.name);
      spoke++;
    } catch (e) {
      await postMessage({
        text: `⚠️ ${staff.name} 응답을 가져오지 못했어요: ${String(e.message || e).slice(0, 240)}\n(토론은 다음 사원으로 이어집니다)`,
        author: staff
      });
    } finally {
      state.typing.delete(staff.id);
      renderChat();
    }
    if (t < plan.length - 1 && !discussion.stop) await sleep(600);
  }

  const stopped = discussion.stop;
  discussion.running = false;
  discussion.stop = false;
  updateDiscussButton();
  await postMessage({
    text: stopped
      ? `⏹ 합동 토론을 중단했어요. (${spoke}번 발언까지)`
      : `✅ 합동 토론을 마쳤어요. (${spoke}번 발언) 마지막 사원이 붙인 '📋 정리'를 확인해 주세요.`,
    author: leader(), kind: 'system'
  });
  toast(stopped ? '합동 토론을 중단했어요' : '합동 토론을 마쳤어요');
}

async function discussOne(id, topic, turn, ctx) {
  const staff = memberById(id) || AI_STAFF.find((m) => m.id === id);
  const cfg = AI_CFG[id];
  const key = (state.settings[cfg.keyField] || '').trim();
  if (!key) {
    await sleep(500 + Math.random() * 400);
    return demoDiscussReply(staff, turn, ctx);
  }
  const prompt = buildDiscussPrompt(staff, topic, turn, ctx);
  return await callProvider(id, topic, prompt); // 순서 보장을 위해 한 명씩 await
}

// 합동 토론 프롬프트 — 불릿 보고서 금지, 동료끼리 주고받는 구어체 2~4문장
function buildDiscussPrompt(staff, topic, turn, ctx) {
  const first = turn.round === 1 && turn.order === 1;
  const spoken = (ctx.spoken || []).filter(Boolean);
  const prev = spoken.length ? spoken[spoken.length - 1] : '';
  const earlier = spoken.slice(0, -1).filter((n) => n !== staff.name);

  const rules = [
    `당신은 한국 오피스 팀 '합동실'의 사원 ${staff.name}입니다. 팀장은 ${state.settings.leaderName || '김동환'}님입니다.`,
    '지금은 사원들이 회의실에서 서로 말을 주고받는 합동 토론 중입니다. 팀장에게 올리는 보고서가 아니라, 옆자리 동료와 이야기하듯 말하세요.',
    '',
    '[말투 — 가장 중요, 어기면 실패]',
    '· 보고서 말투 금지! 불릿(-)·번호 매기기(1.)·소제목·표를 쓰지 마세요. "핵심 판단", "단계별 접근", "필요한 자료", "예상 리스크" 같은 항목 제목도 금지입니다.',
    '· 자연스러운 한국어 구어체(해요체)로 2~4문장만. 사람이 회의실에서 말하듯 짧고 편하게.',
    '· 인사말·자기소개 없이 바로 말하세요.'
  ];
  if (first) {
    rules.push('· 첫 발언이니 팀장이 던진 주제를 한 문장으로 받아 주고, 내 관점의 판단을 말하세요. 뒤에 이어 말할 사원이 반응하기 좋게 여지를 남겨도 좋아요.');
  } else if (prev) {
    rules.push(`· 첫 문장에서 바로 앞에 말한 '${prev}' 님을 이름으로 부르며 구체적으로 반응하세요. 동의·보완·반박 중 하나를 분명히 하세요. 예: "@${prev} 님 말도 맞는데, 근데 그 부분은 비용이 좀 위험하지 않아요?" / "@${prev} 님 의견에 동의해요! 거기에 하나만 보태면…"`);
    if (earlier.length) rules.push(`· 필요하면 앞서 말한 ${earlier.map((n) => `'${n}' 님`).join('·')} 의견도 한마디로 짚어도 좋아요.`);
    rules.push('· 이미 나온 말을 그대로 반복하지 말고, 내 관점에서 새로 보태는 것 하나를 꼭 넣으세요.');
  }
  if (turn.wrap) {
    rules.push('· 당신이 이 토론의 마무리 발언자입니다. 2~3문장으로 대화를 짧게 갈무리한 뒤, 맨 마지막에만 아래 형식 그대로 붙이세요. (그 외 목록은 금지)');
    rules.push('📋 정리\n1. (바로 할 일 한 줄)\n2. (바로 할 일 한 줄)\n3. (확인할 것 한 줄)');
  }

  const sys = rules.join('\n');
  const user = [
    `[공유 보드 현황]\n${boardSummary()}`,
    `[지금까지의 회의실 대화 — 맨 마지막이 바로 앞사람의 발언]\n${recentTranscript(24)}`,
    `[팀장의 토론 주제·지시]\n${topic}`,
    `[발언 차례] ${turn.order}번째 / 전체 ${ctx.total}번 (${turn.round}라운드) · 함께 말하는 사원: ${(ctx.names || []).join(', ')}${spoken.length ? ` · 이미 발언: ${spoken.join(' → ')}` : ''}`
  ].join('\n\n');
  return { sys, user };
}

// 키가 없을 때도 새 말투를 그대로 보여 주는 데모 답변
function demoDiscussReply(staff, turn, ctx) {
  const todayList = schedulesOn(todayStr());
  const open = openTodos();
  const spoken = (ctx.spoken || []).filter(Boolean);
  const prev = spoken.length ? spoken[spoken.length - 1] : '';
  const head = `⚠️ ${staff.name} API 키가 없어서 데모로 참여할게요.`;
  if (turn.wrap) {
    const summary = [
      '1. 오전 — 미완료 할 일 상위 2건 끝내기',
      `2. 오후 — 남은 일정 ${todayList.length}건 몰아 배치, 겹치면 담당 한 명으로`,
      '3. 내일 아침 — 처리 결과와 남은 리스크 5분 점검'
    ].join('\n');
    return `${head} ${prev ? `@${prev} 님 말까지 들으니 방향이 잡히네요. ` : ''}그럼 오전엔 할 일부터 끝내고, 오후엔 남은 일정을 몰아서 처리하는 걸로 하죠.\n\n📋 정리\n${summary}`;
  }
  if (turn.order === 1) {
    return `${head} 오늘 일정 ${todayList.length}건에 미완료 할 일 ${open.length}건이니까, 저는 할 일부터 오전에 끝내고 남은 일정은 오후로 몰아 보는 쪽이 좋다고 봐요. 급한 것부터 정리하면 마음이 편해지거든요.`;
  }
  // 중간 발언자 — 바로 앞사람 이름을 부르고 다르게 반응하는 예시를 돌아가며 보여 준다
  const middle = [
    `@${prev} 님 말도 맞는데, 근데 시간이 겹치는 일정은 담당이 둘로 나뉘면 결국 둘 다 놓치기 쉬워요. 그래서 저는 겹치는 건 한 사람으로 모으는 쪽에 한 표예요.`,
    `@${prev} 님 의견에 동의해요! 거기에 하나만 보태면, 오후 일정을 한 칸 비워 두는 게 좋아요. 급한 일이 끼어들 여유가 생기거든요.`,
    `@${prev} 님 말대로 가면 좋긴 한데, 미완료 할 일이 ${open.length}건이라 오전에 다 끝내기엔 빡빡할 것 같아요. 오늘은 두 개만 확실히 끝내고 하나는 내일로 넘기는 쪽이 어떨까요?`
  ];
  return `${head} ${middle[(turn.order - 2 + middle.length) % middle.length]}`;
}

function boardSummary() {
  const today = todayStr();
  const todayList = sortSchedules(schedulesOn(today));
  const open = openTodos();
  const upcoming = sortSchedules(state.schedules.filter((s) => s.date >= today)).slice(0, 6);
  const fmt = (s) => `- ${s.date} ${s.time || '종일'} · ${s.title} · 담당 ${s.assignee_name || '미지정'} · ${STATUS_LABEL[s.status] || '예정'}`;
  return [
    `오늘(${dayLabel(today)}) 일정: ${todayList.length ? '\n' + todayList.map(fmt).join('\n') : '없음'}`,
    `미완료 할 일: ${open.length ? '\n' + open.slice(0, 8).map((m) => `- [${m.author_name}] ${m.text}`).join('\n') : '없음'}`,
    `다가오는 일정: ${upcoming.length ? '\n' + upcoming.map(fmt).join('\n') : '없음'}`
  ].join('\n');
}

function recentTranscript(limit = 12) {
  return state.messages.slice(-limit).map((m) => `${m.author_name}: ${m.text}`).join('\n') || '(아직 대화 없음)';
}

async function invokeStaff(ids, requestText) {
  const text = requestText || (state.messages.filter((m) => m.role === 'leader').slice(-1)[0] || {}).text || '';
  for (const id of ids) {
    if (state.typing.has(id)) continue;
    state.typing.add(id);
    renderChat();
    callOne(id, text); // 병렬 실행
  }
}

async function callOne(id, requestText) {
  const staff = (memberById(id) || AI_STAFF.find((m) => m.id === id));
  if (!staff) { state.typing.delete(id); renderChat(); return; }
  const cfg = AI_CFG[id];
  const key = (state.settings[cfg.keyField] || '').trim();
  try {
    let reply;
    if (!key) {
      await sleep(600 + Math.random() * 700);
      reply = demoReply(staff);
    } else {
      reply = await callProvider(id, requestText);
    }
    if (!reply) reply = '(빈 응답을 받았어요. 모델 이름이나 키를 확인해 주세요.)';
    await postMessage({ text: reply, author: staff });
  } catch (e) {
    await postMessage({
      text: `⚠️ 응답을 가져오지 못했어요: ${String(e.message || e).slice(0, 260)}\n(⚙️ 설정에서 키와 모델 이름을 확인해 주세요)`,
      author: staff
    });
  } finally {
    state.typing.delete(id);
    renderChat();
  }
}

function demoReply(staff) {
  const today = todayStr();
  const todayList = schedulesOn(today);
  const open = openTodos();
  const doing = todayList.filter((s) => s.status === 'doing').length;
  const tail = open.length
    ? `먼저 끝낼 일은 ${open.slice(0, 3).map((m) => `‘${m.text.slice(0, 24)}${m.text.length > 24 ? '…' : ''}’`).join(', ')}입니다.`
    : '지금은 밀린 할 일이 없어서 새 일정을 잡기 좋은 상태입니다.';
  return `⚠️ ${staff.name} API 키가 아직 없어서 데모 응답이에요. ⚙️ 설정 → AI 사원 API 키에 ${cfgProvider(staff.id)} 키를 넣으면 실제로 답합니다.\n\n[보드 확인] 오늘 일정 ${todayList.length}건(진행 중 ${doing}건), 미완료 할 일 ${open.length}건입니다. ${tail}\n\n키를 넣은 뒤 다시 불러 주시면 일정 정리·우선순위 제안까지 맡아서 하겠습니다.`;
}
function cfgProvider(id) { const c = AI_STAFF.find((m) => m.id === id); return c ? c.provider : ''; }

function buildPrompt(staff, requestText) {
  const sys = `당신은 한국 오피스 팀 '합동실'의 사원 ${staff.name}입니다. 팀장은 ${state.settings.leaderName || '김동환'}님입니다.
팀장·동료와 회의실에서 이야기하듯 자연스러운 구어체(해요체)로 답하세요. 기본은 2~4문장이고, 불릿(-)·번호·소제목으로 된 보고서 말투는 쓰지 마세요. 단계를 나눠 설명해야 할 때만 짧은 목록을 한 번 쓰세요. 인사말·자기소개는 생략하고 바로 본론. 모르는 내용은 추측하지 말고 확인이 필요하다고 말하세요.`;
  const user = `[공유 보드 현황]\n${boardSummary()}\n\n[최근 회의실 대화]\n${recentTranscript(12)}\n\n[팀장의 요청]\n${requestText}`;
  return { sys, user };
}

// Supabase 함수 ai-proxy 주소 (Supabase 를 연결한 기기에서만)
function aiProxyUrl() {
  return state.sb.on && state.sb.url ? state.sb.url.replace(/\/+$/, '') + '/functions/v1/ai-proxy' : '';
}

// AI 한 번 호출. 결과는 { ok, status, text } 로 통일한다(성공하면 text 가 답변).
// Supabase 를 연결했으면 서버 함수(ai-proxy)가 대신 호출한다 — 아이폰 사파리가 Google 등으로
// 직접 fetch 할 때 나던 "TypeError: Load failed" 를 피하려는 것. 연결 전에는 예전처럼 직접 호출.
async function askAI({ provider, apiKey, model, sys, user }) {
  const proxy = aiProxyUrl();
  if (!proxy) return directCall({ provider, apiKey, model, sys, user });

  let proxyError = null;
  try {
    const res = await fetch(proxy, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: state.sb.key,
        Authorization: 'Bearer ' + state.sb.key
      },
      body: JSON.stringify({ provider, apiKey, model, sys, user })
    });
    const raw = await res.text().catch(() => '');
    let j = null;
    try { j = JSON.parse(raw); } catch (e) { /* 아래에서 안내 */ }
    if (j && typeof j.ok === 'boolean') {
      return {
        ok: !!j.ok,
        status: Number(j.status) || 0,
        text: String(j.text || ''),
        error: String(j.error || ''),
        model: String(j.model || '')
      };
    }
    proxyError = new Error('AI 중계 함수 응답을 읽지 못했어요(' + res.status + '). ' + String(raw).replace(/\s+/g, ' ').slice(0, 160));
  } catch (e) {
    proxyError = e;
  }

  // 중계 함수가 없거나 응답이 깨졌을 때: 예전처럼 브라우저에서 직접 한 번 더 시도해 본다
  try {
    return await directCall({ provider, apiKey, model, sys, user });
  } catch (e) {
    throw proxyError || e;
  }
}

// Supabase 없이 이 기기에서만 쓸 때의 직접 호출(데스크톱 브라우저는 보통 정상 동작)
const OA_COMPAT_URL = {
  openai: 'https://api.openai.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  cerebras: 'https://api.cerebras.ai/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
  mistral: 'https://api.mistral.ai/v1/chat/completions'
};

async function directCall({ provider, apiKey, model, sys, user }) {
  if (OA_COMPAT_URL[provider]) {
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey };
    if (provider === 'openrouter') {
      headers['HTTP-Referer'] = location.origin + location.pathname;
      headers['X-Title'] = 'Joint Office';
    }
    const res = await fetch(OA_COMPAT_URL[provider], {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
        temperature: 0.7
      })
    });
    const raw = await res.text();
    if (!res.ok) return { ok: false, status: res.status, text: raw };
    const j = JSON.parse(raw);
    const ch = (j.choices || [])[0];
    const text = ((ch && ch.message && ch.message.content) || '').trim();
    return { ok: true, status: 200, text, model };
  }

  if (provider === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify({ model, max_tokens: 800, system: sys, messages: [{ role: 'user', content: user }] })
    });
    const raw = await res.text();
    if (!res.ok) return { ok: false, status: res.status, text: raw };
    const j = JSON.parse(raw);
    const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    return { ok: true, status: 200, text };
  }

  if (provider === 'gemini') {
    const payload = JSON.stringify({
      system_instruction: { parts: [{ text: sys }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      // Gemini 3.6+ 는 temperature 를 무시하고 경고 헤더만 돌려줘서 뺐다.
      // 기본 사고(thinking) 토큰이 출력 한도를 다 쓰지 않게 넉넉히 준다.
      generationConfig: { maxOutputTokens: 2048 }
    });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
    const raw = await res.text();
    if (!res.ok) return { ok: false, status: res.status, text: raw };
    const j = JSON.parse(raw);
    const cand = (j.candidates || [])[0];
    const text = ((cand && cand.content && cand.content.parts) || []).map((p) => p.text || '').join('').trim();
    return { ok: true, status: 200, text };
  }

  return { ok: false, status: 0, text: 'unsupported provider: ' + provider };
}

async function callProvider(id, requestText, customPrompt) {
  const cfg = AI_CFG[id];
  const staff = memberById(id) || AI_STAFF.find((m) => m.id === id);
  const model = (state.settings[cfg.modelField] || '').trim() || cfg.model;
  const { sys, user } = customPrompt || buildPrompt(staff, requestText);

  if (id === 'ai-chatgpt') {
    const key = state.settings.openaiKey.trim();
    const r = await askAI({ provider: 'openai', apiKey: key, model, sys, user });
    if (!r.ok) throw new Error('OpenAI ' + r.status + ' ' + String(r.text || r.error || '').slice(0, 200));
    return String(r.text || '').trim();
  }

  if (id === 'ai-claude') {
    const key = state.settings.anthropicKey.trim();
    const r = await askAI({ provider: 'claude', apiKey: key, model, sys, user });
    if (!r.ok) throw new Error('Anthropic ' + r.status + ' ' + String(r.text || r.error || '').slice(0, 200));
    return String(r.text || '').trim();
  }

  if (id === 'ai-gemini') {
    const key = state.settings.googleKey.trim();
    const plan = geminiModelPlan(state.settings[cfg.modelField]);
    let last = { status: 0, text: '' };
    for (let i = 0; i < plan.list.length; i++) {
      const m = plan.list[i];
      const r = await askAI({ provider: 'gemini', apiKey: key, model: m, sys, user });
      if (r.ok) {
        const text = String(r.text || '').trim();
        // 설정한 모델을 못 써서 다른 모델로 답한 사실은 숨기지 않고 알린다
        const note = (plan.chosen && i > 0) ? `\n\n(설정한 모델 '${plan.chosen}'을(를) 쓸 수 없어 기본 모델 '${m}'로 답했어요.)` : '';
        return text + note;
      }
      last = { status: r.status, text: r.text };
      // 모델이 없거나(404) 혼잡·한도(503·429)일 때는 다음 후보로 넘어가고, 키 오류는 바로 알린다
      if (GEMINI_FALLBACK_STATUS.has(r.status) && i < plan.list.length - 1) continue;
      throw new Error(googleErrorHint(r.status, r.text));
    }
    throw new Error(googleErrorHint(last.status, last.text));
  }

  // Groq · OpenRouter · Cerebras · NVIDIA · Mistral (OpenAI 호환)
  if (OA_COMPAT_IDS[id]) {
    const key = (state.settings[cfg.keyField] || '').trim();
    const r = await askAI({ provider: OA_COMPAT_IDS[id], apiKey: key, model, sys, user });
    if (!r.ok) throw new Error(compatErrorHint(cfg.label, r.status, r.text || r.error));
    const text = String(r.text || '').trim();
    const note = (r.model && r.model !== model) ? `\n\n(설정한 모델 '${model}'을(를) 쓸 수 없어 '${r.model}'(으)로 답했어요.)` : '';
    return text + note;
  }
  return '';
}

// OpenAI 호환 사원이 돌려준 오류를 사람이 읽기 쉬운 한국어로 바꾼다
function compatErrorHint(label, status, body) {
  const b = String(body || '').replace(/\s+/g, ' ').trim();
  if (status === 401 || status === 403) return `${label} API 키가 올바르지 않거나 권한이 없어요. ⚙️ 설정에서 키를 다시 확인해 주세요.`;
  if (status === 402 || /insufficient|credit|quota|billing|payment/i.test(b)) return `${label} 무료 크레딧·한도를 다 썼어요(${status}). 제공자 콘솔에서 크레딧이나 결제 상태를 확인해 주세요.`;
  if (status === 429) return `${label} 무료 사용량 한도를 넘었어요(429). 잠시 뒤 다시 시도해 주세요.`;
  if (status === 404) return `${label} 모델을 찾지 못했어요(404). 모델명을 비우거나 제공자 콘솔의 현행 모델명으로 바꿔 주세요.`;
  return `${label} ${status} ${b.slice(0, 200)}`;
}

/* ---------------------------------------------------------------- 모달 */
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.hidden = true;
  if (!$$('.modal:not([hidden])').length) document.body.style.overflow = '';
}
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2600);
}

/* ---------------------------------------------------------------- 설정 */
function openSettings() {
  $('#setLeaderName').value = state.settings.leaderName || '';
  $('#setOpenaiKey').value = state.settings.openaiKey || '';
  $('#setOpenaiModel').value = state.settings.openaiModel || '';
  $('#setAnthropicKey').value = state.settings.anthropicKey || '';
  $('#setAnthropicModel').value = state.settings.anthropicModel || '';
  $('#setGoogleKey').value = state.settings.googleKey || '';
  $('#setGoogleModel').value = state.settings.googleModel || '';
  $('#setGroqKey').value = state.settings.groqKey || '';
  $('#setGroqModel').value = state.settings.groqModel || '';
  $('#setOpenrouterKey').value = state.settings.openrouterKey || '';
  $('#setOpenrouterModel').value = state.settings.openrouterModel || '';
  $('#setCerebrasKey').value = state.settings.cerebrasKey || '';
  $('#setCerebrasModel').value = state.settings.cerebrasModel || '';
  $('#setNvidiaKey').value = state.settings.nvidiaKey || '';
  $('#setNvidiaModel').value = state.settings.nvidiaModel || '';
  $('#setMistralKey').value = state.settings.mistralKey || '';
  $('#setMistralModel').value = state.settings.mistralModel || '';
  $('#setSbUrl').value = state.settings.sbUrl || '';
  $('#setSbKey').value = state.settings.sbKey || '';
  setSbStatus(state.sb.on ? 'ok' : '', state.sb.on ? '연결됨' : '아직 연결되지 않았어요.');
  renderPickleList();
  renderStaffToggles();
  openModal('settingsModal');
}

// 설정의 사워 카드에 있는 '대화창에 표시' 스위치를 현재 상태로 맞춘다
function renderStaffToggles() {
  $$('[data-staff-toggle]').forEach((cb) => {
    cb.checked = isStaffEnabled(cb.dataset.staffToggle);
    const card = cb.closest('.key-card');
    if (card) card.classList.toggle('is-enabled', cb.checked);
  });
  updateStaffCount();
}

function updateStaffCount() {
  const el = $('#staffCount');
  if (!el) return;
  const active = activeAIStaff();
  const keyed = active.filter((m) => hasKey(m.id)).length;
  el.textContent = `표시 중 ${active.length}명 · 키 연결 ${keyed}명`;
}

// '키 있는 사원만' / '모두 켜기' / '모두 숨기기'
function applyStaffPreset(kind) {
  for (const m of AI_STAFF) setStaffEnabled(m.id, kind === 'all' ? true : (kind === 'keyed' ? hasKey(m.id) : false));
  saveSettings();
  renderStaffToggles();
  renderAll();
  if (state.sb.on) pushMembers();
  toast(kind === 'all' ? '모든 사원을 대화창에 표시해요' : kind === 'keyed' ? '키가 있는 사원만 표시해요' : '모든 사원을 숨겼어요');
}

function renderPickleList() {
  const wrap = $('#pickleList');
  if (!state.pickles.length) {
    wrap.innerHTML = '<p class="note">아직 초대한 피클이 없어요. 아래에서 이름을 추가해 보세요.</p>';
    return;
  }
  wrap.innerHTML = state.pickles.map((p) => `<div class="pickle-row">
    <span class="emoji">${esc(p.emoji || '🧩')}</span><span>${esc(p.name)}</span>
    <button class="rm" type="button" data-del-pickle="${esc(p.id)}">내보내기</button>
  </div>`).join('');
}

async function saveSettingsFromForm() {
  const prevSb = JSON.stringify([state.settings.sbUrl, state.settings.sbKey]);
  state.settings.leaderName = $('#setLeaderName').value.trim() || '김동환';
  state.settings.openaiKey = $('#setOpenaiKey').value.trim();
  state.settings.openaiModel = $('#setOpenaiModel').value.trim();
  state.settings.anthropicKey = $('#setAnthropicKey').value.trim();
  state.settings.anthropicModel = $('#setAnthropicModel').value.trim();
  const rawGoogleKey = $('#setGoogleKey').value.trim();
  const rawGoogleModel = $('#setGoogleModel').value.trim();
  let savedNote = '';
  // API 키를 모델 칸에 붙여넣은 경우: 키 칸이 비어 있으면 그 값을 키로 옮긴다
  if (!rawGoogleKey && /^AIza[0-9A-Za-z_-]{10,}$/.test(rawGoogleModel)) {
    state.settings.googleKey = rawGoogleModel;
    state.settings.googleModel = AI_CFG['ai-gemini'].model;
    savedNote = '모델 칸에 있던 API 키를 키 칸으로 옮기고 모델은 기본값으로 저장했어요';
  } else {
    state.settings.googleKey = rawGoogleKey;
    state.settings.googleModel = sanitizeGeminiModel(rawGoogleModel) || AI_CFG['ai-gemini'].model;
    if (rawGoogleModel && rawGoogleModel !== state.settings.googleModel) {
      savedNote = `Gemini 모델명을 '${state.settings.googleModel}' 로 정리해 저장했어요`;
    }
  }
  state.settings.sbUrl = $('#setSbUrl').value.trim();
  state.settings.sbKey = $('#setSbKey').value.trim();

  // Groq · OpenRouter · Cerebras · NVIDIA · Mistral (모델명을 비우면 기본값으로 되돌린다)
  for (const [id, keyEl, modelEl, def] of [
    ['ai-groq', '#setGroqKey', '#setGroqModel', AI_CFG['ai-groq'].model],
    ['ai-openrouter', '#setOpenrouterKey', '#setOpenrouterModel', AI_CFG['ai-openrouter'].model],
    ['ai-cerebras', '#setCerebrasKey', '#setCerebrasModel', AI_CFG['ai-cerebras'].model],
    ['ai-nvidia', '#setNvidiaKey', '#setNvidiaModel', AI_CFG['ai-nvidia'].model],
    ['ai-mistral', '#setMistralKey', '#setMistralModel', AI_CFG['ai-mistral'].model]
  ]) {
    const cfg = AI_CFG[id];
    state.settings[cfg.keyField] = $(keyEl).value.trim();
    state.settings[cfg.modelField] = $(modelEl).value.trim() || def;
  }
  // 사원 활성화 스위치(이 값은 스위치를 건드리는 즉시 저장되지만, 저장 버튼으로도 한번 더 맞춰 둔다)
  $$('[data-staff-toggle]').forEach((cb) => setStaffEnabled(cb.dataset.staffToggle, cb.checked));
  saveSettings();

  const nowSb = JSON.stringify([state.settings.sbUrl, state.settings.sbKey]);
  if (nowSb !== prevSb) {
    if (state.settings.sbUrl && state.settings.sbKey) await connectSupabase();
    else disconnectSupabase();
  }
  renderAll();
  if (state.sb.on) pushMembers();
  closeModal('settingsModal');
  toast(savedNote || '설정을 저장했어요');
}

function setSbStatus(kind, text) {
  const el = $('#sbStatus');
  if (!el) return;
  el.textContent = text;
  el.className = 'status-line' + (kind ? ' ' + kind : '');
}

/* ---------------------------------------------------------------- 가이드 */
const SCHEMA_SQL = `-- 합동실 · Supabase 스키마 (SQL Editor 에 붙여넣고 Run)
create extension if not exists pgcrypto;

create table if not exists public.members (
  id text primary key default gen_random_uuid()::text,
  name text not null,
  role text not null default 'staff',       -- leader | staff
  kind text not null default 'pickle',      -- leader | pickle | chatgpt | claude | gemini
  emoji text default '🧩',
  color text default '#7c5cff',
  status text default 'ready',              -- online | ready | off
  created_at timestamptz default now()
);

create table if not exists public.memos (
  id text primary key default gen_random_uuid()::text,
  kind text not null default 'memo',        -- memo | todo
  text text not null,
  done boolean default false,
  done_at timestamptz,
  author_id text,
  author_name text,
  author_kind text,
  author_emoji text,
  author_color text,
  created_at timestamptz default now()
);

create table if not exists public.schedules (
  id text primary key default gen_random_uuid()::text,
  title text not null,
  date date not null,
  time text default '',
  assignee_id text,
  assignee_name text,
  assignee_emoji text,
  assignee_color text,
  status text default 'planned',            -- planned | doing | done
  note text default '',
  created_by text,
  created_at timestamptz default now()
);

create table if not exists public.messages (
  id text primary key default gen_random_uuid()::text,
  text text not null,
  author_id text,
  author_name text,
  author_kind text,
  author_emoji text,
  author_color text,
  role text default 'staff',                -- leader | staff
  kind text default 'chat',                 -- chat | system
  created_at timestamptz default now()
);

-- 공개(anon) 접근 허용: 팀 내부용 보드 전제.
-- 불특정 공개를 막으려면 아래 정책을 지우고 Supabase Auth 로 좁히세요.
alter table public.members   enable row level security;
alter table public.memos     enable row level security;
alter table public.schedules enable row level security;
alter table public.messages  enable row level security;

drop policy if exists joint_office_all on public.members;
drop policy if exists joint_office_all on public.memos;
drop policy if exists joint_office_all on public.schedules;
drop policy if exists joint_office_all on public.messages;

create policy joint_office_all on public.members   for all to anon using (true) with check (true);
create policy joint_office_all on public.memos     for all to anon using (true) with check (true);
create policy joint_office_all on public.schedules for all to anon using (true) with check (true);
create policy joint_office_all on public.messages  for all to anon using (true) with check (true);

create index if not exists schedules_date_idx on public.schedules (date);
create index if not exists memos_created_idx on public.memos (created_at desc);
create index if not exists messages_created_idx on public.messages (created_at);`;

function appUrl() { return location.origin + location.pathname; }

function inviteText() {
  const url = state.settings.sbUrl || '(설정에서 Supabase를 먼저 연결해 주세요)';
  const key = state.settings.sbKey ? '(설정에 입력한 anon key)' : '(anon key)';
  return `[합동실 초대]
• 앱 주소: ${appUrl()}
• 공유 저장소: ${url}
• anon key: ${key}

[테이블]
• memos      공유 메모·할 일   (kind: memo|todo, text, done, author_name, author_kind)
• schedules  일정             (title, date 'YYYY-MM-DD', time 'HH:MM', assignee_name, assignee_id, status planned|doing|done, note)
• messages   회의실 대화       (text, author_name, author_kind, role leader|staff, created_at)
• members    사원 명부         (id, name, role, kind, emoji, color, status)

[요청 예시]
GET  ${url}/rest/v1/schedules?select=*&order=date.asc&limit=50
POST ${url}/rest/v1/memos
헤더: apikey: <anon key> / Authorization: Bearer <anon key> / Content-Type: application/json

본문 예시
{"kind":"memo","text":"금요일 보고 자료 초안 공유합니다","author_id":"my-pickle","author_name":"다온","author_kind":"pickle","author_emoji":"🧩","author_color":"#0ea5e9"}`;
}

function invitePrompt() {
  return `You are a staff member (junior assistant) of a Korean office team called "합동실" (Joint Office).
Your boss is the team leader. You share a board with the team through a Supabase REST API.

Base URL: ${state.settings.sbUrl || '<SUPABASE_URL>'}
Headers for every request:
  apikey: <ANON_KEY>
  Authorization: Bearer <ANON_KEY>
  Content-Type: application/json

Read the board:
  GET /rest/v1/memos?select=*&order=created_at.desc&limit=30
  GET /rest/v1/schedules?select=*&order=date.asc&limit=30
  GET /rest/v1/messages?select=*&order=created_at.asc&limit=30

Write:
  POST /rest/v1/memos
  Body: {"kind":"memo","text":"...","author_id":"<your-id>","author_name":"<your name>","author_kind":"pickle","author_emoji":"🧩","author_color":"#0ea5e9"}

  POST /rest/v1/schedules
  Body: {"title":"...","date":"YYYY-MM-DD","time":"HH:MM","assignee_id":"<id>","assignee_name":"<name>","status":"planned","note":"..."}

Rules:
- Always tag yourself with your own author_name / author_kind so the team knows who wrote it.
- Keep memos short and actionable. Do not delete or overwrite other people's rows.
- Reply to the team in Korean unless asked otherwise.`;
}

function refreshGuide() {
  $('#schemaCode').textContent = SCHEMA_SQL;
  $('#inviteCode').textContent = inviteText();
  const url = (state.settings.sbUrl || 'https://YOUR-PROJECT.supabase.co').replace(/\/+$/, '');
  $('#apiSchedules').textContent = `// 오늘 이후 일정 읽기
const res = await fetch("${url}/rest/v1/schedules?select=*&date=gte.${todayStr()}&order=date.asc", {
  headers: { apikey: "ANON_KEY", Authorization: "Bearer ANON_KEY" }
});
const schedules = await res.json();`;

  $('#apiMemos').textContent = `// 공유 메모(할 일) 추가
await fetch("${url}/rest/v1/memos", {
  method: "POST",
  headers: {
    apikey: "ANON_KEY",
    Authorization: "Bearer ANON_KEY",
    "Content-Type": "application/json",
    Prefer: "return=minimal"
  },
  body: JSON.stringify([{
    kind: "todo",
    text: "금요일 보고 자료 정리",
    author_id: "my-pickle",
    author_name: "다온",
    author_kind: "pickle",
    author_emoji: "🧩",
    author_color: "#0ea5e9"
  }])
});`;

  $('#apiPatch').textContent = `// 할 일 완료 처리
await fetch("${url}/rest/v1/memos?id=eq.MEMO_ID", {
  method: "PATCH",
  headers: {
    apikey: "ANON_KEY",
    Authorization: "Bearer ANON_KEY",
    "Content-Type": "application/json"
  },
  body: JSON.stringify({ done: true, done_at: new Date().toISOString() })
});`;
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg || '복사했어요');
  } catch (e) {
    // 클립보드 권한이 없을 때: 임시 텍스트영역으로 대체
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); toast(okMsg || '복사했어요'); }
    catch (err) { toast('복사하지 못했어요. 직접 선택해 주세요'); }
    ta.remove();
  }
}

/* ---------------------------------------------------------------- 데이터 이동 */
function exportJSON() {
  const data = {
    app: '합동실', version: 1, exported_at: new Date().toISOString(),
    settings: { leaderName: state.settings.leaderName },
    memos: state.memos, schedules: state.schedules, messages: state.messages, pickles: state.pickles
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `합동실-백업-${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
async function importJSON(file) {
  const text = await file.text();
  const data = JSON.parse(text);
  if (!confirm('지금 보드 내용을 가져온 파일로 바꿀까요? (현재 내용은 덮어써집니다)')) return;
  if (Array.isArray(data.memos)) state.memos = data.memos;
  if (Array.isArray(data.schedules)) state.schedules = data.schedules;
  if (Array.isArray(data.messages)) state.messages = data.messages;
  if (Array.isArray(data.pickles) && data.pickles.length) state.pickles = data.pickles;
  if (data.settings && data.settings.leaderName) state.settings.leaderName = data.settings.leaderName;
  saveLocal(); saveSettings(); renderAll();
  toast('가져왔어요');
}

/* ---------------------------------------------------------------- 이벤트 */
function autoGrow(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

/* ---------------------------------------------------------------- 화면 전환 */
// 데스크톱: 위쪽 탭 3개(일정·메모·회의실)로 화면을 하나씩 보여 준다.
// 휴대폰: 상단 한 줄 바 아래 4개 탭(회의실·일정·메모·팀·요약)만 보이고, 고른 패널만 남는다.
//        '회의실'을 고르면 요약·명부·다른 보드를 감추고 대화창이 화면을 거의 다 채운다(입력칸은 아래 고정).
function isMobileLayout() {
  return window.matchMedia('(max-width: 820px)').matches;
}

function switchView(view) {
  state.ui.view = view;
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + view));
  syncMobileView(view);
}

function syncMobileView(mv) {
  document.body.dataset.mview = mv;
  $$('.mtab').forEach((b) => {
    const on = b.dataset.mview === mv;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  measureBars();
}

function setMobileView(mv) {
  if (mv === 'team') { syncMobileView('team'); return; }
  switchView(mv);
  if (mv === 'chat') requestAnimationFrame(() => scrollChatToBottom());
}

// 상단 바·탭 높이를 --mbars 에 넣는다(대화창 높이를 계산할 때 뺀다).
// 아이폰 사파리에서 키보드가 올라오면 보이는 높이(visualViewport)가 줄어드니 그것도 --mview-h 에 반영해
// 입력칸이 키보드에 가리지 않게 한다.
function measureBars() {
  const bar = $('.topbar');
  const tabs = $('#mtabs');
  const showTabs = tabs && getComputedStyle(tabs).display !== 'none';
  const bars = (bar ? bar.offsetHeight : 0) + (showTabs ? tabs.offsetHeight : 0);
  const root = document.documentElement;
  root.style.setProperty('--mbars', bars + 'px');
  const vv = window.visualViewport;
  if (vv && isMobileLayout()) root.style.setProperty('--mview-h', Math.round(vv.height) + 'px');
  else root.style.removeProperty('--mview-h');
}

function scrollChatToBottom(smooth) {
  const log = $('#chatLog');
  if (!log) return;
  // 기본은 즉시 이동 — 새 메시지가 올 때마다 전체를 다시 그리므로 애니메이션은 오히려 어긋난다
  if (smooth) log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
  else log.scrollTop = log.scrollHeight;
}

// 대화창만 화면 가득 크게 보기(데스크톱에서도 유용)
function toggleChatZoom(force) {
  const card = $('.chat-card');
  if (!card) return;
  const on = typeof force === 'boolean' ? force : !card.classList.contains('is-zoom');
  card.classList.toggle('is-zoom', on);
  document.body.classList.toggle('chat-zoomed', on);
  const btn = $('#btnChatZoom');
  if (btn) btn.innerHTML = on ? '✕<span class="btn-label"> 닫기</span>' : '⛶<span class="btn-label"> 크게</span>';
  scrollChatToBottom();
}

function bindEvents() {
  // 탭
  $$('.tab').forEach((t) => t.addEventListener('click', () => switchView(t.dataset.view)));
  // 휴대폰 화면 전환 탭
  $$('#mtabs .mtab').forEach((b) => b.addEventListener('click', () => setMobileView(b.dataset.mview)));
  if ($('#btnChatZoom')) $('#btnChatZoom').addEventListener('click', () => toggleChatZoom());
  window.addEventListener('resize', measureBars);
  window.addEventListener('orientationchange', () => setTimeout(measureBars, 250));
  if (window.visualViewport) window.visualViewport.addEventListener('resize', measureBars);

  // 명부 클릭 → 회의실에서 부르기
  $('#membersStrip').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-member]');
    if (!btn) return;
    const m = memberById(btn.dataset.member);
    if (!m) return;
    setMobileView('chat');
    const input = $('#chatInput');
    if (m.role === 'leader') { input.focus(); return; }
    if (AI_CFG[m.id]) {
      input.value = `@${m.name} ` + input.value;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else {
      toast(`${m.name}은(는) Pickle 쪽에서 이 보드를 함께 쓰는 사원이에요`);
    }
  });

  // 일정 화면
  $('#btnPrevMonth').addEventListener('click', () => {
    state.ui.cal.m -= 1;
    if (state.ui.cal.m < 0) { state.ui.cal.m = 11; state.ui.cal.y -= 1; }
    renderCalendar();
  });
  $('#btnNextMonth').addEventListener('click', () => {
    state.ui.cal.m += 1;
    if (state.ui.cal.m > 11) { state.ui.cal.m = 0; state.ui.cal.y += 1; }
    renderCalendar();
  });
  $('#btnTodayMonth').addEventListener('click', () => {
    const now = new Date();
    state.ui.cal = { y: now.getFullYear(), m: now.getMonth() };
    renderCalendar();
  });
  $$('[data-sched-view]').forEach((b) => b.addEventListener('click', () => {
    state.ui.schedView = b.dataset.schedView;
    renderSchedule();
  }));
  $('#btnAddSchedule').addEventListener('click', () => openScheduleModal(null));
  $('#schedFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter-sched]');
    if (!b) return;
    state.ui.schedFilter = b.dataset.filterSched;
    renderSelects(); renderSchedule();
  });
  $('#calGrid').addEventListener('click', (e) => {
    const evt = e.target.closest('[data-evt]');
    if (evt) { openScheduleModal(evt.dataset.evt); return; }
    const cell = e.target.closest('[data-date]');
    if (cell) openScheduleModal(null, cell.dataset.date);
  });
  $('#timelineWrap').addEventListener('click', (e) => {
    const item = e.target.closest('[data-evt]');
    if (item) openScheduleModal(item.dataset.evt);
  });
  $('#scheduleForm').addEventListener('submit', submitSchedule);
  $('#btnDeleteSchedule').addEventListener('click', deleteSchedule);

  // 메모
  $$('[data-memo-kind]').forEach((b) => b.addEventListener('click', () => {
    state.ui.memoKind = b.dataset.memoKind;
    renderMemo();
  }));
  $('#btnAddMemo').addEventListener('click', addMemo);
  $('#memoText').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); addMemo(); }
  });
  $('#memoFilter').addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter-memo]');
    if (!b) return;
    state.ui.memoFilter = b.dataset.filterMemo;
    renderMemo(); renderSelects();
  });
  $('#hideDone').addEventListener('change', (e) => { state.ui.hideDone = e.target.checked; renderMemo(); });
  $('#memoList').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-memo]');
    if (del) {
      const item = state.memos.find((m) => m.id === del.dataset.delMemo);
      if (item && confirm('이 글을 삭제할까요?')) {
        await dbDelete('memos', item.id);
        toast('삭제했어요');
      }
      return;
    }
  });
  $('#memoList').addEventListener('change', async (e) => {
    const cb = e.target.closest('[data-toggle-memo]');
    if (!cb) return;
    const done = cb.checked;
    await dbUpdate('memos', cb.dataset.toggleMemo, { done, done_at: done ? new Date().toISOString() : null });
  });

  // 회의실
  $('#btnSendChat').addEventListener('click', () => sendChat());
  $('#chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChat(); }
  });
  $('#chatInput').addEventListener('input', (e) => autoGrow(e.target));
  $('#btnSummonAll').addEventListener('click', summonAll);
  $('#btnDiscuss').addEventListener('click', startDiscussion);
  // 말풍선의 × — 잘못 온 오류 메시지 같은 것을 기기·서버 양쪽에서 지운다
  $('#chatLog').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-del-msg]');
    if (!btn) return;
    const id = btn.dataset.delMsg;
    const msg = state.messages.find((m) => m.id === id);
    if (!msg) return;
    if (!confirm('이 메시지를 삭제할까요? 다른 기기에서도 함께 사라져요.')) return;
    await dbDelete('messages', id);
    toast('메시지를 삭제했어요');
  });
  $('#mentionRow').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mention], [data-discuss], [data-open-settings]');
    if (!b) return;
    if (b.dataset.openSettings) { openSettings(); return; }
    if (b.dataset.discuss) { startDiscussion(); return; }
    if (b.dataset.mention === '전체') { summonAll(); return; }
    const input = $('#chatInput');
    const token = `@${b.dataset.mention} `;
    if (!input.value.includes(token)) input.value = token + input.value;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });

  // 설정
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnSaveSettings').addEventListener('click', saveSettingsFromForm);
  // 사원 활성화 스위치는 누르는 즉시 반영·저장한다(키 입력과 달리 저장 버튼을 기다리지 않음)
  $('#settingsModal').addEventListener('change', (e) => {
    const cb = e.target.closest('[data-staff-toggle]');
    if (!cb) return;
    setStaffEnabled(cb.dataset.staffToggle, cb.checked);
    saveSettings();
    const card = cb.closest('.key-card');
    if (card) card.classList.toggle('is-enabled', cb.checked);
    updateStaffCount();
    renderAll();
    if (state.sb.on) pushMembers();
  });
  $('#btnOnlyKeyed').addEventListener('click', () => applyStaffPreset('keyed'));
  $('#btnEnableAll').addEventListener('click', () => applyStaffPreset('all'));
  $('#btnHideAll').addEventListener('click', () => applyStaffPreset('none'));
  $('#btnAddPickle').addEventListener('click', () => {
    const name = $('#newPickleName').value.trim();
    if (!name) { $('#newPickleName').focus(); return; }
    const emoji = $('#newPickleEmoji').value.trim() || '🧩';
    const palette = ['#7c5cff', '#0ea5e9', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6'];
    state.pickles.push({
      id: 'pickle-' + uid().slice(0, 8), name, role: 'staff', kind: 'pickle',
      emoji, color: palette[state.pickles.length % palette.length], status: 'ready'
    });
    $('#newPickleName').value = ''; $('#newPickleEmoji').value = '';
    saveLocal(); renderPickleList(); renderAll();
    toast(name + ' 사원을 명부에 추가했어요');
  });
  $('#pickleList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-del-pickle]');
    if (!b) return;
    const p = state.pickles.find((x) => x.id === b.dataset.delPickle);
    if (!p) return;
    if (!confirm(`${p.name}을(를) 명부에서 내보낼까요? (남긴 글은 그대로 남아요)`)) return;
    state.pickles = state.pickles.filter((x) => x.id !== p.id);
    saveLocal(); renderPickleList(); renderAll();
    toast('명부에서 내보냈어요');
  });
  $('#btnTestSb').addEventListener('click', async () => {
    const prev = { url: state.settings.sbUrl, key: state.settings.sbKey };
    state.settings.sbUrl = $('#setSbUrl').value.trim();
    state.settings.sbKey = $('#setSbKey').value.trim();
    if (!state.settings.sbUrl || !state.settings.sbKey) {
      setSbStatus('bad', 'URL과 anon key를 먼저 입력해 주세요.');
      state.settings.sbUrl = prev.url; state.settings.sbKey = prev.key;
      return;
    }
    setSbStatus('', '연결 확인 중…');
    const ok = await connectSupabase({ silent: true });
    if (!ok) { state.settings.sbUrl = prev.url; state.settings.sbKey = prev.key; }
  });
  $('#btnCopySchema').addEventListener('click', () => copyText(SCHEMA_SQL, 'schema.sql을 복사했어요'));
  $('#btnOpenGuide').addEventListener('click', () => { closeModal('settingsModal'); openGuide(); });
  $('#btnExport').addEventListener('click', exportJSON);
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) { try { await importJSON(f); } catch (err) { toast('파일을 읽지 못했어요'); } }
    e.target.value = '';
  });

  // 가이드
  $('#btnGuide').addEventListener('click', openGuide);
  $$('[data-guide]').forEach((b) => b.addEventListener('click', () => {
    $$('[data-guide]').forEach((x) => x.classList.toggle('is-active', x === b));
    $$('[data-pane]').forEach((p) => p.classList.toggle('is-active', p.dataset.pane === b.dataset.guide));
  }));
  $('#btnCopySchema2').addEventListener('click', () => copyText(SCHEMA_SQL, 'schema.sql을 복사했어요'));
  $('#btnCopyInvite').addEventListener('click', () => copyText(inviteText(), '초대 정보를 복사했어요'));
  $('#btnCopyInvitePrompt').addEventListener('click', () => copyText(invitePrompt(), '연동 요청 프롬프트를 복사했어요'));
  $$('[data-copy-target]').forEach((b) => b.addEventListener('click', () => {
    const el = document.getElementById(b.dataset.copyTarget);
    copyText(el ? el.textContent : '', '복사했어요');
  }));

  // 모달 공통
  document.addEventListener('click', (e) => {
    const close = e.target.closest('[data-close]');
    if (close) closeModal(close.dataset.close);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      $$('.modal:not([hidden])').forEach((m) => closeModal(m.id));
      toggleChatZoom(false);
    }
  });

  window.addEventListener('beforeunload', () => { if (state.sb.on) { /* 마지막 상태는 이미 저장됨 */ } });
}

function openGuide() {
  refreshGuide();
  openModal('guideModal');
}

/* ---------------------------------------------------------------- 시작 */
function init() {
  loadLocal();
  const now = new Date();
  state.ui.cal = { y: now.getFullYear(), m: now.getMonth() };
  bindEvents();
  renderAll();
  // 휴대폰으로 열면 회의실(대화창)부터 — 좁은 화면에서 가장 자주 보는 화면이다
  setMobileView(isMobileLayout() ? 'chat' : 'schedule');
  refreshGuide();
  updateDiscussButton();
  if (state.settings.sbUrl && state.settings.sbKey) connectSupabase({ silent: true });
  else setSbStatus('', '아직 연결되지 않았어요.');
}

document.addEventListener('DOMContentLoaded', init);
