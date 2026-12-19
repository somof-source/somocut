// 왼쪽 패널 (미디어·오디오·텍스트·스티커·효과·전환·필터·조정)
// 모든 소재는 libraryItem() 하나로 만든다: 클릭 = 현재 위치/선택에 적용, 드래그 = 타임라인의 놓은 곳에 적용.
import { store, subscribe, h, dispatch, toast, setUI, assetUrl, api, selectedClips, select, emit } from './store.js';
import { PRESETS, COLOR_KEYS, COLOR_SPEC, normalizeColor } from '/shared/color.mjs';
import { DEFAULT_TEXT_STYLE, findClip } from '/shared/ops.mjs';
import { TRANSITION_EFFECTS } from '/shared/transitions.mjs';
import { colorGL } from './gl.js';
import { drawText, boxStyle } from './text.js';
import { control, group } from './controls.js';

export const DRAG_MIME = 'application/x-somocut';

// ---------- 소재 정의 ----------
export const TEXT_TEMPLATES = [
  { id: 'plain', label: '기본 텍스트', text: '기본 텍스트', style: {} },
  { id: 'subtitle', label: '자막 (줄 배경)', text: '자막을 입력하세요', style: { size: 56, bold: false, bg: { enabled: true, color: '#000000', opacity: 0.65, padding: 18, radius: 8, mode: 'line' } } },
  { id: 'box-white', label: '흰 박스', text: '👇 고정 댓글 확인', style: { size: 58, weight: 800, font: 'Paperlogy', ...boxStyle('white') } },
  { id: 'box-black', label: '검정 박스', text: '🧩 im-not-ai', style: { size: 46, weight: 700, font: 'Menlo', ...boxStyle('black') } },
  { id: 'yellow', label: '강조 노랑', text: '여기가 핵심!', style: { size: 70, color: '#111111', bg: { enabled: true, color: '#ffd23f', opacity: 1, padding: 20, radius: 6, mode: 'line' } } },
  { id: 'red', label: '빨강 배경', text: '주목', style: { size: 70, color: '#ffffff', bg: { enabled: true, color: '#e3263b', opacity: 1, padding: 22, radius: 6, mode: 'line' } } },
  { id: 'title', label: '타이틀', text: '제목', style: { size: 140, y: 0.5, shadow: true, letterSpacing: 2 } },
  { id: 'outline', label: '테두리', text: '테두리 텍스트', style: { size: 84, strokeWidth: 6, strokeColor: '#000000' } },
  { id: 'neon', label: '네온', text: 'NEON', style: { size: 110, color: '#7ffcff', strokeWidth: 3, strokeColor: '#00a3b5', shadow: true, y: 0.5 } },
  { id: 'lower', label: '하단 이름표', text: '홍길동\n마케터', style: { size: 46, align: 'left', x: 0.2, y: 0.8, bg: { enabled: true, color: '#1fd1d6', opacity: 0.9, padding: 18, radius: 4, mode: 'box' }, color: '#062b2c' } },
];
export const STICKERS = ['😀', '😂', '🤣', '😍', '🥹', '😎', '🤔', '😱', '😭', '😡', '👍', '👏', '🙏', '💪', '🔥', '✨', '💯', '❤️', '💔', '⭐', '🎉', '🎬', '📌', '✅', '❌', '⚠️', '❓', '❗', '👉', '👀', '💡', '💰', '📈', '🚀', '🎯', '⏰', '📢', '🎵', '☕', '🍀'];
// 전환 = 효과 종류(shared/transitions.mjs) × 적용 위치(시작/끝/양쪽) × 길이
const GLYPH = { fade: '◐', 'whip-left': '⟸', 'whip-right': '⟹', 'zoom-in': '⊕', 'zoom-out': '⊖', none: '∅' };
export const TRANSITIONS = [...Object.entries(TRANSITION_EFFECTS).map(([id, e]) => ({ id, label: e.label })), { id: 'none', label: '없음' }];
let transitionDur = 0.5;
let transitionWhere = 'both'; // in | out | both
const transitionSet = (id, d) => id === 'none'
  ? { fadeIn: 0, fadeOut: 0, inEffect: 'fade', outEffect: 'fade' }
  : { ...(transitionWhere !== 'out' ? { fadeIn: d, inEffect: id } : {}), ...(transitionWhere !== 'in' ? { fadeOut: d, outEffect: id } : {}) };

