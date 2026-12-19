// 프로젝트 상태를 바꾸는 유일한 통로.
// UI(사람)와 CLI(AI 에이전트) 모두 이 applyOps 를 거쳐서만 편집한다 — 서버가 실행한다.
import { normalizeColor, PRESETS, DEFAULT_COLOR } from './color.mjs';
import { TRANSITION_EFFECTS } from './transitions.mjs';
import { clipDuration, clipEnd, clipSpeed, hasSpeed, sourceAt, SPEED_MIN, SPEED_MAX } from './clip.mjs';
import { KF_PROPS, normalizeKeyframes, cutKeyframes, splitKeyframes, shiftKeyframes, scaleKeyframes } from './keyframes.mjs';
import { GAIN_RANGE } from './voice.mjs';
export { clipDuration, clipEnd, clipSpeed, sourceAt };

export const DEFAULT_TEXT_STYLE = Object.freeze({
  font: 'Pretendard',
  size: 72,              // 짧은 변 1080px 기준 px
  color: '#ffffff',
  bold: true,
  weight: null,          // 100~900 직접 지정 (null 이면 bold 로 400/700)
  italic: false,
  align: 'center',       // left | center | right
  x: 0.5, y: 0.82,       // 블록 기준점, 화면 비율 0~1 (가로는 중심, 세로는 valign 기준)
  valign: 'middle',      // top: y가 블록 윗변 (줄 수가 늘면 아래로 자람) | middle: 중심 | bottom: 아랫변
  lineHeight: 1.25,
  letterSpacing: 0,
  strokeColor: '#000000',
  strokeWidth: 0,
  shadow: false,          // 드롭 섀도 — 아래 값들은 짧은 변 1080px 기준 px
  shadowColor: '#000000',
  shadowOpacity: 0.65,
  shadowBlur: 12,
  shadowX: 0,
  shadowY: 4,
  bg: Object.freeze({
    enabled: false,
    color: '#000000',
    opacity: 0.7,
    padding: 20,          // 짧은 변 1080px 기준 px
    radius: 12,
    mode: 'line',         // line: 줄마다 배경 | box: 블록 전체 배경
  }),
});

export const DEFAULT_TRANSFORM = Object.freeze({ x: 0.5, y: 0.5, scale: 1 });

export const OP_SCHEMA = {
  addTrack:    '{op, kind:"video"|"text"|"audio", id?}',
  deleteTrack: '{op, id}  (main 트랙은 삭제 불가)',
  moveTrack:   '{op, id, before?|after?:트랙id}  트랙 순서 바꾸기 (배열 뒤일수록 화면 위). 메인은 맨 아래 고정, 비디오 트랙은 늘 텍스트 트랙보다 아래',
  updateTrack: '{op, id, set:{muted?, hidden?, name?, voice?}}  (voice = 목소리 보정: 그 트랙 소리에 저음 정리·EQ·압축, shared/voice.mjs)',
  addClip:     '{op, mediaId, start?, trackId?, in?, out?, duration?(이미지), speed?, id?}  start 생략 시 main 트랙 끝에 붙임',
  addText:     '{op, text, start?, duration?, style?, trackId?, id?}',
  update:      `{op, id | ids:[...], set:{text?, style?, color?, transform?, opacity?, volume?, muted?, speed?, spin?, fadeIn?, fadeOut?, inEffect?, outEffect?}}  (객체는 깊은 병합. spin = 영상·이미지 회전, 초당 바퀴 수(-5~5, +시계방향). radius = 영상·이미지 모서리 둥글기(짧은 변 대비 0~0.5). transformFrom = inEffect "move" 의 시작 위치 {x,y,scale}. burst = inEffect "burst" 흩뿌리기 {count, radius(화면 폭 대비), seed}. cleanup = 영상 얼룩 지우기 [{x,y,w,h}] (원본 프레임 비율, 가장자리 픽셀로 메움). skin = 영상 피부 보정 세기 0~1 (0.5 안팎이 자연스러움, 피부색 부분만 잔결 제거). denoise = 영상·오디오 잡음 제거 세기 0~1 (0.9 권장, 바람·팬 소리 제거, 말소리 유지). dereverb = 영상·오디오 울림 제거 세기 0~1 (0.9 권장, 강의실처럼 울리는 소리에서 목소리만). pitch = 음정 -12~12 반음(말 빠르기 유지, 신원 가리기). skinTone = 영상 피부 톤 밝게 0~1 (피부색 부분만). fill = 영상·그림 뒤 채우기 단색 '#rrggbb'(화면을 다 못 덮을 때 아래가 비치지 않게, null=끔). behind = 글씨·영상·그림을 인물 뒤로(사람과 배경 사이 — 영상이면 가상 배경) true/false — 맥 Vision 인물 마스크. speed = 영상·오디오 배속 ${SPEED_MIN}~${SPEED_MAX}, 시작점 유지·길이 변함·소리 음정 유지)`,
  '(전환)':    `update 로 지정 — fadeIn/fadeOut = 시작/끝 전환 길이(초), inEffect/outEffect = ${Object.keys(TRANSITION_EFFECTS).join('|')} (기본 fade)`,
  move:        '{op, id, start, trackId?}',
  trim:        '{op, id, in?, out?, start?, duration?}  (in 은 왼쪽 끝을 끄는 것 — start 를 같이 주지 않으면 시작점도 원본 이동량만큼 움직인다. 보여 줄 장면만 바꾸려면 slip)',
  slip:        '{op, id, in}  컷의 자리·길이는 그대로 두고 원본에서 보여 줄 구간만 옮긴다 (in = 새 원본 시작 초, out 은 길이에 맞춰 따라감). 몽타주 컷 장면 바꾸기',
  split:       '{op, id, at}  at=타임라인 초',
  delete:      '{op, id | ids:[...]}',
  rippleDelete: '{op, start, end, keep?:[id...]}  타임라인 구간 [start,end) 를 모든 트랙에서 잘라내고 뒤를 당긴다. 걸친 영상·오디오는 그 부분만 도려내고(분할), 걸친 텍스트·이미지는 짧아진다. keep 클립은 자르지 않고 통째로 둔다(효과음 등)',
  rippleInsert: '{op, at, duration}  타임라인 at 초에 duration 초짜리 빈 구간을 끼워 넣는다 — at 이후에 시작하는 모든 트랙의 클립을 뒤로 민다(rippleDelete 의 반대). at 에 걸친 클립은 그대로 둔다. 컷 사이 검정 카드 등',
  retime:      '{op, speed, current?}  프로젝트 전체 배속을 "원본 대비 speed배"로 맞춤 (1 = 원본). 영상 트랙 클립 배속과 모든 시작·텍스트/이미지 길이·전환을 함께 조정 → 자막 싱크 유지. 오디오 트랙(효과음 등)은 위치만 옮기고 제 속도 유지. current = 현재 원본 대비 배속을 명시할 때(기본 project.globalSpeed)',
  retimeRange: '{op, start, end, speed}  타임라인 구간 [start,end) 만 지금보다 speed배 빠르게(1.2 = 1.2배속). 걸친 영상은 경계에서 나누고, 구간 안 자막·연출은 같은 비율로 당기고, 뒤는 줄어든 만큼 당긴다(자막 싱크 유지). 효과음은 제 속도로 위치만 옮긴다',
  applyPreset: `{op, id | ids | all:true, preset:${Object.keys(PRESETS).map(k => `"${k}"`).join('|')}}`,
  setColor:    '{op, id | ids | all:true, color:{exposure,brightness,contrast,saturation,temperature,tint,hue}, mode?:"merge"|"replace"}',
  setCanvas:   '{op, width?, height?, fps?, background?}  (직접 정하면 이후 자동 비율 맞춤 꺼짐)',
  matchCanvas: '{op, mediaId?}  프로젝트 비율을 소재(생략 시 메인 트랙 첫 영상)에 맞춤',
  rename:      '{op, name}',
  setAudio:    `{op, gain?}  최종 음량: 완성본 전체를 gain dB(${GAIN_RANGE[0]}~${GAIN_RANGE[1]}) 올리고 리미터로 묶음. gain:null = 끔. 자동으로 맞추려면 CLI loudness`,
};

