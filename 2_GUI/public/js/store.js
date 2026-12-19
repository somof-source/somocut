// UI 상태 + 서버 통신. 편집은 반드시 dispatch() → 서버 applyOps 를 거친다.
import { deepMerge, findClip } from '/shared/ops.mjs';

// 이 탭이 편집하는 프로젝트 — 주소의 ?project= 로 정해진다 (탭마다 다른 프로젝트를 열 수 있음).
// 주소에 없으면 서버의 기본 프로젝트(마지막으로 연 프로젝트)로 주소를 채운다.
let projectName = new URLSearchParams(location.search).get('project');
if (!projectName) {
  projectName = (await (await fetch('/api/projects')).json()).default;
  history.replaceState(null, '', `?project=${encodeURIComponent(projectName)}`);
}
export const PROJECT = projectName;
// 프로젝트 범위의 모든 서버 주소는 이 함수를 거친다 — 다른 프로젝트로 요청이 새지 않게
export const withProject = url => `${url}${url.includes('?') ? '&' : '?'}project=${encodeURIComponent(PROJECT)}`;

export const store = {
  project: null,
  assets: {},            // mediaId → 썸네일 생성 시각
  missing: [],           // 원본 파일을 못 찾는 mediaId (서버가 옮겨진 원본을 찾고 남은 것)
  selection: [],         // clip ids
  playhead: 0,
  playing: false,
  overrides: {},         // clipId → 미확정 패치 (슬라이더 드래그 중 미리보기)
  activity: [],
  requests: [],
  agent: { online: false, waiting: false, pending: 0 },
  exportJob: null,
  workflow: null,
  ui: { leftTab: 'media', leftSub: {}, rightTab: 'agent', inspectorTab: {}, pps: 60, snap: true, mediaFilter: 'all' },
};

const subs = new Set();
export function subscribe(fn) { subs.add(fn); return () => subs.delete(fn); }
// kind: project | selection | time | preview | ui | agent | export | assets | activity
export function emit(kind, data) { for (const fn of subs) fn(kind, data); }

export async function api(method, path, body, raw) {
  const res = await fetch(withProject(path), {
    method,
    headers: raw ? raw.headers : body ? { 'content-type': 'application/json' } : {},
    body: raw ? raw.body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export function setProject(p) {
  if (store.project && p.version < store.project.version && p.name === store.project.name) return;
  store.project = p;
  const before = store.selection.length;
  store.selection = store.selection.filter(id => findClip(p, id));
  emit('project');
  if (before !== store.selection.length) { emit('selection'); reportView(); }
}

export async function dispatch(ops, note) {
  try {
    const r = await api('POST', '/api/ops', { ops, author: 'user', note });
    setProject(r.project);
    return r.results;
  } catch (e) {
    toast(e.message, 'error');
    throw e;
  }
}
export async function undo() { try { setProject((await api('POST', '/api/undo', {})).project); } catch (e) { toast(e.message, 'error'); } }
export async function redo() { try { setProject((await api('POST', '/api/redo', {})).project); } catch (e) { toast(e.message, 'error'); } }

export function select(ids, additive = false) {
  ids = ids.filter(Boolean);
  if (additive) {
    const s = new Set(store.selection);
    for (const id of ids) s.has(id) ? s.delete(id) : s.add(id);
    store.selection = [...s];
  } else store.selection = ids;
  emit('selection');
  reportView();
}
export const selectedClips = () => store.selection.map(id => findClip(store.project, id)).filter(Boolean);

export function setPlayhead(t, { fromPlayback = false } = {}) {
  store.playhead = Math.max(0, t);
  emit('time', { fromPlayback });
  if (!fromPlayback) reportView();
}

export function override(id, patch) {
  store.overrides[id] = deepMerge(store.overrides[id] || {}, patch);
  emit('preview');
}
export function clearOverride(ids) {
  for (const id of [].concat(ids)) delete store.overrides[id];
  emit('preview');
}
export const effective = clip => (store.overrides[clip.id] ? deepMerge(clip, store.overrides[clip.id]) : clip);

let viewTimer;
export function reportView() {
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => api('POST', '/api/view', { playhead: store.playhead, selection: store.selection }).catch(() => {}), 250);
}

export function setUI(patch) { Object.assign(store.ui, patch); emit('ui'); }

export function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 5000 : 2600);
}

// 경로 도우미: 'style.bg.color' 형태
export function getPath(obj, path, def) {
  const v = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
  return v === undefined ? def : v;
}
export function patchFor(path, value) {
  const keys = path.split('.');
  const root = {};
  let o = root;
  keys.slice(0, -1).forEach(k => (o = o[k] = {}));
  o[keys.at(-1)] = value;
  return root;
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

export function timecode(t, fps) {
  const f = Math.floor((t % 1) * fps + 1e-6);
  const s = Math.floor(t) % 60, m = Math.floor(t / 60) % 60, hh = Math.floor(t / 3600);
  return [hh, m, s, f].map(n => String(n).padStart(2, '0')).join(':');
}
// ?v= : 서버가 미디어(예: HDR→SDR 사본)를 바꾸면 브라우저 캐시를 쓰지 않도록
export const mediaUrl = id => withProject(`/media/${id}?v=${store.assets[id] || 0}`);
export const assetUrl = (id, kind) => withProject(`/cache/${id}.${kind}?v=${store.assets[id] || 0}`);