// ---------- 단일 적용 통로 ----------
// target: 타임라인 드롭 위치 { time, trackId, clipId } — 클릭이면 null
export async function activate(item, target) {
  const p = store.project;
  const at = target?.time ?? store.playhead;
  const clipTargets = () => {
    if (target?.clipId) return [target.clipId];
    const ids = selectedClips().map(f => f.clip).filter(c => item.accepts(c)).map(c => c.id);
    if (!ids.length) toast(`${item.what}을(를) 적용할 클립을 먼저 선택하세요`, 'error');
    return ids;
  };
  switch (item.kind) {
    case 'media': {
      const m = p.media.find(x => x.id === item.mediaId);
      const op = { op: 'addClip', mediaId: m.id };
      if (target) { op.start = Math.max(0, target.time); if (target.trackId) op.trackId = target.trackId; }
      else if (m.type === 'audio') op.start = at;
      const [id] = await dispatch([op]);
      select([id]);
      return;
    }
    case 'text': {
      const op = { op: 'addText', text: item.text, start: Math.max(0, at), duration: item.duration ?? 3, style: item.style };
      if (target?.trackId) op.trackId = target.trackId;
      const [id] = await dispatch([op]);
      select([id]);
      emit('focus-text');
      return;
    }
    case 'filter': {
      const ids = clipTargets();
      if (ids.length) await dispatch([{ op: 'applyPreset', ids, preset: item.preset }]);
      return;
    }
    case 'transition': {
      const ids = clipTargets();
      if (ids.length) await dispatch([{ op: 'update', ids, set: item.set(transitionDur) }]);
      return;
    }
  }
}

function libraryItem(el, item) {
  el.draggable = true;
  el.addEventListener('dragstart', e => {
    e.dataTransfer.setData(DRAG_MIME, JSON.stringify(item.ref));
    e.dataTransfer.effectAllowed = 'copy';
  });
  el.addEventListener('click', e => { if (!e.target.closest('.del')) activate(item, null); });
  return el;
}
// 드래그 데이터(ref) → 소재 복원. 타임라인 드롭이 쓴다.
export function itemFromRef(ref) {
  switch (ref.kind) {
    case 'media': return mediaItem(ref.mediaId);
    case 'text': return ref.sticker ? stickerItem(ref.sticker) : textItem(TEXT_TEMPLATES.find(t => t.id === ref.id));
    case 'filter': return filterItem(ref.preset);
    case 'transition': return transitionItem(TRANSITIONS.find(t => t.id === ref.id));
  }
}
const visual = c => c.type === 'video' || c.type === 'image';
const mediaItem = mediaId => ({ kind: 'media', mediaId, ref: { kind: 'media', mediaId } });
const textItem = tpl => ({ kind: 'text', text: tpl.text, style: tpl.style, ref: { kind: 'text', id: tpl.id } });
const stickerItem = s => ({ kind: 'text', text: s, duration: 2, style: { size: 180, bold: false, y: 0.5, font: 'Apple Color Emoji' }, ref: { kind: 'text', sticker: s } });
const filterItem = preset => ({ kind: 'filter', preset, what: '필터', accepts: visual, ref: { kind: 'filter', preset } });
const transitionItem = tr => ({ kind: 'transition', set: d => transitionSet(tr.id, d), what: '전환', accepts: () => true, ref: { kind: 'transition', id: tr.id } });

// ---------- 탭 ----------
const ICONS = {
  media: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9l5 3-5 3z"/>',
  audio: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  text: '<path d="M5 6h14M12 6v13M9 19h6"/>',
  stickers: '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 14.5c2 2 5 2 7 0"/><circle cx="9" cy="10" r=".8"/><circle cx="15" cy="10" r=".8"/>',
  effects: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  transitions: '<path d="M4 6l7 6-7 6zM20 6l-7 6 7 6z"/>',
  filters: '<circle cx="9" cy="10" r="5"/><circle cx="15" cy="10" r="5"/><circle cx="12" cy="15" r="5"/>',
  adjust: '<path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
};
const TABS = [
  { id: 'media', label: '미디어', subs: [['local', '로컬'], ['import', '가져오기']] },
  { id: 'audio', label: '오디오', subs: [['local', '내 오디오']] },
  { id: 'text', label: '텍스트', subs: [['templates', '기본']] },
  { id: 'stickers', label: '스티커', subs: [['emoji', '이모지']] },
  { id: 'effects', label: '효과', subs: [['soon', '안내']] },
  { id: 'transitions', label: '전환', subs: [['basic', '기본']] },
  { id: 'filters', label: '필터', subs: [['all', '전체']] },
  { id: 'adjust', label: '조정', subs: [['basic', '기본']] },
];