const clone = o => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
const r3 = n => Math.round(n * 1000) / 1000;
let idCounter = 0;
export function genId(prefix = 'c') {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36).slice(-5)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 4)}`;
}

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }
export function deepMerge(base, patch) {
  if (!isObj(patch)) return patch;
  const out = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) ? deepMerge(out[k], v) : v;
  return out;
}

export function emptyProject(name = 'main') {
  return {
    name,
    version: 0,
    canvas: { width: 1920, height: 1080, fps: 30, background: '#000000' },
    media: [],
    tracks: [{ id: 'main', kind: 'video', name: '메인', muted: false, hidden: false, clips: [] }],
  };
}

// ---------- 조회 도우미 (UI·서버·CLI 공용) ----------
export const trackKindOf = type => (type === 'text' ? 'text' : type === 'audio' ? 'audio' : 'video');

export function findClip(p, id) {
  for (const t of p.tracks) {
    const i = t.clips.findIndex(c => c.id === id);
    if (i >= 0) return { track: t, clip: t.clips[i], index: i };
  }
  return null;
}
export const findMedia = (p, id) => p.media.find(m => m.id === id);
export function allClips(p) { return p.tracks.flatMap(t => t.clips.map(c => ({ clip: c, track: t }))); }
export function projectDuration(p) {
  let d = 0;
  for (const t of p.tracks) for (const c of t.clips) d = Math.max(d, clipEnd(c));
  return r3(d);
}
export function textStyle(clip) { return deepMerge(clone(DEFAULT_TEXT_STYLE), clip.style || {}); }
export function clipTransform(clip) { return { ...DEFAULT_TRANSFORM, ...(clip.transform || {}) }; }

// ---------- 배치 규칙: 겹치면 같은 종류의 다른 트랙, 없으면 새 트랙 ----------
// 시각은 1ms 단위로 저장된다 → 반올림으로 생기는 1.5ms 이하 겹침은 겹침이 아니다
// (이걸 겹침으로 보면 배속·소스 교체 때 컷이 엉뚱한 트랙으로 밀려난다)
const FIT_EPS = 0.0015;
function fits(track, start, end, ignoreId) {
  return track.clips.every(c => c.id === ignoreId || clipEnd(c) <= start + FIT_EPS || c.start >= end - FIT_EPS);
}
function placeClip(p, clip, preferredTrackId) {
  const kind = trackKindOf(clip.type);
  const start = clip.start, end = clipEnd(clip);
  if (preferredTrackId === 'new') { // 사용자가 빈 영역에 끌어다 놓은 경우: 새 트랙
    const t = createTrack(p, kind);
    t.clips.push(clip);
    return t;
  }
  const preferred = preferredTrackId && p.tracks.find(t => t.id === preferredTrackId);
  if (preferred && preferred.kind !== kind) throw new Error(`트랙 ${preferred.id}(${preferred.kind})에는 ${clip.type} 클립을 둘 수 없습니다`);
  const candidates = [preferred, ...p.tracks.filter(t => t.kind === kind && t !== preferred)].filter(Boolean);
  let target = candidates.find(t => fits(t, start, end, clip.id));
  if (!target) target = createTrack(p, kind);
  target.clips.push(clip);
  target.clips.sort((a, b) => a.start - b.start);
  return target;
}
function createTrack(p, kind, id) {
  const n = p.tracks.filter(t => t.kind === kind).length + 1;
  const t = { id: id || genId('t'), kind, name: { video: '비디오', text: '텍스트', audio: '오디오' }[kind] + ' ' + n, muted: false, hidden: false, clips: [] };
  // 렌더 순서: 비디오 → 텍스트 (배열 뒤일수록 위). 오디오는 순서 무관.
  if (kind === 'video') {
    const firstText = p.tracks.findIndex(x => x.kind === 'text');
    firstText < 0 ? p.tracks.push(t) : p.tracks.splice(firstText, 0, t);
  } else p.tracks.push(t);
  return t;
}
// 소재의 화면 비율 그대로, 짧은 변은 최대 1080 (4K 세로 → 1080x1920)
function matchCanvas(p, m) {
  if (!m.width || !m.height) return;
  const k = Math.min(1, 1080 / Math.min(m.width, m.height));
  p.canvas.width = Math.round((m.width * k) / 2) * 2;
  p.canvas.height = Math.round((m.height * k) / 2) * 2;
}
function detach(p, id) {
  const f = findClip(p, id);
  if (!f) throw new Error(`클립을 찾을 수 없음: ${id}`);
  f.track.clips.splice(f.index, 1);
  return f;
}
function pruneEmptyTracks(p) {
  p.tracks = p.tracks.filter(t => t.id === 'main' || t.clips.length > 0 || t.keep);
}
function targetIds(p, op) {
  if (op.all) return allClips(p).filter(({ clip }) => clip.type === 'video' || clip.type === 'image').map(({ clip }) => clip.id);
  const ids = op.ids || (op.id ? [op.id] : []);
  if (!ids.length) throw new Error(`${op.op}: id, ids 또는 all 이 필요합니다`);
  return ids;
}
const num = (v, name) => {
  // null·빈 값은 Number() 가 0 으로 바꿔 버린다 — 계산 실수로 NaN 이 JSON 에서 null 이 되면 '0초에 끼워 넣기'가 돼
  // 영상 전체가 밀렸다(3번 rippleInsert). 숫자가 아니면 무조건 멈춘다
  if (v == null || v === '' || typeof v === 'boolean') throw new Error(`${name} 값이 없음: ${v}`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} 값이 숫자가 아님: ${v}`);
  return n;
};

