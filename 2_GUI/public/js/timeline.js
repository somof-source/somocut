// 타임라인 — 트랙/클립 표시, 이동·트림·분할, 스냅, 라이브러리 드롭, 줌
import { store, subscribe, h, dispatch, select, setPlayhead, setUI, undo, redo, assetUrl, toast, selectedClips } from './store.js';
import { clipDuration, clipEnd, clipSpeed, sourceAt, findMedia, findClip, projectDuration, mainGaps, closeGapsOps, rippleDeleteOps } from '/shared/ops.mjs';
import { isNeutral, PRESETS } from '/shared/color.mjs';
import { DRAG_MIME, itemFromRef, activate } from './library.js';
import { pause } from './preview.js';

const toolbarEl = document.getElementById('tlToolbar');
const scroll = document.getElementById('tlScroll');
const HEAD_W = 112;
const ROW_H = { main: 66, video: 50, text: 30, audio: 44 };
const SPRITE_N = 24;
const SNAP_PX = 8;

let playheadEl, snapEl, laneWidth = 0;
let drag = null, pendingRender = false;

const pps = () => store.ui.pps;
const orderedTracks = p => [...p.tracks.filter(t => t.kind !== 'audio').reverse(), ...p.tracks.filter(t => t.kind === 'audio')];
const rowHeight = t => (t.id === 'main' ? ROW_H.main : ROW_H[t.kind]);
const laneX = e => e.clientX - scroll.getBoundingClientRect().left + scroll.scrollLeft - HEAD_W;