const tabsEl = document.getElementById('leftTabs');
const subnavEl = document.getElementById('subnav');
const contentEl = document.getElementById('leftContent');
const fileInput = document.getElementById('fileInput');

function renderTabs() {
  tabsEl.replaceChildren(...TABS.map(t => h('button', {
    class: `main-tab ${store.ui.leftTab === t.id ? 'active' : ''}`,
    onclick: () => setUI({ leftTab: t.id }),
    html: `<svg viewBox="0 0 24 24">${ICONS[t.id]}</svg><span>${t.label}</span>`,
  })));
  const tab = TABS.find(t => t.id === store.ui.leftTab);
  const sub = store.ui.leftSub[tab.id] || tab.subs[0][0];
  subnavEl.replaceChildren(...tab.subs.map(([id, label]) => h('button', {
    class: sub === id ? 'active' : '',
    onclick: () => { if (tab.id === 'media' && id === 'import') return fileInput.click(); setUI({ leftSub: { ...store.ui.leftSub, [tab.id]: id } }); },
  }, label)));
}

function renderContent() {
  const p = store.project;
  if (!p) return;
  const scroll = contentEl.scrollTop;
  contentEl.replaceChildren(...(VIEWS[store.ui.leftTab]?.(p) || []));
  contentEl.scrollTop = scroll;
}

function fmtDur(s) { const m = Math.floor(s / 60); return `${String(m).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`; }

function mediaCard(m) {
  const thumb = m.type === 'audio'
    ? h('div', { class: 'thumb', style: { background: `#123326 url(${assetUrl(m.id, 'wave.png')}) center/100% 60% no-repeat` } }, '♪')
    : h('div', { class: 'thumb', style: { backgroundImage: `url(${assetUrl(m.id, 'thumb.jpg')})` } });
  const used = p => p.tracks.some(t => t.clips.some(c => c.mediaId === m.id));
  const missing = store.missing.includes(m.id);
  return libraryItem(h('div', { class: missing ? 'card missing' : 'card', title: missing ? `원본 파일을 못 찾음: ${m.path}` : m.inPlace ? `원래 위치: ${m.path}` : m.name },
    thumb,
    missing ? h('span', { class: 'badge' }, '원본 없음') : m.type !== 'image' ? h('span', { class: 'badge' }, fmtDur(m.duration)) : h('span', { class: 'badge' }, '이미지'),
    h('button', { class: 'add', title: '타임라인에 추가' }, '+'),
    used(store.project) ? null : h('button', { class: 'del', title: '미디어 제거', onclick: e => { e.stopPropagation(); dispatch([{ op: 'removeMedia', id: m.id }]); } }, '✕'),
    h('div', { class: 'name' }, m.name)), mediaItem(m.id));
}