const UPDATABLE = new Set(['text', 'style', 'color', 'transform', 'opacity', 'volume', 'muted', 'speed', 'spin', 'radius', 'transformFrom', 'burst', 'cleanup', 'skin', 'skinTone', 'denoise', 'dereverb', 'pitch', 'behind', 'fill', 'keyframes', 'rotation', 'scale', 'backdrop', 'fadeIn', 'fadeOut', 'inEffect', 'outEffect', 'filter', 'name']);

function sanitizeClip(c) {
  if (c.color) c.color = normalizeColor(c.color);
  if (c.opacity != null) c.opacity = Math.max(0, Math.min(1, num(c.opacity, 'opacity')));
  if (c.volume != null) c.volume = Math.max(0, Math.min(4, num(c.volume, 'volume')));
  const d = clipDuration(c);
  for (const k of ['fadeIn', 'fadeOut']) if (c[k] != null) c[k] = r3(Math.max(0, Math.min(d, num(c[k], k))));
  for (const k of ['inEffect', 'outEffect']) if (c[k] != null && !TRANSITION_EFFECTS[c[k]]) throw new Error(`${k}: 알 수 없는 전환 ${c[k]} (가능: ${Object.keys(TRANSITION_EFFECTS).join(', ')})`);
  if (c.style) {
    const s = c.style;
    if (s.x != null) s.x = num(s.x, 'style.x');
    if (s.y != null) s.y = num(s.y, 'style.y');
    if (s.size != null) s.size = Math.max(4, Math.min(600, num(s.size, 'style.size')));
    if (s.bg?.opacity != null) s.bg.opacity = Math.max(0, Math.min(1, num(s.bg.opacity, 'bg.opacity')));
  }
  if (c.burst != null) {
    if (c.type !== 'video' && c.type !== 'image') delete c.burst;
    else {
      const b = c.burst;
      if (b.count != null) b.count = Math.round(Math.max(1, Math.min(30, num(b.count, 'burst.count'))));
      if (b.radius != null) b.radius = Math.max(0, Math.min(1, num(b.radius, 'burst.radius')));
      if (b.seed != null) b.seed = Math.round(num(b.seed, 'burst.seed'));
    }
  }
  if (c.transformFrom != null) {
    if (c.type !== 'video' && c.type !== 'image') delete c.transformFrom;
    else { const t = c.transformFrom; if (t.scale != null) t.scale = Math.max(0.05, Math.min(10, num(t.scale, 'transformFrom.scale'))); }
  }
  if (c.keyframes != null) c.keyframes = normalizeKeyframes(c.keyframes, clipDuration(c), KF_PROPS[c.type] || []); // 키프레임 (shared/keyframes.mjs)
  if (c.keyframes === undefined) delete c.keyframes;
  if (c.rotation != null) { if (c.type !== 'video' && c.type !== 'image') delete c.rotation; else c.rotation = Math.max(-360, Math.min(360, num(c.rotation, 'rotation'))); } // 고정 각도(도)
  if (c.scale != null) { if (c.type !== 'text') delete c.scale; else c.scale = Math.max(0.05, Math.min(10, num(c.scale, 'scale'))); } // 텍스트 배율(키프레임용)
  if (c.backdrop != null) { if (c.type !== 'video' && c.type !== 'image') delete c.backdrop; else c.backdrop = Math.max(0, Math.min(80, num(c.backdrop, 'backdrop'))); } // 뒤 흐리게(px, 1080 기준)
  if (c.cleanup != null) { // 얼룩 지우기 사각형들 (원본 프레임 비율, shared/cleanup.mjs) — 영상만
    const ok = c.type === 'video' && Array.isArray(c.cleanup);
    const rects = ok ? c.cleanup.slice(0, 24).map(r => {
      const x = Math.max(0, Math.min(1, num(r?.x, 'cleanup.x'))), y = Math.max(0, Math.min(1, num(r?.y, 'cleanup.y')));
      return { x, y, w: Math.max(0, Math.min(1 - x, num(r?.w, 'cleanup.w'))), h: Math.max(0, Math.min(1 - y, num(r?.h, 'cleanup.h'))) };
    }).filter(r => r.w > 0 && r.h > 0) : [];
    if (rects.length) c.cleanup = rects; else delete c.cleanup;
  }
  if (c.fill !== undefined) { // 뒤 채우기 단색 '#rrggbb' (영상·그림) — 화면을 다 못 덮는 클립 아래가 비치지 않게. null·'' = 끔
    if ((c.type !== 'video' && c.type !== 'image') || !c.fill) delete c.fill;
    else if (!/^#[0-9a-fA-F]{6}$/.test(c.fill)) throw new Error(`fill 은 #rrggbb: ${c.fill}`);
  }
  if (c.behind != null) { if (!['text', 'video', 'image'].includes(c.type) || !c.behind) delete c.behind; else c.behind = true; } // 인물 뒤로 (shared/behind.mjs) — 글씨·영상·그림
  if (c.denoise != null) { if (c.type !== 'video' && c.type !== 'audio') delete c.denoise; else c.denoise = Math.round(Math.max(0, Math.min(1, num(c.denoise, 'denoise'))) * 100) / 100; } // 잡음 제거 세기 0~1 (shared/denoise.mjs)
  if (c.dereverb != null) { if (c.type !== 'video' && c.type !== 'audio') delete c.dereverb; else c.dereverb = Math.round(Math.max(0, Math.min(1, num(c.dereverb, 'dereverb'))) * 100) / 100; } // 울림 제거 세기 0~1 (shared/dereverb.mjs)
  if (c.pitch != null) { if (c.type !== 'video' && c.type !== 'audio') delete c.pitch; else c.pitch = Math.round(Math.max(-12, Math.min(12, num(c.pitch, 'pitch'))) * 10) / 10; } // 음정 반음 (shared/dereverb.mjs)
  if (c.skinTone != null) { if (c.type !== 'video') delete c.skinTone; else c.skinTone = Math.round(Math.max(0, Math.min(1, num(c.skinTone, 'skinTone'))) * 100) / 100; } // 피부 톤 밝게 0~1 (shared/skin.mjs)
  if (c.skin != null) { if (c.type !== 'video') delete c.skin; else c.skin = Math.round(Math.max(0, Math.min(1, num(c.skin, 'skin'))) * 100) / 100; } // 피부 보정 세기 0~1 (shared/skin.mjs)
  if (c.radius != null) { // 모서리 둥글기: 짧은 변 대비 비율 0~0.5 (0.5 = 원/알약)
    if (c.type !== 'video' && c.type !== 'image') delete c.radius;
    else c.radius = Math.max(0, Math.min(0.5, num(c.radius, 'radius')));
  }
  if (c.spin != null) {
    if (c.type !== 'video' && c.type !== 'image') delete c.spin;
    else c.spin = Math.max(-5, Math.min(5, num(c.spin, 'spin')));
  }
  if (c.speed != null) {
    if (!hasSpeed(c)) delete c.speed;
    else c.speed = Math.round(Math.max(SPEED_MIN, Math.min(SPEED_MAX, num(c.speed, 'speed'))) * 10000) / 10000;
  }
  if (c.transform) {
    const t = c.transform;
    if (t.scale != null) t.scale = Math.max(0.05, Math.min(10, num(t.scale, 'scale')));
  }
  return c;
}

// ---------- 리듀서 ----------
function applyOne(p, op) {
  switch (op.op) {
    case 'addMedia': { // 서버 전용 (파일 가져오기 후)
      if (!op.media?.id) throw new Error('addMedia: media.id 필요');
      if (findMedia(p, op.media.id)) Object.assign(findMedia(p, op.media.id), op.media);
      else p.media.push(op.media);
      return op.media.id;
    }
    case 'removeMedia': {
      const used = allClips(p).some(({ clip }) => clip.mediaId === op.id);
      if (used) throw new Error('타임라인에서 사용 중인 미디어는 삭제할 수 없습니다');
      p.media = p.media.filter(m => m.id !== op.id);
      return op.id;
    }
    case 'addTrack': {
      if (!['video', 'text', 'audio'].includes(op.kind)) throw new Error('addTrack: kind 는 video|text|audio');
      const t = createTrack(p, op.kind, op.id);
      t.keep = true; // 명시적으로 만든 빈 트랙은 자동 정리하지 않는다
      return t.id;
    }
    case 'moveTrack': {
      if (op.id === 'main') throw new Error('메인 트랙은 맨 아래에 고정입니다');
      const i = p.tracks.findIndex(t => t.id === op.id);
      if (i < 0) throw new Error(`트랙 없음: ${op.id}`);
      const ref = op.before ?? op.after;
      if (ref == null) throw new Error('moveTrack: before 또는 after 가 필요합니다');
      const [t] = p.tracks.splice(i, 1);
      let j = p.tracks.findIndex(x => x.id === ref);
      if (j < 0) { p.tracks.splice(i, 0, t); throw new Error(`트랙 없음: ${ref}`); }
      if (op.after != null) j++;
      // 같은 규칙 유지: 메인 위, 비디오는 첫 텍스트 트랙 아래, 텍스트는 마지막 비디오 트랙 위
      const firstText = p.tracks.findIndex(x => x.kind === 'text'), lastVideo = p.tracks.map(x => x.kind).lastIndexOf('video');
      j = Math.max(1, j);
      if (t.kind === 'video' && firstText >= 0) j = Math.min(j, firstText);
      if (t.kind === 'text') j = Math.max(j, lastVideo + 1);
      p.tracks.splice(j, 0, t);
      return t.id;
    }
    case 'deleteTrack': {
      if (op.id === 'main') throw new Error('메인 트랙은 삭제할 수 없습니다');
      p.tracks = p.tracks.filter(t => t.id !== op.id);
      return op.id;
    }
    case 'updateTrack': {
      const t = p.tracks.find(t => t.id === op.id);
      if (!t) throw new Error(`트랙 없음: ${op.id}`);
      for (const k of ['muted', 'hidden', 'name']) if (op.set && k in op.set) t[k] = op.set[k];
      if (op.set && 'voice' in op.set) { if (t.kind === 'text') throw new Error('텍스트 트랙에는 목소리 보정을 걸 수 없습니다'); t.voice = !!op.set.voice; }
      return t.id;
    }
    case 'addClip': {
      const m = findMedia(p, op.mediaId);
      if (!m) throw new Error(`미디어 없음: ${op.mediaId}`);
      const type = m.type;
      const inPt = r3(Math.max(0, num(op.in ?? 0, 'in')));
      let outPt;
      if (type === 'image') outPt = r3(inPt + num(op.duration ?? (op.out != null ? op.out - inPt : 5), 'duration'));
      else outPt = r3(Math.min(m.duration, num(op.out ?? m.duration, 'out')));
      if (outPt - inPt < 0.05) throw new Error('클립 길이가 너무 짧습니다');
      let start = op.start;
      if (start == null) {
        const kind = trackKindOf(type);
        const tr = (op.trackId && p.tracks.find(t => t.id === op.trackId)) || p.tracks.find(t => t.kind === kind && (kind !== 'video' || t.id === 'main'));
        start = tr ? Math.max(0, ...tr.clips.map(clipEnd)) : 0;
      }
      const clip = sanitizeClip({
        id: op.id || genId(), type, mediaId: m.id, start: r3(Math.max(0, num(start, 'start'))), in: inPt, out: outPt,
        ...(type !== 'audio' ? { transform: { ...DEFAULT_TRANSFORM }, opacity: 1, color: { ...DEFAULT_COLOR }, filter: 'none' } : {}),
        ...(type !== 'image' ? { volume: 1, muted: false } : {}),
        // 배속은 처음부터 지정한다 — 추가한 뒤에 바꾸면, 추가 순간의 (배속 1) 길이로 겹침을 판정해 다른 트랙으로 밀려난다
        ...(type !== 'image' && op.speed != null ? { speed: Math.max(0.25, Math.min(4, num(op.speed, 'speed'))) } : {}),
        fadeIn: 0, fadeOut: 0,
      });
      // 첫 영상/이미지가 들어오면 사용자가 비율을 직접 정하지 않은 한 프로젝트 비율을 그 소재에 맞춘다 (CapCut 동작)
      const firstVisual = type !== 'audio' && !allClips(p).some(({ clip: c }) => c.type === 'video' || c.type === 'image');
      if (firstVisual && p.canvas.auto !== false) matchCanvas(p, m);
      const trackId = op.trackId ?? (type === 'audio' ? undefined : type === 'image' || type === 'video' ? 'main' : undefined);
      placeClip(p, clip, trackId);
      return clip.id;
    }
    case 'addText': {
      const clip = sanitizeClip({
        id: op.id || genId(), type: 'text', start: r3(Math.max(0, num(op.start ?? 0, 'start'))),
        duration: r3(Math.max(0.1, num(op.duration ?? 3, 'duration'))),
        text: String(op.text ?? '텍스트'), style: deepMerge(clone(DEFAULT_TEXT_STYLE), op.style || {}),
        fadeIn: 0, fadeOut: 0,
      });
      placeClip(p, clip, op.trackId);
      return clip.id;
    }
    case 'update': {
      const ids = targetIds(p, op);
      for (const id of ids) {
        const f = findClip(p, id);
        if (!f) throw new Error(`클립 없음: ${id}`);
        const bad = Object.keys(op.set || {}).filter(k => !UPDATABLE.has(k));
        if (bad.length) throw new Error(`update: 바꿀 수 없는 속성 ${bad.join(', ')} (위치/길이는 move·trim 사용)`);
        let next = deepMerge(f.clip, clone(op.set || {}));
        if (op.set?.color && !('filter' in op.set)) next.filter = 'custom';
        if ('speed' in (op.set || {})) {
          if (!hasSpeed(f.clip)) throw new Error(`배속은 영상·오디오 클립만 가능: ${id}`);
          f.track.clips.splice(f.index, 1); // 길이가 바뀌므로 겹침 규칙에 따라 다시 배치
          placeClip(p, sanitizeClip(next), f.track.id);
        } else f.track.clips[f.index] = sanitizeClip(next);
      }
      return ids.join(',');
    }
    case 'move': {
      const f = detach(p, op.id);
      f.clip.start = r3(Math.max(0, num(op.start, 'start')));
      placeClip(p, f.clip, op.trackId ?? f.track.id);
      return op.id;
    }
    case 'trim': {
      const f = findClip(p, op.id);
      if (!f) throw new Error(`클립 없음: ${op.id}`);
      const c = { ...f.clip };
      const s0 = c.start, e0 = clipEnd(c), d0 = clipDuration(c);
      if (c.type === 'text') {
        if (op.start != null) c.start = r3(Math.max(0, num(op.start, 'start')));
        if (op.duration != null) c.duration = r3(Math.max(0.1, num(op.duration, 'duration')));
      } else {
        const m = findMedia(p, c.mediaId);
        const maxOut = m.type === 'image' ? Infinity : m.duration;
        if (op.in != null) {
          const ni = r3(Math.max(0, Math.min(num(op.in, 'in'), c.out - 0.05)));
          if (op.start == null) c.start = r3(Math.max(0, c.start + (ni - c.in) / clipSpeed(c)));
          c.in = ni;
        }
        if (op.out != null) c.out = r3(Math.min(maxOut, Math.max(c.in + 0.05, num(op.out, 'out'))));
        if (op.duration != null) c.out = r3(Math.min(maxOut, c.in + Math.max(0.05, num(op.duration, 'duration')) * clipSpeed(c))); // duration 은 타임라인 초
        if (op.start != null) c.start = r3(Math.max(0, num(op.start, 'start')));
      }
      // 키프레임은 화면 내용에 붙어 있다: 앞을 자르면 그만큼 당기고, 앞을 늘리면 밀고, 뒤를 자르면 그 자리 값으로 끝낸다
      if (c.keyframes && Math.abs(clipEnd(c) - e0) < 1e-6 && c.start !== s0) {
        const dt = c.start - s0;
        c.keyframes = dt > 0 ? cutKeyframes(c, 0, dt, d0) : shiftKeyframes(c.keyframes, -dt);
      } else if (c.keyframes && Math.abs(c.start - s0) < 1e-6 && clipDuration(c) < d0) c.keyframes = cutKeyframes({ ...c, keyframes: f.clip.keyframes }, clipDuration(c), d0, d0);
      f.track.clips.splice(f.index, 1);
      placeClip(p, sanitizeClip(c), f.track.id);
      return op.id;
    }
    case 'slip': { // 자리·길이 그대로, 원본 구간만 이동 (trim 의 in 은 시작점까지 끌고 간다 — 이전 영상 몽타주 컷이 0초로 밀려 다른 트랙으로 튕긴 사고)
      const f = findClip(p, op.id);
      if (!f) throw new Error(`클립 없음: ${op.id}`);
      const c = f.clip;
      if (c.type !== 'video' && c.type !== 'audio') throw new Error('slip 은 영상·오디오 클립만');
      const m = findMedia(p, c.mediaId), span = c.out - c.in;
      const ni = r3(Math.max(0, Math.min(num(op.in, 'in'), (m?.duration ?? Infinity) - span)));
      c.in = ni; c.out = r3(ni + span);
      return op.id;
    }
    case 'split': {
      const f = findClip(p, op.id);
      if (!f) throw new Error(`클립 없음: ${op.id}`);
      const at = num(op.at, 'at'), c = f.clip;
      if (at <= c.start + 0.05 || at >= clipEnd(c) - 0.05) throw new Error('분할 지점이 클립 범위 밖입니다');
      const local = r3(at - c.start);
      const right = clone(c);
      right.id = op.newId || genId();
      right.start = r3(at);
      if (c.type === 'text') { right.duration = r3(c.duration - local); c.duration = local; }
      else { right.in = r3(sourceAt(c, local)); c.out = right.in; }
      right.fadeIn = 0; c.fadeOut = 0;
      if (c.keyframes) { const [kl, kr] = splitKeyframes({ ...c, keyframes: c.keyframes }, local); c.keyframes = kl; right.keyframes = kr; sanitizeClip(c); sanitizeClip(right); }
      f.track.clips.splice(f.index + 1, 0, right);
      return right.id;
    }
    case 'delete': {
      const ids = targetIds(p, op);
      for (const id of ids) detach(p, id);
      return ids.join(',');
    }
    case 'rippleInsert': { // at 이후 시작하는 클립을 duration 만큼 뒤로 (걸친 클립은 그대로 — 컷 경계에 끼울 때 쓴다)
      const at = num(op.at, 'at'), d = num(op.duration, 'duration');
      if (!(d > 0)) throw new Error('duration 은 0보다 커야 합니다');
      let n = 0;
      for (const t of p.tracks) for (const c of t.clips) if (c.start >= at - 1e-6) { c.start = r3(c.start + d); n++; }
      return `+${r3(d)}s (${n}개 밀림)`;
    }
    case 'rippleDelete': {
      const a = num(op.start, 'start'), b = num(op.end, 'end'), D = b - a, eps = 1e-6;
      if (!(D > 0)) throw new Error('rippleDelete: end 가 start 보다 커야 합니다');
      const keep = new Set(op.keep || []);
      // 남는 조각이 이만큼보다 짧으면 지운다 — 구간 경계가 반올림 값이라 0.001초 영상 조각이 남고,
      // 걸친 자막이 0.04초짜리 못 읽는 깜빡임으로 남았다. 영상·오디오·이미지는 한 프레임, 글씨는 읽을 수 있는 0.25초
      const frame = 1 / (p.canvas?.fps || 30), tiny = (c, L) => L < (c.type === 'text' ? 0.25 : frame);
      // 클립 앞/뒤를 타임라인 길이 L 만큼만 남긴다 (영상·오디오는 원본 시점으로 환산)
      // 키프레임은 남는 화면을 따라간다 (shared/keyframes.mjs cutKeyframes): 클립 안 [a0, b0) 를 잘라낸 모양으로
      const kfCut = (c, a0, b0) => { if (c.keyframes) c.keyframes = cutKeyframes(c, a0, b0, clipDuration(c)); };
      const setHead = (c, L) => { if (c.type === 'text') c.duration = r3(L); else c.out = r3(c.type === 'image' ? c.in + L : sourceAt(c, L)); };
      const keepHead = (c, L) => { kfCut(c, L, clipDuration(c)); setHead(c, L); };
      const keepTail = (c, L) => {
        const cut = clipDuration(c) - L;
        kfCut(c, 0, cut);
        if (c.type === 'text') c.duration = r3(L);
        else if (c.type === 'image') c.out = r3(c.in + L);
        else c.in = r3(sourceAt(c, cut));
      };
      for (const t of p.tracks) {
        const out = [];
        for (const c of t.clips) {
          const s = c.start, e = clipEnd(c);
          if (e <= a + eps) out.push(c);
          else if (s >= b - eps) { c.start = r3(s - D); out.push(c); }
          else if (keep.has(c.id)) { if (s > a) c.start = r3(a); out.push(c); }
          else if (s >= a - eps && e <= b + eps) continue; // 구간 안에 통째로 → 삭제
          else if (s < a && e > b) {
            if ((c.type === 'video' || c.type === 'audio') && (tiny(c, a - s) || tiny(c, e - b))) { // 한쪽 조각이 너무 짧으면 그쪽은 버리고 한 조각만
              if (tiny(c, a - s) && tiny(c, e - b)) continue;
              if (tiny(c, a - s)) { keepTail(c, e - b); c.start = r3(a); } else keepHead(c, a - s);
              out.push(sanitizeClip(c));
            } else if (c.type === 'video' || c.type === 'audio') { // 가운데를 도려낸다: 앞 조각 + 뒤 조각
              const right = clone(c);
              right.id = genId(); right.start = r3(a); right.in = r3(sourceAt(c, b - s)); right.fadeIn = 0;
              if (c.keyframes) right.keyframes = cutKeyframes(c, 0, b - s, clipDuration(c));
              keepHead(c, a - s); c.fadeOut = 0;
              out.push(sanitizeClip(c), sanitizeClip(right));
            } else if (tiny(c, e - s - D)) continue;
            else { kfCut(c, a - s, b - s); setHead(c, e - s - D); out.push(sanitizeClip(c)); } // 텍스트·이미지: 그만큼 짧아짐
          } else if (s < a) { if (tiny(c, a - s)) continue; keepHead(c, a - s); out.push(sanitizeClip(c)); }       // 뒤가 구간에 걸침
          else { if (tiny(c, e - b)) continue; keepTail(c, e - b); c.start = r3(a); out.push(sanitizeClip(c)); } // 앞이 구간에 걸침
        }
        t.clips = out.sort((x, y) => x.start - y.start);
      }
      return `-${r3(D)}s`;
    }
    case 'retime': {
      // 전체 배속은 항상 "원본 대비"다: speed 1.2 = 원본의 1.2배. 현재 배속(globalSpeed)에서 목표까지의 비율 k 만큼 조정한다.
      // (예전 factor 방식은 현재 값에 곱해져서, 두 번 누르면 배속이 겹쳤다)
      const current = op.current != null ? num(op.current, 'current') : (p.globalSpeed || 1);
      const target = op.speed != null ? num(op.speed, 'speed') : current * num(op.factor, 'factor');
      if (target < 0.25 || target > 4) throw new Error('retime: 원본 대비 배속은 0.25~4');
      const k = target / current;
      const main = p.tracks.find(t => t.id === 'main')?.clips || [];
      const want = new Map(main.map(c => [c.id, clipEnd(c) / k])); // 고르게 늘었다면 끝날 시각
      for (const t of p.tracks) {
        for (const c of t.clips) {
          c.start = r3(c.start / k);
          if (c.type === 'text') c.duration = r3(c.duration / k);
          else if (c.type === 'image') c.out = r3(c.in + (c.out - c.in) / k);
          else if (t.kind === 'audio') { /* 효과음·음악은 제 속도 유지 — 위치만 옮긴다 */ }
          else c.speed = clipSpeed(c) * k;
          for (const f of ['fadeIn', 'fadeOut']) if (c[f]) c[f] = c[f] / k;
          if (c.keyframes && t.kind !== 'audio') c.keyframes = scaleKeyframes(c.keyframes, 1 / k);
          sanitizeClip(c);
        }
        // 반올림으로 생긴 미세 겹침(1ms 미만) 정리: 다음 클립을 밀지 않고 앞 클립 끝을 다음 시작에 맞춘다
        // (밀면 트랙마다 오차가 쌓여 컷 시점이 어긋난다)
        t.clips.sort((a, b) => a.start - b.start);
        for (let i = 1; i < t.clips.length; i++) {
          const prev = t.clips[i - 1], c = t.clips[i];
          if (clipEnd(prev) > c.start + 1e-9 && clipEnd(prev) - c.start < 0.01) {
            if (prev.type === 'text') prev.duration = r3(c.start - prev.start);
            else prev.out = Math.floor((prev.in + (c.start - prev.start) * clipSpeed(prev)) * 1e6) / 1e6;
          }
        }
      }
      // 배속 하한(0.25)에 이미 닿은 메인 클립은 더 느려지지 못해 덜 늘어나고, 그 뒤에 틈(검은 화면)이 생긴다
      // → 그 틈만 모든 트랙에서 당겨 메운다
      const gaps = main.map(c => [clipEnd(c), want.get(c.id)]).filter(([a, b]) => b - a > 1e-3);
      for (const o of rippleRangesOps(p, gaps)) applyOne(p, o);
      p.globalSpeed = Math.round(target * 1000) / 1000;
      return `원본 대비 ×${p.globalSpeed}`;
    }
    case 'retimeRange': {
      const a = num(op.start, 'start'), b = num(op.end, 'end'), k = num(op.speed, 'speed');
      if (!(b > a)) throw new Error('retimeRange: end 가 start 보다 커야 합니다');
      if (k < 0.25 || k > 4) throw new Error('retimeRange: speed 는 0.25~4');
      const D = (b - a) * (1 - 1 / k), eps = 2e-3; // 나눈 조각 경계는 ms 단위로 반올림돼 있다
      const f = t => (t <= a ? t : t >= b ? t - D : a + (t - a) / k); // 옛 시각 → 새 시각
      // ① 경계에 걸친 영상·오디오 클립(효과음 트랙 제외)은 경계에서 나눈다 — 안쪽 조각만 빨라지게
      for (const t of p.tracks) {
        if (t.kind === 'audio') continue;
        for (const at of [a, b]) for (const c of [...t.clips]) {
          if ((c.type === 'video' || c.type === 'audio') && at > c.start + 0.05 && at < clipEnd(c) - 0.05) applyOne(p, { op: 'split', id: c.id, at });
        }
      }
      // ② 시각 옮기기: 영상(효과음 트랙 밖)은 구간 안 조각만 배속, 글씨·이미지는 시작·끝을 같은 지도로, 효과음은 위치만
      for (const t of p.tracks) {
        for (const c of t.clips) {
          const s = c.start, e = clipEnd(c), s2 = f(s), e2 = f(e);
          const mapKf = () => { if (c.keyframes) c.keyframes = Object.fromEntries(Object.entries(c.keyframes).map(([pp, ks]) => [pp, ks.map(x => ({ ...x, t: f(s + x.t) - s2 }))])); };
          if (t.kind === 'audio') c.start = r3(s2);
          else if (c.type === 'text') { mapKf(); c.start = r3(s2); c.duration = r3(e2 - s2); }
          else if (c.type === 'image') { mapKf(); c.start = r3(s2); c.out = r3(c.in + (e2 - s2)); }
          else if (s >= a - eps && e <= b + eps) { // 구간 안 영상 조각
            c.speed = clipSpeed(c) * k; c.start = r3(s2);
            if (c.keyframes) c.keyframes = scaleKeyframes(c.keyframes, 1 / k);
            for (const g of ['fadeIn', 'fadeOut']) if (c[g]) c[g] = c[g] / k;
          } else c.start = r3(s2);
          sanitizeClip(c);
        }
        t.clips.sort((x, y) => x.start - y.start);
      }
      return `-${r3(D)}s`;
    }
    case 'applyPreset': {
      const pr = PRESETS[op.preset];
      if (!pr) throw new Error(`프리셋 없음: ${op.preset} (가능: ${Object.keys(PRESETS).join(', ')})`);
      for (const id of targetIds(p, op)) {
        const f = findClip(p, id);
        if (!f || f.clip.type === 'audio' || f.clip.type === 'text') throw new Error(`색보정 대상이 아님: ${id}`);
        f.clip.color = normalizeColor(pr.color);
        f.clip.filter = op.preset;
      }
      return op.preset;
    }
    case 'setColor': {
      for (const id of targetIds(p, op)) {
        const f = findClip(p, id);
        if (!f || f.clip.type === 'audio' || f.clip.type === 'text') throw new Error(`색보정 대상이 아님: ${id}`);
        f.clip.color = normalizeColor(op.mode === 'replace' ? op.color : { ...f.clip.color, ...op.color });
        f.clip.filter = 'custom';
      }
      return 'color';
    }
    case 'matchCanvas': {
      let m = op.mediaId && findMedia(p, op.mediaId);
      if (!m) {
        const first = p.tracks.find(t => t.id === 'main').clips.find(c => c.type === 'video' || c.type === 'image')
          || allClips(p).map(x => x.clip).find(c => c.type === 'video' || c.type === 'image');
        m = first && findMedia(p, first.mediaId);
      }
      if (!m) throw new Error('비율을 맞출 영상·이미지가 없습니다');
      matchCanvas(p, m);
      return `${p.canvas.width}x${p.canvas.height}`;
    }
    case 'setCanvas': {
      const cv = p.canvas;
      if (op.width != null || op.height != null) cv.auto = false; // 사용자가 비율을 직접 정함 → 이후 자동 맞춤 안 함
      if (op.width != null) cv.width = Math.round(Math.max(16, num(op.width, 'width')) / 2) * 2;
      if (op.height != null) cv.height = Math.round(Math.max(16, num(op.height, 'height')) / 2) * 2;
      if (op.fps != null) cv.fps = Math.max(1, Math.min(120, num(op.fps, 'fps')));
      if (op.background != null) cv.background = String(op.background);
      return 'canvas';
    }
    case 'rename': p.name = String(op.name || p.name); return p.name;
    case 'setAudio': {
      if (op.gain === null) { delete p.audio; return 'audio'; }
      const g = Math.round(num(op.gain, 'gain') * 10) / 10;
      p.audio = { ...(p.audio || {}), gain: Math.max(GAIN_RANGE[0], Math.min(GAIN_RANGE[1], g)) };
      return 'audio';
    }
    default: throw new Error(`알 수 없는 op: ${op.op} (가능: ${Object.keys(OP_SCHEMA).join(', ')})`);
  }
}

// ---------- 빈자리 당기기 (UI 버튼·⇧Delete·CLI closegaps 공용) ----------
// 메인 트랙 클립 사이 빈자리 [끝, 다음 시작] 목록 (1ms 미만은 렌더러가 메우므로 빼고)
export function mainGaps(p) {
  const m = [...p.tracks.find(t => t.id === 'main').clips].sort((a, b) => a.start - b.start);
  const out = [];
  for (let i = 1; i < m.length; i++) { const a = clipEnd(m[i - 1]), b = m[i].start; if (b - a > 1e-3) out.push([a, b]); }
  return out;
}
// 구간들을 잘라내고 당기는 ops — 뒤에서부터 (앞 구간 시각이 밀리지 않게). 경계에 걸친 효과음(오디오 트랙)은 자르지 않고 통째로 둔다
export function rippleRangesOps(p, ranges) {
  const merged = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (merged.length && a <= merged.at(-1)[1] + 1e-6) merged.at(-1)[1] = Math.max(merged.at(-1)[1], b); else merged.push([a, b]);
  }
  const audio = p.tracks.filter(t => t.kind === 'audio').flatMap(t => t.clips);
  return merged.reverse().map(([a, b]) => {
    const keep = audio.filter(c => c.start < b && clipEnd(c) > a && !(c.start >= a && clipEnd(c) <= b)).map(c => c.id);
    return { op: 'rippleDelete', start: a, end: b, ...(keep.length ? { keep } : {}) };
  });
}
export const closeGapsOps = p => rippleRangesOps(p, mainGaps(p));
// 지우고 당기기: 선택한 메인 트랙 클립 구간을 모든 트랙에서 잘라내고 당긴다 (그 구간의 자막·연출도 함께). 다른 트랙 선택 클립은 그냥 지운다
export function rippleDeleteOps(p, ids) {
  const sel = ids.map(id => findClip(p, id)).filter(Boolean);
  const ranges = sel.filter(f => f.track.id === 'main').map(f => [f.clip.start, clipEnd(f.clip)]);
  const inside = c => ranges.some(([a, b]) => c.start >= a - 1e-6 && clipEnd(c) <= b + 1e-6);
  const others = sel.filter(f => f.track.id !== 'main' && !inside(f.clip)).map(f => f.clip.id);
  return [...(others.length ? [{ op: 'delete', ids: others }] : []), ...rippleRangesOps(p, ranges)];
}

