// 색보정 수학 — 미리보기(WebGL)와 내보내기(ffmpeg)가 이 한 파일의 계산을 똑같이 쓴다.
// 파이프라인: rgb' = clamp(M · rgb)  →  v = ((v·E)^G − 0.5)·C + 0.5 + B  →  v = (v − K)/(1 − K)  →  clamp
// G(중간 밝기) = 검정·흰색은 그대로 두고 중간 톤만 올리고 내린다 — 흰 벽은 날리지 않고 어두운 얼굴만 살릴 때 (0 이면 G = 1, 예전과 같은 결과)
// K(검정 깊이) = 검은 점 이동. +면 어두운 곳만 더 검게(중간 밝기를 올려 뿌옇게 뜬 검정을 되돌릴 때), −면 검정을 띄운다(페이드).
//   흰색(1)은 그대로, 중간·밝은 톤은 거의 안 움직인다 — 대비(C)는 0.5 기준이라 얼굴 밝기까지 같이 바뀌어 이 역할을 못 한다.
// M = 색온도/틴트 게인 × 색조 회전 × 채도

export const COLOR_KEYS = ['exposure', 'midtone', 'blacks', 'brightness', 'contrast', 'saturation', 'temperature', 'tint', 'hue'];

export const COLOR_SPEC = {
  exposure:    { label: '노출',   min: -100, max: 100 },
  midtone:     { label: '중간 밝기', min: -100, max: 100 },
  blacks:      { label: '검정 깊이', min: -100, max: 100 },
  brightness:  { label: '밝기',   min: -100, max: 100 },
  contrast:    { label: '대비',   min: -100, max: 100 },
  saturation:  { label: '채도',   min: -100, max: 100 },
  temperature: { label: '색온도', min: -100, max: 100 },
  tint:        { label: '색조(틴트)', min: -100, max: 100 },
  hue:         { label: '색상 회전', min: -180, max: 180 },
};

export const DEFAULT_COLOR = Object.freeze(Object.fromEntries(COLOR_KEYS.map(k => [k, 0])));

export const PRESETS = {
  none:      { label: '원본',     color: {} },
  warm:      { label: '따뜻하게', color: { temperature: 35, saturation: 10, contrast: 5 } },
  cool:      { label: '차갑게',   color: { temperature: -35, tint: -5, saturation: 5 } },
  cinematic: { label: '시네마틱', color: { contrast: 22, saturation: -18, temperature: -12, exposure: -6, tint: 6 } },
  vivid:     { label: '선명하게', color: { saturation: 40, contrast: 15 } },
  vintage:   { label: '빈티지',   color: { temperature: 28, saturation: -32, contrast: -15, brightness: 6, tint: 8 } },
  fade:      { label: '페이드',   color: { contrast: -32, brightness: 10, saturation: -20 } },
  mono:      { label: '흑백',     color: { saturation: -100, contrast: 15 } },
  noir:      { label: '누아르',   color: { saturation: -100, contrast: 45, exposure: -12 } },
  teal:      { label: '청록',     color: { temperature: -20, tint: -12, hue: -8, contrast: 12 } },
  golden:    { label: '골든아워', color: { temperature: 50, tint: 10, exposure: 8, saturation: 12 } },
};

export function normalizeColor(c = {}) {
  const out = {};
  for (const k of COLOR_KEYS) {
    const { min, max } = COLOR_SPEC[k];
    const v = Number(c[k] ?? 0);
    out[k] = Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : 0;
  }
  return out;
}

export function isNeutral(c) {
  const n = normalizeColor(c);
  return COLOR_KEYS.every(k => n[k] === 0);
}

const LR = 0.213, LG = 0.715, LB = 0.072;

function mul(a, b) {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++)
      for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
}

// 반환: { matrix: 행 우선 3x3, E, C, B, G }
export function colorParams(color) {
  const c = normalizeColor(color);
  const s = 1 + c.saturation / 100;
  const sat = [
    LR * (1 - s) + s, LG * (1 - s),     LB * (1 - s),
    LR * (1 - s),     LG * (1 - s) + s, LB * (1 - s),
    LR * (1 - s),     LG * (1 - s),     LB * (1 - s) + s,
  ];
  const a = (c.hue * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const hue = [
    LR + cos * (1 - LR) - sin * LR,  LG - cos * LG - sin * LG,        LB - cos * LB + sin * (1 - LB),
    LR - cos * LR + sin * 0.143,     LG + cos * (1 - LG) + sin * 0.14, LB - cos * LB - sin * 0.283,
    LR - cos * LR - sin * (1 - LR),  LG - cos * LG + sin * LG,        LB + cos * (1 - LB) + sin * LB,
  ];
  const t = c.temperature / 100, tn = c.tint / 100;
  const gain = [
    1 + 0.25 * t + 0.05 * tn, 0, 0,
    0, 1 - 0.18 * tn, 0,
    0, 0, 1 - 0.25 * t + 0.05 * tn,
  ];
  return {
    matrix: mul(gain, mul(hue, sat)),
    E: Math.pow(2, (c.exposure / 100) * 1.5),
    C: 1 + c.contrast / 100,
    B: (c.brightness / 100) * 0.3,
    G: Math.pow(2, -c.midtone / 100), // +100 → 감마 0.5 (중간 톤 크게 올림)
    K: (c.blacks / 100) * 0.15,       // +100 → 0.15(38/255) 이하가 검정이 됨
  };
}

// ffmpeg 필터 체인 문자열 (입력은 rgba 여야 함). 중립이면 ''.
export function ffmpegColorFilter(color) {
  if (isNeutral(color)) return '';
  const { matrix: m, E, C, B, G, K } = colorParams(color);
  const f = x => x.toFixed(6);
  const mixer = `colorchannelmixer=rr=${f(m[0])}:rg=${f(m[1])}:rb=${f(m[2])}:gr=${f(m[3])}:gg=${f(m[4])}:gb=${f(m[5])}:br=${f(m[6])}:bg=${f(m[7])}:bb=${f(m[8])}`;
  const expr = `'clip(((pow((val/maxval)*${f(E)},${f(G)})-0.5)*${f(C)}+0.5+${f(B)}-${f(K)})/${f(1 - K)},0,1)*maxval'`;
  return `${mixer},lutrgb=r=${expr}:g=${expr}:b=${expr}`;
}
