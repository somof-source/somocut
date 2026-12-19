// 키프레임 — 클립 속성을 시간에 따라 바꾼다.  clip.keyframes = { [속성]: [{ t, v, e }] }
//   t = 클립 안 시각(초, 클립 시작 기준 타임라인 초), v = 값, e = 이 점에서 다음 점까지의 보간
//   e: 'linear' | 'ease'(천천히-빠르게-천천히) | 'in'(천천히 출발) | 'out'(빠르게 출발, 천천히 도착) | 'hold'(다음 점까지 그대로)
// 첫 점 앞은 첫 값, 마지막 점 뒤는 마지막 값을 유지한다. 키프레임이 있는 속성은 클립의 고정값 대신 키프레임 값을 쓴다.
// 미리보기(clipAt)·내보내기(ffKf → ffmpeg 식)·편집 규칙(split·trim·rippleDelete·retime)이 이 파일만 쓴다.

// 속성 이름 → 클립 안 경로. 텍스트의 위치는 style.x/y, 영상·이미지는 transform.x/y
export const KF_PROPS = {
  video: ['transform.x', 'transform.y', 'transform.scale', 'rotation', 'opacity', 'volume'],
  image: ['transform.x', 'transform.y', 'transform.scale', 'rotation', 'opacity'],
  text: ['style.x', 'style.y', 'scale', 'opacity'],
  audio: ['volume'],
};
export const KF_LABEL = { 'transform.x': '가로', 'transform.y': '세로', 'transform.scale': '크기', rotation: '각도', opacity: '불투명도', volume: '볼륨', 'style.x': '가로', 'style.y': '세로', scale: '배율' };
const DEFAULTS = { 'transform.x': 0.5, 'transform.y': 0.5, 'transform.scale': 1, rotation: 0, opacity: 1, volume: 1, 'style.x': 0.5, 'style.y': 0.82, scale: 1 };
export const EASES = ['linear', 'ease', 'in', 'out', 'hold'];
export const KF_EPS = 1 / 120; // 이보다 가까운 두 점은 같은 점

const get = (o, path) => path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
const set = (o, path, v) => { const ks = path.split('.'); let x = o; ks.slice(0, -1).forEach(k => (x = x[k] = { ...(x[k] || {}) })); x[ks.at(-1)] = v; };
export const baseValue = (clip, prop) => get(clip, prop) ?? DEFAULTS[prop];
export const kfList = (clip, prop) => clip.keyframes?.[prop] || [];
export const hasKf = (clip, prop) => kfList(clip, prop).length > 0;
export const anyKf = clip => Object.values(clip.keyframes || {}).some(a => a.length);

const easeFn = {
  linear: p => p,
  ease: p => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2),
  in: p => p * p * p,
  out: p => 1 - Math.pow(1 - p, 3),
  hold: () => 0,
};

// 클립 안 시각 L 에서의 값
export function kfValue(clip, prop, L) {
  const ks = kfList(clip, prop);
  if (!ks.length) return baseValue(clip, prop);
  if (L <= ks[0].t) return ks[0].v;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = ks[i], b = ks[i + 1];
    if (L < b.t) { const p = (L - a.t) / Math.max(1e-6, b.t - a.t); return a.v + (b.v - a.v) * (easeFn[a.e] || easeFn.linear)(p); }
  }
  return ks.at(-1).v;
}

// 미리보기: 시각 L 의 값을 클립에 덮어쓴 사본 (키프레임 없으면 그대로)
export function clipAt(clip, L) {
  if (!anyKf(clip)) return clip;
  const c = { ...clip, transform: { ...(clip.transform || {}) }, style: clip.style ? { ...clip.style } : clip.style };
  for (const prop of Object.keys(clip.keyframes)) if (hasKf(clip, prop)) set(c, prop, kfValue(clip, prop, L));
  return c;
}

// 내보내기: L(클립 안 시각을 나타내는 ffmpeg 식)에 대한 값 식. 키프레임 없으면 null
const f = n => (Math.round(n * 1e6) / 1e6).toString();
const ffEase = {
  linear: p => p,
  ease: p => `if(lt(${p},0.5),4*pow(${p},3),1-pow(-2*${p}+2,3)/2)`,
  in: p => `pow(${p},3)`,
  out: p => `(1-pow(1-${p},3))`,
  hold: () => '0',
};
export function ffKf(clip, prop, L) {
  const ks = kfList(clip, prop);
  if (!ks.length) return null;
  let expr = f(ks.at(-1).v);
  for (let i = ks.length - 2; i >= 0; i--) {
    const a = ks[i], b = ks[i + 1], p = `clip((${L}-${f(a.t)})/${f(Math.max(1e-6, b.t - a.t))},0,1)`;
    expr = `if(lt(${L},${f(b.t)}),${f(a.v)}+(${f(b.v - a.v)})*(${(ffEase[a.e] || ffEase.linear)(p)}),${expr})`;
  }
  return `if(lt(${L},${f(ks[0].t)}),${f(ks[0].v)},${expr})`;
}

