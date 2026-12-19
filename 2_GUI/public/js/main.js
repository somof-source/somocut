// 부트스트랩: 서버 이벤트(SSE) 연결 · 단축키 · 내보내기 · 텍스트 렌더 캐시 동기화
import { store, subscribe, emit, setProject, api, h, toast, setPlayhead, undo, redo, select, setUI, PROJECT, withProject } from './store.js';
import { projectDuration, textCacheKey, findClip } from '/shared/ops.mjs';
import { togglePlay, pause } from './preview.js';
import { splitAtPlayhead, deleteSelection, rippleDeleteSelection, flashClips, fitZoom } from './timeline.js';
import './library.js';
import './projects.js';
import './workflow.js';
import { RATIOS, ratioLabel, openCanvasModal } from './inspector.js';
import { agentPillState } from './agent.js';
import { drawText } from './text.js';
import { dispatch } from './store.js';
import { canExport } from '/shared/workflow.mjs';

// ---------- 서버 이벤트 ----------
function connect() {
  const es = new EventSource(withProject('/events'));
  es.addEventListener('hello', e => {
    const d = JSON.parse(e.data);
    // 서버가 새 화면 코드로 다시 켜졌으면 이 탭도 새 코드로 갈아탄다 (낡은 코드로 텍스트를 렌더하지 않도록)
    if (window.__somoBuild && d.build && d.build !== window.__somoBuild) { location.reload(); return; }
    window.__somoBuild = d.build;
    store.assets = d.assets || {};
    store.agent = d.agent; store.requests = d.requests; store.activity = d.activity; store.exportJob = d.exportJob; store.workflow = d.workflow;
    store.project = null;
    store.missing = [];
    setProject(d.project);
    setMissing(d.missing || []);
    emit('agent'); emit('assets');
  });
  es.addEventListener('workflow', e => { store.workflow = JSON.parse(e.data); emit('workflow'); });
  es.addEventListener('missing', e => setMissing(JSON.parse(e.data)));
  es.addEventListener('project', e => {
    const { project, activity } = JSON.parse(e.data);
    setProject(project);
    if (activity && !store.activity.some(a => a.seq === activity.seq)) {
      store.activity.push(activity);
      emit('activity');
      if (activity.author === 'agent') {
        toast(`🤖 AI: ${activity.summary}`, 'agent');
        requestAnimationFrame(() => flashClips(activity.touched || []));
      }
    }
  });
  es.addEventListener('assets', e => { store.assets = JSON.parse(e.data); emit('assets'); });
  es.addEventListener('agent', e => {
    const d = JSON.parse(e.data);
    const before = new Map(store.requests.map(r => [r.id, r.messages.length]));
    store.requests = d.requests; store.agent = d.status;
    for (const r of d.requests) if ((before.get(r.id) ?? r.messages.length) < r.messages.length) toast(`🤖 ${r.messages.at(-1).text.slice(0, 80)}`, 'agent');
    emit('agent');
  });
  es.addEventListener('ping', e => { store.agent = JSON.parse(e.data).agent; emit('agent'); });
  es.addEventListener('export', e => { store.exportJob = JSON.parse(e.data); emit('export'); });
  es.onerror = () => { pill.querySelector('.label').textContent = '서버 연결 끊김'; };
}
// 원본 파일을 못 찾는 소재 — 미리보기에서 빠지므로 조용히 넘어가지 않고 알린다 (목록이 바뀔 때만)
function setMissing(ids) {
  if (ids.join() === store.missing.join()) return;
  store.missing = ids;
  emit('assets');
  if (!ids.length) return;
  const names = ids.map(id => store.project.media.find(m => m.id === id)?.name).filter(Boolean);
  toast(`원본 파일을 못 찾는 소재 ${ids.length}개: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ' 외' : ''} — 미리보기·내보내기에서 빠질 수 있어요`, 'error');
}

// ---------- 상단 바 ----------
const pill = document.getElementById('agentPill');
function renderTop() {
  const p = store.project;
  if (!p) return;
  const s = agentPillState();
  pill.className = `agent-pill ${s.cls}`;
  pill.querySelector('.label').textContent = s.label;
  const rs = document.getElementById('ratioSelect');
  const cur = ratioLabel(p.canvas);
  rs.replaceChildren(...RATIOS.map(r => h('option', { value: r.label, selected: r.label === cur }, r.label)), cur === '사용자 지정' ? h('option', { selected: true, value: '' }, '사용자 지정') : null, h('option', { value: '__match' }, '첫 영상에 맞추기'), h('option', { value: '__custom' }, '설정…'));
}
pill.onclick = () => setUI({ rightTab: 'agent' });
document.getElementById('ratioSelect').onchange = e => {
  if (e.target.value === '__custom') { renderTop(); return openCanvasModal(); }
  if (e.target.value === '__match') { renderTop(); return dispatch([{ op: 'matchCanvas' }]); }
  const r = RATIOS.find(x => x.label === e.target.value);
  if (r) dispatch([{ op: 'setCanvas', width: r.w, height: r.h }]);
};
document.getElementById('btnFullscreen').onclick = () => document.getElementById('stage').requestFullscreen?.();