// ---------- 툴바 ----------
const svg = d => `<svg viewBox="0 0 24 24">${d}</svg>`;
const I = {
  undo: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h11a5 5 0 010 10h-2"/>'),
  redo: svg('<path d="M15 7l5 5-5 5"/><path d="M20 12H9a5 5 0 000 10h2"/>'),
  split: svg('<path d="M12 3v18"/><path d="M5 8l-2 4 2 4M19 8l2 4-2 4"/>'),
  del: svg('<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13"/>'),
  snap: svg('<path d="M6 4v7a6 6 0 0012 0V4"/><path d="M6 8h4M14 8h4"/>'),
  zin: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4M8 11h6M11 8v6"/>'),
  zout: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4-4M8 11h6"/>'),
  fit: svg('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
};
function renderToolbar() {
  const has = store.selection.length > 0;
  const zoom = h('input', { type: 'range', min: 0, max: 100, value: ppsToSlider(pps()), title: '타임라인 확대/축소 (⌘+휠)' });
  zoom.oninput = () => setZoom(sliderToPps(Number(zoom.value)));
  toolbarEl.replaceChildren(
    h('button', { class: 'icon-btn', title: '되돌리기 (⌘Z)', html: I.undo, onclick: undo }),
    h('button', { class: 'icon-btn', title: '다시 실행 (⇧⌘Z)', html: I.redo, onclick: redo }),
    h('span', { class: 'sep' }),
    h('button', { class: 'icon-btn', title: '분할 (S 또는 ⌘B) — 선택 클립, 없으면 재생헤드 아래 메인 트랙 클립', html: I.split, onclick: splitAtPlayhead }),
    h('button', { class: 'icon-btn', title: '삭제 (Delete) · 지우고 당기기 (⇧Delete)', html: I.del, disabled: !has, onclick: e => (e.shiftKey ? rippleDeleteSelection() : deleteSelection()) }),
    h('button', { class: 'btn small', title: '메인 트랙 빈자리를 전부 당긴다 (빈자리에 걸친 자막·연출도 함께, 효과음은 통째로 유지)', disabled: !mainGaps(store.project).length, onclick: closeGaps }, `⇤ 빈자리 당기기${mainGaps(store.project).length ? ` (${mainGaps(store.project).length})` : ''}`),
    h('span', { class: 'spacer' }),
    h('button', { class: `icon-btn ${store.ui.snap ? 'on' : ''}`, title: '자석 스냅', html: I.snap, onclick: () => setUI({ snap: !store.ui.snap }) }),
    h('span', { class: 'sep' }),
    h('button', { class: 'icon-btn', title: '축소', html: I.zout, onclick: () => setZoom(pps() / 1.4) }),
    zoom,
    h('button', { class: 'icon-btn', title: '확대', html: I.zin, onclick: () => setZoom(pps() * 1.4) }),
    h('button', { class: 'icon-btn', title: '전체 보기', html: I.fit, onclick: fitZoom }),
  );
}
const MIN_PPS = 2, MAX_PPS = 600;
const sliderToPps = v => MIN_PPS * Math.pow(MAX_PPS / MIN_PPS, v / 100);
const ppsToSlider = p => (Math.log(p / MIN_PPS) / Math.log(MAX_PPS / MIN_PPS)) * 100;
function setZoom(p, anchorX) {
  const old = pps();
  p = Math.max(MIN_PPS, Math.min(MAX_PPS, p));
  const ax = anchorX ?? (store.playhead * old - scroll.scrollLeft);
  const t = (scroll.scrollLeft + ax) / old;
  setUI({ pps: p });
  scroll.scrollLeft = t * p - ax;
}
export function fitZoom() {
  const d = projectDuration(store.project);
  setZoom((scroll.clientWidth - HEAD_W - 40) / Math.max(d, 5));
  scroll.scrollLeft = 0;
}

export function splitAtPlayhead() {
  const t = store.playhead, p = store.project;
  let targets = selectedClips().map(f => f.clip);
  if (!targets.length) targets = p.tracks.find(tr => tr.id === 'main').clips;
  targets = targets.filter(c => t > c.start + 0.05 && t < clipEnd(c) - 0.05);
  if (!targets.length) return toast('재생헤드 위치에 분할할 클립이 없습니다', 'error');
  dispatch(targets.map(c => ({ op: 'split', id: c.id, at: t })));
}
// 지우고 당기기 (⇧Delete): 선택한 메인 트랙 클립 구간을 모든 트랙에서 잘라내고 뒤를 당긴다
export function rippleDeleteSelection() {
  if (!store.selection.length) return;
  const ops = rippleDeleteOps(store.project, store.selection);
  if (!ops.some(o => o.op === 'rippleDelete')) return deleteSelection(); // 메인 트랙 클립이 없으면 그냥 지우기
  dispatch(ops).then(() => select([]));
}
export function closeGaps() {
  const ops = closeGapsOps(store.project);
  if (!ops.length) return toast('당길 빈자리가 없습니다');
  dispatch(ops).then(() => toast(`빈자리 ${ops.length}곳을 당겼습니다`));
}
export function deleteSelection() {
  if (!store.selection.length) return;
  dispatch([{ op: 'delete', ids: store.selection }]).then(() => select([]));
}

// ---------- 렌더 ----------
function ticks(width) {
  const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  const step = steps.find(s => s * pps() >= 70) || 600;
  const minor = step / 5;
  const out = [];
  const fmt = s => (step < 1 ? `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}` : `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.round(s % 60)).padStart(2, '0')}`);
  for (let t = 0; t * pps() <= width; t = Math.round((t + minor) * 1000) / 1000) {
    const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    out.push(h('div', { class: `tick ${major ? 'major' : ''}`, style: { left: `${t * pps()}px` } }, major ? h('span', {}, fmt(t)) : null));
  }
  return out;
}

function render() {
  const p = store.project;
  if (!p) return;
  if (drag) { pendingRender = true; return; }
  const dur = projectDuration(p);
  laneWidth = Math.max(scroll.clientWidth - HEAD_W, (dur + 20) * pps());
  const grid = h('div', { class: 'tl-grid', style: { width: `${HEAD_W + laneWidth}px` } });

  const ruler = h('div', { class: 'tl-ruler', style: { width: `${laneWidth}px` } }, ticks(laneWidth));
  ruler.addEventListener('pointerdown', scrubStart);
  grid.append(h('div', { class: 'tl-ruler-row' }, h('div', { class: 'tl-head' }, h('span', { class: 'tname' }, '')), ruler));
  grid.append(h('div', { class: 'tl-row tl-newtrack', 'data-new': '1' }, h('div', { class: 'tl-head' }), h('div', { class: 'tl-lane' })));

  for (const t of orderedTracks(p)) grid.append(trackRow(p, t));

  playheadEl = h('div', { class: 'playhead' });
  snapEl = h('div', { class: 'snap-line' });
  grid.append(playheadEl, snapEl);
  const sl = scroll.scrollLeft, st = scroll.scrollTop;
  scroll.replaceChildren(grid);
  scroll.scrollLeft = sl; scroll.scrollTop = st;
  updatePlayhead();
}

function trackRow(p, t) {
  const H = rowHeight(t);
  const icon = { video: '▣', text: 'T', audio: '♪' }[t.kind];
  const head = h('div', { class: 'tl-head', style: { height: `${H}px` } },
    h('span', {}, icon),
    h('span', { class: 'tname', title: t.id }, t.id === 'main' ? '메인' : t.name),
    t.kind !== 'text' ? h('button', { class: `icon-btn ${t.muted ? 'on' : ''}`, title: t.muted ? '소리 켜기' : '음소거', onclick: () => dispatch([{ op: 'updateTrack', id: t.id, set: { muted: !t.muted } }]) }, t.muted ? '🔇' : '🔊') : null,
    t.kind !== 'audio' ? h('button', { class: `icon-btn ${t.hidden ? 'on' : ''}`, title: t.hidden ? '보이기' : '숨기기', onclick: () => dispatch([{ op: 'updateTrack', id: t.id, set: { hidden: !t.hidden } }]) }, t.hidden ? '◌' : '◉') : null,
    t.kind !== 'text' ? h('button', { class: `icon-btn voice ${t.voice ? 'on' : ''}`, title: t.voice ? '목소리 보정 켜짐 — 누르면 끔' : '목소리 보정 (저음 정리·또렷하게·크기 고르게)', onclick: () => dispatch([{ op: 'updateTrack', id: t.id, set: { voice: !t.voice } }]) }, '🎙') : null,
  );
  const lane = h('div', { class: 'tl-lane', style: { height: `${H}px` } });
  if (t.id === 'main' && !t.clips.length) lane.append(h('div', { class: 'main-empty' }, '▤  미디어를 여기로 끌어와 편집을 시작하세요'));
  for (const c of t.clips) lane.append(clipEl(p, t, c, H));
  lane.addEventListener('pointerdown', e => { if (e.target === lane) marqueeStart(e); });
  return h('div', { class: `tl-row ${t.id === 'main' ? 'main' : ''}`, 'data-track': t.id, 'data-kind': t.kind }, head, lane);
}

const isSticker = c => c.type === 'text' && /^\p{Extended_Pictographic}/u.test(c.text) && c.text.length <= 4;
function clipEl(p, t, c, H) {
  const w = Math.max(4, clipDuration(c) * pps());
  const el = h('div', {
    class: `clip ${c.type} ${isSticker(c) ? 'is-sticker' : ''} ${store.selection.includes(c.id) ? 'selected' : ''}`,
    'data-id': c.id,
    style: { left: `${c.start * pps()}px`, width: `${w}px` },
  });
  const m = c.mediaId && findMedia(p, c.mediaId);
  if (c.type === 'video' || c.type === 'image') {
    el.append(strip(c, m, w, H - 6));
    if (m?.hasAudio && c.type === 'video') el.append(h('div', { class: 'wave', style: waveStyle(c, m) }));
  }
  if (c.type === 'audio') Object.assign(el.style, waveStyle(c, m));
  const sp = clipSpeed(c);
  const name = c.type === 'text' ? `T  ${c.text.replace(/\n/g, ' ')}` : `${sp !== 1 ? `⏩${sp}x  ` : ''}${m?.name || '?'}  ${clipDuration(c).toFixed(1)}s`;
  el.append(h('div', { class: 'label' }, name));
  if ((c.type === 'video' || c.type === 'image') && !isNeutral(c.color)) el.append(h('div', { class: 'fx' }, `🎨 ${PRESETS[c.filter]?.label || '보정'}`));
  const fxName = e => ({ 'whip-left': '휩←', 'whip-right': '휩→', 'zoom-in': '줌+', 'zoom-out': '줌−' }[e] || '');
  if (c.fadeIn > 0 && fxName(c.inEffect)) el.append(h('div', { class: 'fx', style: { left: '4px', right: 'auto' } }, fxName(c.inEffect)));
  if (c.fadeOut > 0 && fxName(c.outEffect)) el.append(h('div', { class: 'fx', style: { bottom: 'auto', top: '2px' } }, fxName(c.outEffect)));
  if (c.fadeIn > 0) el.append(h('div', { class: 'fade-in', style: { width: `${c.fadeIn * pps()}px` } }));
  if (c.fadeOut > 0) el.append(h('div', { class: 'fade-out', style: { width: `${c.fadeOut * pps()}px` } }));
  // 키프레임 ◆ (모든 속성의 점 시각) — 누르면 그 시각으로
  const kts = [...new Set(Object.values(c.keyframes || {}).flat().map(k => Math.round(k.t * 100) / 100))];
  for (const kt of kts) {
    const mk = h('div', { class: 'kfm', title: `키프레임 ${kt.toFixed(2)}s`, style: { left: `${kt * pps()}px` } });
    mk.addEventListener('pointerdown', e => { e.stopPropagation(); select([c.id]); setPlayhead(c.start + kt); });
    el.append(mk);
  }
  el.append(h('div', { class: 'handle l', 'data-handle': 'l' }), h('div', { class: 'handle r', 'data-handle': 'r' }));
  el.addEventListener('pointerdown', e => clipPointerDown(e, c, t));
  return el;
}
function waveStyle(c, m) {
  if (!m?.hasAudio) return {};
  const sp = clipSpeed(c);
  return { backgroundImage: `url(${assetUrl(m.id, 'wave.png')})`, backgroundSize: `${(m.duration / sp) * pps()}px 100%`, backgroundPosition: `${(-c.in / sp) * pps()}px center` };
}

const sprites = new Map();
function spriteImg(m) {
  const url = assetUrl(m.id, m.type === 'image' ? 'thumb.jpg' : 'sprite.jpg');
  let img = sprites.get(url);
  if (!img) { img = new Image(); img.src = url; sprites.set(url, img); }
  return img;
}
function strip(c, m, w, H) {
  const cw = Math.min(Math.ceil(w), 6000);
  const cv = h('canvas', { class: 'strip', width: cw, height: H, style: { width: `${cw}px` } });
  if (!m) return cv;
  const img = spriteImg(m);
  const draw = () => {
    if (!img.naturalWidth) return;
    const ctx = cv.getContext('2d');
    const frames = m.type === 'image' ? 1 : SPRITE_N;
    const fw = img.naturalWidth / frames, fh = img.naturalHeight;
    const tw = H * (fw / fh);
    for (let x = 0; x < cw; x += tw) {
      const time = sourceAt(c, (x + tw / 2) / pps());
      const idx = m.type === 'image' ? 0 : Math.max(0, Math.min(frames - 1, Math.floor((time / m.duration) * frames)));
      ctx.drawImage(img, idx * fw, 0, fw, fh, x, 0, tw, H);
    }
  };
  img.complete ? draw() : img.addEventListener('load', draw, { once: true });
  return cv;
}

function updatePlayhead() {
  if (!playheadEl) return;
  const x = store.playhead * pps();
  playheadEl.style.left = `${HEAD_W + x}px`;
  if (store.playing) {
    const view = scroll.clientWidth - HEAD_W;
    if (x < scroll.scrollLeft || x > scroll.scrollLeft + view - 40) scroll.scrollLeft = Math.max(0, x - 60);
  }
}

// ---------- 탐색 ----------
// 재생헤드도 자석: 마그넷이 켜져 있으면 가까운 클립 경계(모든 트랙 클립의 시작·끝, 0, 끝)에 달라붙는다. ⌥(Alt) 누르면 잠깐 끔
function snapPlayhead(ev) {
  const t = Math.max(0, laneX(ev) / pps());
  if (ev.altKey) return { t };
  const edges = [0, projectDuration(store.project)];
  for (const tr of store.project.tracks) for (const c of tr.clips) edges.push(c.start, clipEnd(c));
  const s = snap([t], edges);
  return s.at != null ? { t: s.at, at: s.at } : { t };
}
function scrubStart(e) {
  if (e.button !== 0) return;
  pause();
  const seek = ev => { const s = snapPlayhead(ev); setPlayhead(s.t); showSnap(s.at); };
  seek(e);
  const up = () => { showSnap(null); window.removeEventListener('pointermove', seek); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', seek);
  window.addEventListener('pointerup', up);
}

// ---------- 드래그 선택 (빈 곳을 끌면 사각형에 걸친 클립을 모두 선택, Shift = 더하기) ----------
// 끌지 않고 클릭만 하면 예전처럼 선택 해제 + 그 위치로 재생헤드
function marqueeStart(e) {
  if (e.button !== 0) return;
  const grid = scroll.querySelector('.tl-grid'), g = grid.getBoundingClientRect();
  const x0 = e.clientX, y0 = e.clientY, base = e.shiftKey ? [...store.selection] : [];
  let box = null, hits = [];
  const onMove = ev => {
    if (!box && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
    if (!box) { box = h('div', { class: 'marquee' }); grid.style.position ||= 'relative'; grid.append(box); }
    const L = Math.min(x0, ev.clientX), T = Math.min(y0, ev.clientY), R = Math.max(x0, ev.clientX), B = Math.max(y0, ev.clientY);
    Object.assign(box.style, { left: `${L - g.left}px`, top: `${T - g.top}px`, width: `${R - L}px`, height: `${B - T}px` });
    hits = [...scroll.querySelectorAll('.clip')].filter(el => { const r = el.getBoundingClientRect(); return r.right > L && r.left < R && r.bottom > T && r.top < B; }).map(el => el.dataset.id);
    const on = new Set([...base, ...hits]);
    scroll.querySelectorAll('.clip').forEach(el => el.classList.toggle('selected', on.has(el.dataset.id)));
  };
  const onUp = ev => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (!box) { select([]); pause(); setPlayhead(snapPlayhead(ev).t); return; }
    box.remove();
    select([...new Set([...base, ...hits])]);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

// ---------- 스냅 ----------
function snapEdges(excludeIds) {
  const edges = [0, store.playhead];
  for (const t of store.project.tracks) for (const c of t.clips) if (!excludeIds.has(c.id)) edges.push(c.start, clipEnd(c));
  return edges;
}
function snap(times, edges) {
  // times: 움직이는 경계들. 가장 가까운 스냅까지의 보정값 반환
  if (!store.ui.snap) return { d: 0 };
  let best = null;
  for (const t of times) for (const e of edges) {
    const dpx = (e - t) * pps();
    if (Math.abs(dpx) <= SNAP_PX && (!best || Math.abs(dpx) < Math.abs(best.dpx))) best = { dpx, d: e - t, at: e };
  }
  return best || { d: 0 };
}
function showSnap(at) {
  if (at == null) { snapEl.style.display = 'none'; return; }
  snapEl.style.display = 'block';
  snapEl.style.left = `${HEAD_W + at * pps()}px`;
}

// ---------- 클립 이동/트림 ----------
function clipPointerDown(e, c, track) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const handle = e.target.dataset.handle;
  if (e.shiftKey) { select([c.id], true); return; }
  if (!store.selection.includes(c.id)) select([c.id]);
  const p = store.project;
  const moving = handle ? [c] : store.selection.map(id => findClip(p, id)?.clip).filter(Boolean);
  const els = new Map(moving.map(m => [m.id, scroll.querySelector(`.clip[data-id="${m.id}"]`)]));
  const exclude = new Set(moving.map(m => m.id));
  const edges = snapEdges(exclude);
  const x0 = e.clientX;
  const originRow = e.currentTarget.closest('.tl-row');
  let started = false, delta = 0, targetTrack = track.id;
  const m = c.mediaId && findMedia(p, c.mediaId);

  const onMove = ev => {
    const dx = ev.clientX - x0;
    if (!started && Math.abs(dx) < 3 && !handle) return;
    if (!started) { started = true; drag = { id: c.id }; els.forEach(el => el?.classList.add('dragging')); }
    delta = dx / pps();
    if (!handle) {
      const minStart = Math.min(...moving.map(x => x.start));
      delta = Math.max(-minStart, delta);
      const s = snap(moving.flatMap(x => [x.start + delta, clipEnd(x) + delta]), edges);
      delta += s.d; showSnap(s.at);
      for (const x of moving) els.get(x.id).style.left = `${(x.start + delta) * pps()}px`;
      if (moving.length === 1) {
        const row = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.tl-row');
        scroll.querySelectorAll('.drop-target').forEach(r => r.classList.remove('drop-target'));
        const el = els.get(c.id);
        if (row?.dataset.new) { targetTrack = 'new'; row.classList.add('drop-target'); el.style.transform = `translateY(${row.offsetTop - originRow.offsetTop}px)`; }
        else if (row && row.dataset.kind === track.kind) { targetTrack = row.dataset.track; el.style.transform = `translateY(${row.offsetTop - originRow.offsetTop}px)`; }
      }
    } else {
      const el = els.get(c.id);
      const dur = clipDuration(c);
      if (handle === 'l') {
        let lo = -c.start;
        if (c.type === 'video' || c.type === 'audio') lo = Math.max(lo, -c.in / clipSpeed(c));
        delta = Math.max(lo, Math.min(dur - 0.1, delta));
        const s = snap([c.start + delta], edges); delta = Math.max(lo, Math.min(dur - 0.1, delta + s.d)); showSnap(s.d ? s.at : null);
        el.style.left = `${(c.start + delta) * pps()}px`;
        el.style.width = `${(dur - delta) * pps()}px`;
      } else {
        let hi = Infinity;
        if (c.type === 'video' || c.type === 'audio') hi = (m.duration - c.out) / clipSpeed(c);
        delta = Math.min(hi, Math.max(0.1 - dur, delta));
        const s = snap([clipEnd(c) + delta], edges); delta = Math.min(hi, Math.max(0.1 - dur, delta + s.d)); showSnap(s.d ? s.at : null);
        el.style.width = `${(dur + delta) * pps()}px`;
      }
    }
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    if (!started) return;
    showSnap(null);
    drag = null;
    let ops;
    const r = n => Math.round(n * 1000) / 1000;
    if (!handle) {
      if (Math.abs(delta) < 1e-4 && targetTrack === track.id) { pendingRender = false; return render(); }
      // 같은 트랙 내 연쇄 충돌을 피하려고 이동 방향 끝부터 처리
      const order = [...moving].sort((a, b) => (delta > 0 ? b.start - a.start : a.start - b.start));
      ops = order.map(x => ({ op: 'move', id: x.id, start: r(Math.max(0, x.start + delta)), ...(moving.length === 1 ? { trackId: targetTrack } : {}) }));
    } else if (handle === 'l') {
      ops = [c.type === 'text' || c.type === 'image'
        ? { op: 'trim', id: c.id, start: r(c.start + delta), duration: r(clipDuration(c) - delta) }
        : { op: 'trim', id: c.id, in: r(sourceAt(c, delta)) }];  // 드래그 거리(타임라인 초) → 원본 초
    } else {
      ops = [c.type === 'text' || c.type === 'image'
        ? { op: 'trim', id: c.id, duration: r(clipDuration(c) + delta) }
        : { op: 'trim', id: c.id, out: r(c.out + delta * clipSpeed(c)) }];
    }
    dispatch(ops).catch(() => {}).finally(() => { pendingRender = false; render(); });
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

// ---------- 라이브러리 드롭 ----------
scroll.addEventListener('dragover', e => {
  if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  const row = e.target.closest('.tl-row');
  scroll.querySelectorAll('.drop-target').forEach(r => r !== row && r.classList.remove('drop-target'));
  row?.classList.add('drop-target');
});
scroll.addEventListener('dragleave', e => { if (!scroll.contains(e.relatedTarget)) scroll.querySelectorAll('.drop-target').forEach(r => r.classList.remove('drop-target')); });
scroll.addEventListener('drop', e => {
  const raw = e.dataTransfer.getData(DRAG_MIME);
  if (!raw) return;
  e.preventDefault();
  scroll.querySelectorAll('.drop-target').forEach(r => r.classList.remove('drop-target'));
  const item = itemFromRef(JSON.parse(raw));
  if (!item) return;
  const row = e.target.closest('.tl-row');
  const clipId = e.target.closest('.clip')?.dataset.id;
  const time = Math.max(0, laneX(e) / pps());
  const itemKind = item.kind === 'media' ? (findMedia(store.project, item.mediaId)?.type === 'audio' ? 'audio' : 'video') : item.kind === 'text' ? 'text' : null;
  if (!itemKind) {
    if (!clipId) return toast('타임라인의 클립 위에 놓으세요', 'error');
    return activate(item, { clipId, time });
  }
  let trackId;
  if (row?.dataset.new) trackId = 'new';
  else if (row?.dataset.kind === itemKind) trackId = row.dataset.track;
  activate(item, { time, trackId });
});

scroll.addEventListener('wheel', e => {
  if (!(e.metaKey || e.ctrlKey)) return;
  e.preventDefault();
  setZoom(pps() * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - scroll.getBoundingClientRect().left - HEAD_W);
}, { passive: false });

let fitted = false;
subscribe(kind => {
  if (kind === 'project') {
    if (!fitted && store.project) { fitted = true; requestAnimationFrame(fitZoom); }
    render(); renderToolbar();
  }
  if (kind === 'ui' || kind === 'assets') { render(); renderToolbar(); }
  if (kind === 'selection') {
    scroll.querySelectorAll('.clip').forEach(el => el.classList.toggle('selected', store.selection.includes(el.dataset.id)));
    renderToolbar();
  }
  if (kind === 'time') updatePlayhead();
});
new ResizeObserver(() => render()).observe(scroll);

export function flashClips(ids) {
  for (const id of ids) {
    const el = scroll.querySelector(`.clip[data-id="${id}"]`);
    if (el) { el.classList.remove('agent-flash'); void el.offsetWidth; el.classList.add('agent-flash'); }
  }
}