// ── 편집 규칙용 ──
// 정리: 숫자만, 시각 순, 같은 시각 중복 제거, [0, dur] 밖은 경계값으로 접는다
export function normalizeKeyframes(kf, dur, props) {
  const out = {};
  for (const [prop, list] of Object.entries(kf || {})) {
    if (!props.includes(prop) || !Array.isArray(list)) continue;
    let ks = list.map(k => ({ t: Number(k?.t), v: Number(k?.v), e: EASES.includes(k?.e) ? k.e : 'linear' })).filter(k => Number.isFinite(k.t) && Number.isFinite(k.v));
    ks.sort((a, b) => a.t - b.t);
    ks = ks.filter((k, i) => !i || k.t - ks[i - 1].t > KF_EPS);
    ks = ks.slice(0, 200).map(k => ({ ...k, t: Math.round(Math.max(0, Math.min(dur, k.t)) * 1000) / 1000 }));
    ks = ks.filter((k, i) => !i || k.t - ks[i - 1].t > KF_EPS / 2);
    if (ks.length) out[prop] = ks;
  }
  return Object.keys(out).length ? out : undefined;
}
// 점 하나 넣기/바꾸기 (같은 시각이면 값만 바꾸고 보간은 유지)
export function setKeyframe(list, t, v, e) {
  const ks = (list || []).map(k => ({ ...k }));
  const i = ks.findIndex(k => Math.abs(k.t - t) <= KF_EPS);
  if (i >= 0) { ks[i].v = v; if (e) ks[i].e = e; } else ks.push({ t, v, e: e || 'linear' });
  return ks.sort((a, b) => a.t - b.t);
}
export const removeKeyframe = (list, t) => (list || []).filter(k => Math.abs(k.t - t) > KF_EPS);

// 클립 안 시각 [a, b) 를 잘라내고 뒤를 당긴다 (dur = 자르기 전 클립 길이). 남는 쪽의 움직임 모양은 그대로 둔다
//   앞만 잘림(a=0): 남은 첫 점 = 자른 지점의 값 / 뒤만 잘림(b≥dur): 끝에 자른 지점의 값
//   가운데가 잘림: 앞쪽 값에서 뒤쪽 값으로 0.01초 안에 넘어간다 (영상도 그 자리에서 바로 이어지므로)
export function cutKeyframes(clip, a, b, dur) {
  if (!anyKf(clip)) return clip.keyframes;
  const D = b - a, JUMP = 0.01, out = {};
  for (const [prop, ks] of Object.entries(clip.keyframes)) {
    if (!ks.length) continue;
    const va = kfValue(clip, prop, a), vb = kfValue(clip, prop, b);
    const before = ks.filter(k => k.t < a - KF_EPS);
    const after = ks.filter(k => k.t > b + KF_EPS).map(k => ({ ...k, t: k.t - D }));
    const eB = ks.filter(k => k.t <= b).at(-1)?.e || 'linear'; // 뒤쪽 첫 구간의 보간
    let list;
    if (a <= KF_EPS) list = [{ t: 0, v: vb, e: eB }, ...after];
    else if (b >= dur - KF_EPS) list = [...before, { t: a, v: va, e: 'linear' }];
    else list = [...before, { t: a, v: va, e: 'hold' }, { t: a + JUMP, v: vb, e: eB }, ...after.filter(k => k.t > a + JUMP + KF_EPS)];
    out[prop] = list;
  }
  return out;
}
// 분할: 앞 조각은 [0, at], 뒤 조각은 [at, …] 를 0 부터 — 경계에 그 시각의 값을 점으로 남긴다
export function splitKeyframes(clip, at) {
  if (!anyKf(clip)) return [clip.keyframes, clip.keyframes];
  const left = {}, right = {};
  for (const [prop, ks] of Object.entries(clip.keyframes)) {
    if (!ks.length) continue;
    const v = kfValue(clip, prop, at), seg = ks.filter(k => k.t < at).at(-1);
    left[prop] = [...ks.filter(k => k.t < at - KF_EPS), { t: at, v, e: 'linear' }];
    right[prop] = [{ t: 0, v, e: seg?.e || 'linear' }, ...ks.filter(k => k.t > at + KF_EPS).map(k => ({ ...k, t: k.t - at }))];
  }
  return [left, right];
}
export const shiftKeyframes = (kf, dt) => (kf ? Object.fromEntries(Object.entries(kf).map(([p, ks]) => [p, ks.map(k => ({ ...k, t: k.t + dt }))])) : kf);
export const scaleKeyframes = (kf, k) => (kf ? Object.fromEntries(Object.entries(kf).map(([p, ks]) => [p, ks.map(x => ({ ...x, t: x.t * k }))])) : kf);