// ---------- 텍스트 렌더 캐시 (내보내기·AI 스냅샷이 쓰는 PNG) ----------
let syncTimer, syncing = Promise.resolve();
export function syncTextCache() {
  syncing = syncing.then(async () => {
    const p = store.project;
    if (!p) return;
    const clips = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'text');
    if (!clips.length) return;
    const byKey = new Map(clips.map(c => [textCacheKey(c, p.canvas), c]));
    const { missing } = await api('POST', '/api/textcache/missing', { keys: [...byKey.keys()] });
    if (!missing.length) return;
    await document.fonts.ready;
    const cv = document.createElement('canvas');
    cv.width = p.canvas.width; cv.height = p.canvas.height;
    const ctx = cv.getContext('2d');
    for (const key of missing) {
      const c = byKey.get(key);
      const s = c.style || {};
      if (s.font) await document.fonts.load(`${s.weight || (s.bold === false ? 400 : 700)} 40px "${s.font}"`).catch(() => {});
      ctx.clearRect(0, 0, cv.width, cv.height);
      drawText(ctx, c, cv.width, cv.height, 1);
      const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
      await fetch(withProject(`/api/textcache/${key}`), { method: 'PUT', body: blob });
    }
  }).catch(e => console.warn('text cache', e));
  return syncing;
}
subscribe(kind => {
  if (kind === 'project') { clearTimeout(syncTimer); syncTimer = setTimeout(syncTextCache, 400); renderTop(); }
  if (kind === 'agent') renderTop();
  if (kind === 'export') renderExportModal();
});

// ---------- 내보내기 ----------
let exportOpen = false;
async function startExport() {
  pause();
  exportOpen = true;
  try {
    await syncTextCache();
    store.exportJob = await api('POST', '/api/export', { author: 'user', force: !canExport(store.project, store.workflow) && confirm('아직 검증을 통과하지 않았어요.\n검은 화면이나 빠진 자막이 있을 수 있습니다. 그래도 내보낼까요?') });
  } catch (e) { toast(e.message, 'error'); exportOpen = false; }
  renderExportModal();
}
function renderExportModal() {
  const root = document.getElementById('modalRoot');
  const j = store.exportJob;
  if (!exportOpen || !j) return;
  const close = () => { exportOpen = false; root.replaceChildren(); };
  const done = !j.running && !j.error;
  root.replaceChildren(h('div', { class: 'modal-back' }, h('div', { class: 'modal' },
    h('h3', {}, j.running ? '내보내는 중…' : j.error ? '내보내기 실패' : '내보내기 완료'),
    h('div', { class: 'progress' }, h('div', { style: { width: `${Math.round((j.progress || 0) * 100)}%` } })),
    h('div', { class: 'muted' }, `${Math.round((j.progress || 0) * 100)}% · ${store.project.canvas.width}×${store.project.canvas.height} H.264 MP4`),
    h('div', { class: 'path', style: { marginTop: '8px' } }, j.output),
    j.error ? h('pre', { class: 'path', style: { whiteSpace: 'pre-wrap', color: '#ffb3ba', maxHeight: '160px', overflow: 'auto' } }, j.error) : null,
    h('div', { class: 'foot' },
      done ? h('button', { class: 'btn', onclick: () => api('POST', '/api/reveal', { path: j.output }) }, 'Finder에서 보기') : null,
      h('button', { class: `btn ${done ? 'primary' : ''}`, onclick: close }, j.running ? '백그라운드로' : '닫기')))));
}
document.getElementById('btnExport').onclick = startExport;

// ---------- 단축키 ----------
window.addEventListener('keydown', e => {
  const tag = e.target.tagName;
  if (tag === 'TEXTAREA' || (tag === 'INPUT' && !['range', 'checkbox', 'color'].includes(e.target.type)) || tag === 'SELECT') return;
  const mod = e.metaKey || e.ctrlKey;
  const fps = store.project?.canvas.fps || 30;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if ((mod && e.key.toLowerCase() === 'b') || (!mod && !e.altKey && e.key.toLowerCase() === 's')) { e.preventDefault(); splitAtPlayhead(); } // 원격 데스크톱에서 ⌘ 조합이 안 먹을 때를 위해 S 단독도
  else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); e.shiftKey ? rippleDeleteSelection() : deleteSelection(); } // ⇧ = 지우고 당기기
  else if (e.key === 'ArrowLeft') { e.preventDefault(); pause(); setPlayhead(store.playhead - (e.shiftKey ? 1 : 1 / fps)); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); pause(); setPlayhead(store.playhead + (e.shiftKey ? 1 : 1 / fps)); }
  else if (e.key === 'Home') { pause(); setPlayhead(0); }
  else if (e.key === 'End') { pause(); setPlayhead(projectDuration(store.project)); }
  else if (e.key === 'Escape') select([]);
  else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); select(store.project.tracks.flatMap(t => t.clips.map(c => c.id))); }
  else if (e.shiftKey && e.key.toLowerCase() === 'z') fitZoom();
});

api('GET', '/api/info').then(info => { store.info = info; emit('ui'); }).catch(() => {});
connect();
