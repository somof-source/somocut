// 전환 효과 수식 — 미리보기(Canvas)와 내보내기(ffmpeg 식)가 이 파일의 같은 공식을 쓴다.
// 클립 필드: fadeIn/fadeOut = 시작/끝 전환 길이(초), inEffect/outEffect = 효과 종류(기본 fade)
// p: 전환 진행도 (0 = 화면 밖/투명, 1 = 정상).  q = (1-p)^3 : 처음엔 빠르고 끝에서 감속.
import { clipDuration } from './clip.mjs';

export const TRANSITION_EFFECTS = {
  fade:         { label: '페이드' },
  'whip-left':  { label: '휩팬 ←' },
  'whip-right': { label: '휩팬 →' },
  'zoom-in':    { label: '줌인' },
  'zoom-out':   { label: '줌아웃' },
  pop:          { label: '팝 (120%→100%)' },
  rise:         { label: '슉 올라오기' },
  move:         { label: '이동 (시작 위치 → 현재 위치)' },
  burst:        { label: '흩뿌리기 (복제가 사방으로)' },
};
export const WHIP_BLUR = 40;        // 휩팬 가로 블러 sigma (1080p 기준 px)
export const ZOOM_IN_AMOUNT = 1.0;  // 줌인: 최대 2배에서 시작/2배로 끝
export const ZOOM_OUT_AMOUNT = 0.5; // 줌아웃: 0.5배에서 시작/0.5배로 끝 (+페이드)
export const RISE_AMOUNT = 0.06;    // 슉 올라오기: 화면 높이의 6% 아래에서 튀어 올라 살짝 넘쳤다가 자리 잡는다 (easeOutBack)
export const RISE_BACK = 1.70158;   // easeOutBack 넘침 정도
export const POP_AMOUNT = 0.2;      // 팝: 120%에서 100%로 감속하며 줄어든다 (자막 등장 — 시선을 가운데로)

const ALPHA_EFFECTS = new Set(['fade', 'zoom-out', 'rise']);
export const usesAlpha = e => ALPHA_EFFECTS.has(e || 'fade');
// 소리 페이드: 전환은 소리도 함께 페이드하지만, 카메라 무빙(move)은 화면만 움직인다 —
// 말하는 도중 줌인할 때 대사가 0에서 다시 올라오면 안 된다. 미리보기(audio.js)·내보내기(render.mjs)가 이 두 함수만 쓴다
const SILENT_MOVES = new Set(['move']);
export const audioFadeIn = c => (c.fadeIn > 0 && !SILENT_MOVES.has(c.inEffect) ? c.fadeIn : 0);
export const audioFadeOut = c => (c.fadeOut > 0 && !SILENT_MOVES.has(c.outEffect) ? c.fadeOut : 0);
const clamp01 = x => Math.max(0, Math.min(1, x));

// 이동(move): clip.transformFrom(시작 위치·크기) → clip.transform(현재) 으로 감속하며 옮긴다. 영상·이미지 전용, 시작 전환에만 쓴다.
// 결과는 '현재 위치 기준의 변화량'으로 표현한다 → scale 곱(중심 기준) + dx/dy(화면 비율). 미리보기·ffmpeg 가 같은 식을 쓴다.
// 두 클립에 같은 길이로 걸면 경계가 매 순간 맞붙는다 (예: 오른쪽 화면이 커지며 왼쪽 화면을 밀어내기)
const TF0 = { x: 0.5, y: 0.5, scale: 1 };
export function moveDelta(clip) {
  if (!clip.transformFrom) return null;
  const to = { ...TF0, ...(clip.transform || {}) }, from = { ...to, ...clip.transformFrom };
  return { s: from.scale / to.scale - 1, x: from.x - to.x, y: from.y - to.y };
}

