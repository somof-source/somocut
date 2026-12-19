// AI 에이전트 협업 패널 — 요청함(사용자 → 에이전트) + 답장 + 편집 기록(누가 무엇을)
import { store, h, api, toast, select, emit } from './store.js';

let draft = '';
let restoreFocus = false;
const QUICK = [
  '여기 이 말은 빼 주세요',
  '여기 자막 글자가 틀렸어요: ',
  '여기를 더 강조해 주세요',
  '여기 화면이 지루해요',
  '이 영상으로 쇼츠 만들어 주세요',
];
const STATUS = { pending: '대기', working: '작업 중', done: '완료', failed: '실패', cancelled: '취소' };

export function agentPillState() {
  const a = store.agent;
  const working = store.requests.some(r => r.status === 'working');
  if (working) return { cls: 'busy', label: 'AI 작업 중' };
  if (a.waiting) return { cls: 'waiting', label: 'AI 대기 중' };
  if (a.online) return { cls: 'online', label: 'AI 연결됨' };
  return { cls: '', label: 'AI 오프라인' };
}

async function send(text) {
  text = text.trim();
  if (!text) return;
  try {
    await api('POST', '/api/agent/request', { text });
    draft = '';
    if (!store.agent.waiting) toast('요청을 남겼습니다. Claude Code가 요청함을 확인하면 처리합니다.');
  } catch (e) { toast(e.message, 'error'); }
}

export function renderAgent() {
  const a = store.agent;
  const pill = agentPillState();
  const status = h('div', { class: 'agent-status' },
    a.waiting
      ? [h('b', {}, '● AI가 요청을 기다리는 중'), h('br'), '고치고 싶은 곳에서 멈춘 뒤 말로 적어 주세요. 편집 용어를 몰라도 됩니다.']
      : a.online
        ? [h('b', {}, '● AI 연결됨'), h('br'), '요청을 남기면 다음 확인 때 처리합니다.']
        : [h('b', {}, '○ 에이전트가 대기하고 있지 않음'), h('br'),
          'Claude Code에 ', h('code', {}, '편집기 요청 처리해 줘'), ' 라고 말하면 연결됩니다. 요청은 미리 남겨 둘 수 있습니다.']);

  const thread = h('div', { class: 'thread' });
  const reqs = store.requests.slice(-40);
  if (!reqs.length) thread.append(h('div', { class: 'muted', style: { textAlign: 'center', marginTop: '20px', lineHeight: 1.7 } }, '고치고 싶은 곳에서 영상을 멈추고 말로 적어 주세요.', h('br'), '지금 보고 있는 위치가 함께 전달됩니다.'));
  for (const r of reqs) {
    const ctx = r.context || {};
    thread.append(h('div', { class: 'msg user' }, r.text,
      h('div', { class: 'meta' }, h('span', { class: `status-badge ${r.status}` }, STATUS[r.status] || r.status),
        `${(ctx.playhead ?? 0).toFixed(1)}s`, ctx.selection?.length ? `· 선택 ${ctx.selection.length}개` : '',
        r.status === 'pending' ? h('button', { class: 'btn small', onclick: () => api('POST', '/api/agent/cancel', { id: r.id }) }, '취소') : null)));
    for (const m of r.messages) thread.append(h('div', { class: 'msg agent' }, m.text, h('div', { class: 'meta' }, '🤖 ' + new Date(m.time).toLocaleTimeString())));
  }

  const ta = h('textarea', { id: 'agentInput', placeholder: '예) 여기서 제가 말을 더듬었어요. 빼 주세요  (⌘+Enter 전송)' }, draft);
  ta.oninput = () => (draft = ta.value);
  ta.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); restoreFocus = true; send(ta.value); }
  };
  const composer = h('div', { class: 'composer' },
    h('div', { class: 'quick' }, QUICK.map(q => h('button', { onclick: () => { draft = q; ta.value = q; ta.focus(); } }, q))),
    ta,
    h('div', { class: 'inline' },
      h('span', { class: 'muted' }, `${pill.label} · 대기 요청 ${store.requests.filter(r => r.status === 'pending').length}개`),
      h('button', { class: 'btn primary', onclick: () => { restoreFocus = true; send(ta.value); } }, '보내기')));

  const acts = store.activity.slice(-60).reverse();
  const log = h('details', { class: 'activity', open: store.ui.activityOpen ? true : null, ontoggle: e => (store.ui.activityOpen = e.target.open) },
    h('summary', {}, `편집 기록 (${acts.length})`),
    acts.map(x => h('div', { class: 'act', title: '클릭하면 관련 클립 선택', onclick: () => x.touched?.length && select(x.touched) },
      h('span', { class: `who ${x.author}` }, x.author === 'agent' ? 'AI' : x.author === 'user' ? '나' : '시스템'),
      h('span', {}, x.summary),
      h('span', { style: { marginLeft: 'auto', flex: 'none' } }, new Date(x.time).toLocaleTimeString().replace(/^(오전|오후) /, '')))));

  const root = h('div', { class: 'agent-panel' }, status, thread, composer, log);
  requestAnimationFrame(() => {
    thread.scrollTop = thread.scrollHeight;
    if (restoreFocus || document.activeElement === document.body && draft) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); restoreFocus = false; }
  });
  return root;
}