const VIEWS = {
  media(p) {
    const filters = [['all', '전체'], ['video', '비디오'], ['image', '이미지'], ['audio', '오디오']];
    const list = p.media.filter(m => store.ui.mediaFilter === 'all' || m.type === store.ui.mediaFilter);
    return [
      h('div', { class: 'lc-toolbar' },
        h('button', { class: 'btn primary', onclick: () => fileInput.click() }, '＋ 가져오기'),
        h('span', { class: 'spacer' }),
        ...filters.map(([id, label]) => h('button', { class: `chip ${store.ui.mediaFilter === id ? 'active' : ''}`, onclick: () => setUI({ mediaFilter: id }) }, label))),
      list.length
        ? h('div', { class: 'grid' }, list.map(mediaCard))
        : h('div', { class: 'empty' }, '영상·이미지·오디오 파일을 이 창에 끌어다 놓거나', h('br'), '‘가져오기’를 눌러 추가하세요.'),
    ];
  },
  audio(p) {
    const list = p.media.filter(m => m.type === 'audio');
    return [
      h('div', { class: 'lc-toolbar' }, h('button', { class: 'btn primary', onclick: () => fileInput.click() }, '＋ 오디오 가져오기')),
      list.length ? h('div', { class: 'grid' }, list.map(mediaCard)) : h('div', { class: 'empty' }, 'mp3 · wav · m4a 파일을 가져오면 여기에 표시됩니다.', h('br'), '클릭하면 재생헤드 위치에 오디오 트랙으로 들어갑니다.'),
    ];
  },
  text() {
    return [
      h('div', { class: 'section-title' }, '클릭하면 재생헤드 위치에 추가 · 타임라인으로 끌어다 놓기 가능'),
      h('div', { class: 'grid' }, TEXT_TEMPLATES.map(tpl => libraryItem(h('div', { class: 'card' }, textPreview(tpl), h('div', { class: 'name' }, tpl.label)), textItem(tpl)))),
    ];
  },
  stickers() {
    return [
      h('div', { class: 'section-title' }, '스티커는 텍스트 트랙에 들어갑니다 (크기·위치는 미리보기에서 조절)'),
      h('div', { class: 'sticker-grid' }, STICKERS.map(s => libraryItem(h('div', { class: 'sticker' }, s), stickerItem(s)))),
    ];
  },
  effects() {
    return [h('div', { class: 'notice' }, '효과(흔들림·글리치 등)는 아직 지원하지 않습니다.', h('br'), '색감은 ‘필터’·‘조정’, 등장·퇴장은 ‘전환’ 탭을 쓰세요.')];
  },
  transitions() {
    const dur = h('input', { type: 'range', min: 0.1, max: 3, step: 0.1, value: transitionDur });
    const label = h('span', { class: 'muted' }, `${transitionDur.toFixed(1)}초`);
    dur.oninput = () => { transitionDur = Number(dur.value); label.textContent = `${transitionDur.toFixed(1)}초`; };
    const where = [['in', '시작'], ['out', '끝'], ['both', '양쪽']];
    return [
      h('div', { class: 'row' }, h('label', {}, '적용 위치'), h('div', { class: 'seg' }, where.map(([id, l]) => h('button', { class: transitionWhere === id ? 'active' : '', onclick: () => { transitionWhere = id; renderContent(); } }, l)))),
      h('div', { class: 'row' }, h('label', {}, '길이'), h('div', { class: 'inline' }, dur, label)),
      h('div', { class: 'section-title' }, '선택한 클립에 적용 · 타임라인의 클립 위로 끌어다 놓기 가능 · 컷 사이 휩팬은 앞 클립 ‘끝’과 뒤 클립 ‘시작’에 같은 방향으로'),
      h('div', { class: 'grid' }, TRANSITIONS.map(tr => libraryItem(h('div', { class: 'card' },
        h('div', { class: `thumb trans-thumb t-${tr.id}` }, h('span', {}, GLYPH[tr.id])),
        h('div', { class: 'name' }, tr.label)), transitionItem(tr)))),
    ];
  },
  filters(p) {
    const sel = selectedClips().map(f => f.clip).find(visual);
    const src = sel || p.tracks.flatMap(t => t.clips).find(visual);
    const m = src && p.media.find(x => x.id === src.mediaId);
    return [
      h('div', { class: 'section-title' }, sel ? '선택한 클립에 적용됩니다' : '클립을 선택한 뒤 누르거나, 타임라인 클립 위로 끌어다 놓으세요'),
      h('div', { class: 'grid' }, Object.entries(PRESETS).map(([key, pr]) => libraryItem(
        h('div', { class: `card ${sel?.filter === key ? 'selected' : ''}` }, filterPreview(m, pr.color), h('div', { class: 'name' }, pr.label)), filterItem(key)))),
    ];
  },
  adjust(p) {
    const clip = selectedClips().map(f => f.clip).find(visual);
    if (!clip) return [h('div', { class: 'empty' }, '색보정할 비디오·이미지 클립을 타임라인에서 선택하세요.')];
    return colorControls(clip);
  },
};