function effectAt(effect, p, side, clip) {
  const q = Math.pow(1 - p, 3);
  switch (effect || 'fade') {
    // 휩팬: 화면을 '감싸며' 민다(wrap — 밀려 나간 쪽이 반대편에서 들어옴, 프리미어의 오프셋 휩) → 컷 사이에 검정이 없다.
    //   예전엔 화면째 옆으로 빼서, 앞 클립이 빠지고 뒤 클립이 들어오기 전 화면 절반이 검정이었다(3번 사용자: "휩팬이 어색, 검정 화면")
    case 'whip-left':  return { dx: side === 'in' ? q : -q, blur: p < 1, wrap: true };
    case 'whip-right': return { dx: side === 'in' ? -q : q, blur: p < 1, wrap: true };
    case 'zoom-in':    return { scale: 1 + ZOOM_IN_AMOUNT * q };
    case 'zoom-out':   return { scale: 1 - ZOOM_OUT_AMOUNT * q, alpha: p };
    case 'pop':        return { scale: 1 + POP_AMOUNT * q };
    case 'rise': {     // 들어올 땐 아래에서 위로, 나갈 땐 아래로 가라앉으며 사라진다
      const k = RISE_BACK, e = 1 + (k + 1) * Math.pow(p - 1, 3) + k * Math.pow(p - 1, 2);
      return { dy: RISE_AMOUNT * (1 - e), alpha: p };
    }
    case 'burst':      return {}; // 복제본 각각의 움직임은 burstState / ffBurstCopies 가 맡는다
    case 'move': {
      const d = side === 'in' && moveDelta(clip);
      return d ? { scale: 1 + d.s * q, dx: d.x * q, dy: d.y * q } : {};
    }
    default:           return { alpha: p };
  }
}