// 원자적 적용: 하나라도 실패하면 아무것도 바뀌지 않는다.
export function applyOps(project, ops) {
  if (!Array.isArray(ops)) ops = [ops];
  const p = clone(project);
  const results = ops.map((op, i) => {
    try { return applyOne(p, op); }
    catch (e) { throw new Error(`op #${i + 1} (${op?.op}): ${e.message}`); }
  });
  pruneEmptyTracks(p);
  p.version = (project.version || 0) + 1;
  return { project: p, results };
}

// 작업 기록용 한 줄 설명
export function describeOps(ops, project) {
  if (!Array.isArray(ops)) ops = [ops];
  const one = op => {
    const c = op.id && findClip(project, op.id)?.clip;
    const name = c ? (c.type === 'text' ? `'${c.text.slice(0, 12)}'` : findMedia(project, c.mediaId)?.name || c.id) : (op.id || '');
    switch (op.op) {
      case 'addMedia': return `미디어 가져오기: ${op.media?.name}`;
      case 'addClip': return `클립 추가: ${findMedia(project, op.mediaId)?.name || op.mediaId}`;
      case 'addText': return `텍스트 추가: '${String(op.text ?? '').slice(0, 14)}'`;
      case 'update': return `속성 변경 (${Object.keys(op.set || {}).join(', ')}): ${op.ids ? op.ids.length + '개' : name}`;
      case 'move': return `이동: ${name} → ${Number(op.start).toFixed(2)}s`;
      case 'trim': return `길이 조절: ${name}`;
      case 'slip': return `원본 구간 옮기기: ${name} → ${Number(op.in).toFixed(2)}s`;
      case 'split': return `분할: ${name} @ ${Number(op.at).toFixed(2)}s`;
      case 'delete': return `삭제: ${op.ids ? op.ids.length + '개' : name}`;
      case 'rippleDelete': return `구간 잘라내기 ${Number(op.start).toFixed(2)}–${Number(op.end).toFixed(2)}s (뒤를 당김)`;
      case 'rippleInsert': return `구간 끼워 넣기 ${Number(op.at).toFixed(2)}s 에 ${Number(op.duration).toFixed(2)}초 (뒤를 밂)`;
      case 'retimeRange': return `구간 배속 ×${op.speed}: ${Number(op.start).toFixed(2)}–${Number(op.end).toFixed(2)}s`;
      case 'retime': return op.speed != null ? `전체 배속 → 원본 대비 ×${op.speed}` : `전체 배속 ×${op.factor}`;
      case 'applyPreset': return `필터 '${PRESETS[op.preset]?.label || op.preset}' 적용`;
      case 'setColor': return `색보정: ${Object.entries(op.color || {}).map(([k, v]) => `${k} ${v}`).join(', ')}`;
      case 'setCanvas': return `캔버스 설정 변경`;
      case 'matchCanvas': return `비율을 첫 영상에 맞춤`;
      case 'moveTrack': return `트랙 순서 변경: ${op.id}`;
      case 'setAudio': return op.gain === null ? '최종 음량 끔' : `최종 음량 ${op.gain > 0 ? '+' : ''}${Number(op.gain).toFixed(1)}dB`;
      case 'updateTrack': return 'voice' in (op.set || {}) ? `목소리 보정 ${op.set.voice ? '켬' : '끔'}: ${op.id === 'main' ? '메인' : op.id}` : `트랙 설정: ${op.id}`;
      default: return op.op;
    }
  };
  const parts = ops.map(one);
  return parts.length > 2 ? `${parts[0]} 외 ${parts.length - 1}건` : parts.join(' · ');
}

// 텍스트 렌더 캐시 키 — 브라우저(래스터화)와 서버(내보내기)가 같은 키를 계산해야 한다.
// 텍스트 그리는 방식(public/js/text.js)이 바뀌면 이 숫자를 올린다 → 예전 렌더 PNG를 재사용하지 않는다
export const TEXT_RENDER_VERSION = 3;
export function textCacheKey(clip, canvas) {
  const s = JSON.stringify([TEXT_RENDER_VERSION, clip.text, textStyle(clip), canvas.width, canvas.height]);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ ch, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