// 색보정 컨트롤 묶음 — 왼쪽 ‘조정’ 탭과 오른쪽 속성 패널이 같은 함수를 쓴다
export function colorControls(clip) {
  return [
    group(['색보정', h('button', { class: 'btn small', onclick: () => dispatch([{ op: 'applyPreset', ids: selectionOr(clip), preset: 'none' }]) }, '초기화')],
      ...COLOR_KEYS.map(k => control(clip, { kind: 'slider', label: COLOR_SPEC[k].label, path: `color.${k}`, def: 0, min: COLOR_SPEC[k].min, max: COLOR_SPEC[k].max }))),
    h('div', { class: 'inline', style: { marginTop: '10px' } },
      h('button', { class: 'btn', onclick: () => dispatch([{ op: 'setColor', all: true, color: normalizeColor(clip.color), mode: 'replace' }]) }, '모든 클립에 적용')),
    h('div', { class: 'muted', style: { marginTop: '8px' } }, '슬라이더 더블클릭 = 0으로 되돌리기'),
  ];
}
const selectionOr = clip => { const ids = selectedClips().map(f => f.clip).filter(visual).map(c => c.id); return ids.length ? ids : [clip.id]; };

function textPreview(tpl) {
  const c = h('canvas', { class: 'thumb', width: 320, height: 200 });
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#2a2d33'; ctx.fillRect(0, 0, 320, 200);
  const style = { ...tpl.style, x: 0.5, y: 0.5, align: tpl.style.align === 'left' ? 'left' : 'center' };
  // 1080 기준 크기를 200px 썸네일에서 읽히도록 2배 확대(큰 타이틀은 상한)
  const size = Math.max(150, Math.min(tpl.style.size ?? DEFAULT_TEXT_STYLE.size, 110) * 2.2);
  drawText(ctx, { text: tpl.text.split('\n')[0], style: { ...style, size } }, 320, 200);
  return c;
}

const thumbCache = new Map();
function filterPreview(m, color) {
  const c = h('canvas', { class: 'thumb', width: 192, height: 120 });
  const ctx = c.getContext('2d');
  const draw = img => {
    const out = colorGL.apply(img, color, 192, 120);
    ctx.drawImage(out, 0, 0, 192, 120);
  };
  if (!m || m.type === 'audio') {
    const g = ctx.createLinearGradient(0, 0, 192, 120);
    g.addColorStop(0, '#e9a15b'); g.addColorStop(0.5, '#4f9db0'); g.addColorStop(1, '#2c3e66');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 192, 120);
    const tmp = document.createElement('canvas'); tmp.width = 192; tmp.height = 120; tmp.getContext('2d').drawImage(c, 0, 0);
    draw(tmp);
    return c;
  }
  const url = assetUrl(m.id, 'thumb.jpg');
  let img = thumbCache.get(url);
  if (!img) { img = new Image(); img.src = url; thumbCache.set(url, img); }
  if (img.complete && img.naturalWidth) draw(img);
  else img.addEventListener('load', () => draw(img), { once: true });
  return c;
}

// ---------- 가져오기 ----------
export async function importFiles(files) {
  for (const f of files) {
    toast(`가져오는 중: ${f.name}`);
    try {
      await api('POST', '/api/import', null, { headers: { 'x-filename': encodeURIComponent(f.name) }, body: f });
    } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
  }
}
fileInput.onchange = () => { importFiles([...fileInput.files]); fileInput.value = ''; };

let dragDepth = 0, overlay;
window.addEventListener('dragenter', e => {
  if (!e.dataTransfer.types.includes('Files')) return;
  dragDepth++;
  if (!overlay) { overlay = h('div', { class: 'drop-overlay' }, '놓으면 미디어로 가져옵니다'); document.body.append(overlay); }
});
window.addEventListener('dragleave', e => { if (e.dataTransfer.types.includes('Files') && --dragDepth <= 0) { overlay?.remove(); overlay = null; dragDepth = 0; } });
window.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
window.addEventListener('drop', e => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  overlay?.remove(); overlay = null; dragDepth = 0;
  importFiles([...e.dataTransfer.files]);
});

subscribe(kind => {
  if (kind === 'ui') { renderTabs(); renderContent(); }
  if (kind === 'project' || kind === 'assets') renderContent();
  if (kind === 'selection' && ['filters', 'adjust'].includes(store.ui.leftTab)) renderContent();
});
renderTabs();