// 흩뿌리기(burst): 영상·이미지 클립 하나를 count 개로 복제해, 클립 위치(중심)에서 사방으로 날려 보낸다.
// clip.burst = { count, radius(화면 폭 대비 거리), seed(배치 모양) }. 시작 길이(fadeIn) 동안 날아가며 30%→100% 로 커지고,
// 이후엔 도착한 자리에 머문다(끝 전환으로 사라지게). 배치는 seed 로 결정돼 미리보기·내보내기가 같다.
export const BURST_DEFAULT = Object.freeze({ count: 9, radius: 0.2, seed: 1 });
export const burstOf = clip => ({ ...BURST_DEFAULT, ...(clip.burst || {}) });
export const isBurst = clip => clip.inEffect === 'burst' && clip.fadeIn > 0 && clip.type !== 'text';
function rng(seed) { let a = (seed * 2654435761) >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// aspect = 캔버스 W/H (세로 이동량을 화면 높이 비율로 바꿔 원형으로 퍼지게)
export function burstParticles(clip, aspect) {
  const b = burstOf(clip), r = rng(b.seed), n = Math.max(1, Math.round(b.count));
  return Array.from({ length: n }, (_, i) => {
    const ang = (2 * Math.PI * i) / n + (r() - 0.5) * (Math.PI / n), dist = b.radius * (0.7 + 0.5 * r());
    return { dx: Math.cos(ang) * dist, dy: Math.sin(ang) * dist * aspect, rot: (r() - 0.5) * 1.2 };
  });
}
const BURST_SCALE0 = 0.3;
// 미리보기용: 시각 t 에서 복제본마다의 추가 변위 (기본 transitionState 에 더해 쓴다)
export function burstState(clip, t, aspect) {
  const L = t - clip.start, e = 1 - Math.pow(1 - clamp01(L / clip.fadeIn), 3);
  return burstParticles(clip, aspect).map(P => ({ dx: P.dx * e, dy: P.dy * e, scale: BURST_SCALE0 + (1 - BURST_SCALE0) * e, rot: P.rot }));
}
// ffmpeg 용: 복제본마다 크기 배율·변위·회전 식. Lloc = 클립 내부 시각(필터 체인 안), Lglob = 오버레이 위치 식 안의 클립 내부 시각
export function ffBurstCopies(clip, Lloc, Lglob, aspect) {
  const e = L => `(1-pow(1-clip((${L})/${f(clip.fadeIn)},0,1),3))`;
  const spin = clip.spin ? `+2*PI*${f(clip.spin)}*(${Lloc})` : '';
  return burstParticles(clip, aspect).map(P => ({
    S: `(${BURST_SCALE0}+${1 - BURST_SCALE0}*${e(Lloc)})`, DX: `((${f(P.dx)})*${e(Lglob)})`, DY: `((${f(P.dy)})*${e(Lglob)})`, R: `(${f(P.rot)}${spin})`,
  }));
}

// 회전: clip.spin = 초당 바퀴 수 (시계 방향 +). 영상·이미지 클립에만 적용
export const spinAngle = (clip, L) => 2 * Math.PI * (clip.spin || 0) * L;

// 타임라인 시각 t 에서의 상태: alpha 곱, scale 곱(클립 중심 기준), dx/dy(화면 폭/높이 비율), blur 여부, rot(라디안)
export function transitionState(clip, t) {
  const dur = clipDuration(clip), L = t - clip.start;
  // wx = 감싸며 미는 양(화면 폭 비율) — 영상·그림만. 글씨는 감쌀 게 없으니 예전처럼 dx 로 옮긴다
  const s = { alpha: 1, scale: 1, dx: 0, dy: 0, wx: 0, blur: false, rot: clip.type === 'text' ? 0 : spinAngle(clip, L) };
  const add = r => {
    s.alpha *= r.alpha ?? 1; s.scale *= r.scale ?? 1; s.dy += r.dy ?? 0; s.blur = s.blur || !!r.blur;
    if (r.wrap && clip.type !== 'text') s.wx += r.dx ?? 0; else s.dx += r.dx ?? 0;
  };
  if (clip.fadeIn > 0 && L < clip.fadeIn) add(effectAt(clip.inEffect, clamp01(L / clip.fadeIn), 'in', clip));
  if (clip.fadeOut > 0 && dur - L < clip.fadeOut) add(effectAt(clip.outEffect, clamp01((dur - L) / clip.fadeOut), 'out', clip));
  return s;
}

// ---------- ffmpeg 식 (L = 클립 내부 시각을 나타내는 ffmpeg 식 문자열) ----------
const f = n => (Math.round(n * 1e4) / 1e4).toString();
const pIn = (c, L) => `clip((${L})/${f(c.fadeIn)},0,1)`;
const pOut = (c, L) => `clip((${f(clipDuration(c))}-(${L}))/${f(c.fadeOut)},0,1)`;
const sides = c => [
  c.fadeIn > 0 && { effect: c.inEffect || 'fade', side: 'in', p: L => pIn(c, L) },
  c.fadeOut > 0 && { effect: c.outEffect || 'fade', side: 'out', p: L => pOut(c, L) },
].filter(Boolean);

export function ffScaleExpr(c, L) {
  const parts = sides(c).map(s => {
    const q = `pow(1-${s.p(L)},3)`;
    if (s.effect === 'zoom-in') return `(1+${ZOOM_IN_AMOUNT}*${q})`;
    if (s.effect === 'zoom-out') return `(1-${ZOOM_OUT_AMOUNT}*${q})`;
    if (s.effect === 'pop') return `(1+${POP_AMOUNT}*${q})`;
    if (s.effect === 'move' && s.side === 'in' && moveDelta(c)?.s) return `(1+(${f(moveDelta(c).s)})*${q})`;
    return null;
  }).filter(Boolean);
  return parts.length ? parts.join('*') : null;
}

const whipDx = (s, q) => (s.effect === 'whip-left' ? (s.side === 'in' ? q : `(-${q})`) : s.effect === 'whip-right' ? (s.side === 'in' ? `(-${q})` : q) : null);
// 감싸며 미는 양 식 (영상·그림의 휩팬) — render.mjs 가 클립 프레임 안에서 crop 으로 감싼다
export function ffWrapExpr(c, L) {
  if (c.type === 'text') return null;
  const parts = sides(c).map(s => whipDx(s, `pow(1-${s.p(L)},3)`)).filter(Boolean);
  return parts.length ? parts.join('+') : null;
}

export function ffDxExpr(c, L) {
  const parts = sides(c).map(s => {
    const q = `pow(1-${s.p(L)},3)`;
    if (s.effect.startsWith('whip')) return c.type === 'text' ? whipDx(s, q) : null; // 영상·그림은 ffWrapExpr
    if (s.effect === 'move' && s.side === 'in' && moveDelta(c)?.x) return `((${f(moveDelta(c).x)})*${q})`;
    return null;
  }).filter(Boolean);
  return parts.length ? parts.join('+') : null;
}

export function ffDyExpr(c, L) {
  const k = RISE_BACK;
  const parts = sides(c).map(s => {
    if (s.effect === 'move') return s.side === 'in' && moveDelta(c)?.y ? `((${f(moveDelta(c).y)})*pow(1-${s.p(L)},3))` : null;
    if (s.effect !== 'rise') return null;
    const m = `(${s.p(L)}-1)`;
    return `${RISE_AMOUNT}*(-(${k + 1})*pow(${m},3)-${k}*pow(${m},2))`; // = RISE*(1-easeOutBack(p))
  }).filter(Boolean);
  return parts.length ? parts.join('+') : null;
}
// 회전 각(라디안) 식 — 영상·이미지만
export const ffRotExpr = (c, L) => (c.type !== 'text' && c.spin ? `2*PI*${f(c.spin)}*(${L})` : null);

export function ffBlurEnable(c, L) {
  const parts = sides(c).filter(s => s.effect.startsWith('whip')).map(s =>
    s.side === 'in' ? `lt(${L},${f(c.fadeIn)})` : `gt(${L},${f(clipDuration(c) - c.fadeOut)})`);
  return parts.length ? parts.join('+') : null;
}
