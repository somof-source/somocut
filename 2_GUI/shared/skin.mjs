// 피부 보정 — 피부색 부분만 잔결(잡티·모공)과 붉은 트러블 자국을 매끈하게. 눈·눈썹·입술 윤곽·머리카락·옷·배경은 그대로.
// clip.skin = 세기 0~1 (0.5 안팎이 "안 한 것 같은데 깨끗한" 정도). 영상 클립만.
//   1) 매끈한 사본: 밝기(Y)·색차(U·V) 평면마다 양방향 필터(bilateral) — 비슷한 값끼리만 섞으므로 이목구비 윤곽은 남고
//      잔결(밝기)과 붉은 트러블 자국(색차)만 지워진다. 밝기만 하면 여드름 자국의 붉은 기가 그대로 남았다.
//      절반 해상도 yuv420p(색차는 1/4)에서 걸고 되돌린다 (5초 1080p 기준 RGB 전체 해상도 5.5초 → 2.6초, 눈으로 차이 없음).
//   2) 피부 마스크: 색차 U·V 가 피부 범위 안이면 1, 범위 끝 soft 단계에 걸쳐 0 으로. 살짝 흐려 경계를 숨기고 × 세기.
//   3) 원본과 매끈한 사본을 마스크 비율로 섞는다.
// 수치는 이전 영상(흰 벽·형광등·정면/반측면 카메라)으로 맞췄다: 얼굴·목·손이 잡히고 흰 벽·검은 옷·머리카락은 안 잡힌다.
//   베이지 바닥·나무 같은 살색 물건도 잡히지만 비슷한 값끼리만 섞으므로 넓고 밋밋한 면은 거의 안 변한다 (카펫 결은 뭉개질 수 있어 손·바닥 화면엔 안 건다).
// sigmaS·blur 는 클립이 화면에 그려지는 크기의 짧은 변 1080px 기준 픽셀 → 원본 대비 같은 범위가 흐려진다 (줌·PIP 와 무관).
// 미리보기(public/js/gl.js 셰이더)와 내보내기(ffSkin, render.mjs)가 이 SKIN 만 쓴다.
// sigmaS 8·sigmaR 0.08 로 시작했더니 얼굴 음영(코·볼 윤곽)까지 지워져 얼굴이 뿌옇고 납작해 보였다.
// → 넓이 4·차이 0.06 으로 좁혀 작은 잡티·모공만 지우고 음영은 남긴다. 세기는 0.5.
export const SKIN = { sigmaS: 4, sigmaR: 0.06, u: [72, 132], v: [130, 178], soft: 8, blur: 3 };

// 피부 톤 밝게 (clip.skinTone 0~1): 피부색 부분만 중간 밝기를 올리고 붉은·누런 기를 조금 뺀다. 0.5 안팎이 '조명 좋은 곳에서 찍은' 정도.
//   v 하한은 잔결 지우기보다 좁다 — 130 부터 잡으면 카키색 스웨터(v 140)까지 밝아졌다. 얼굴·목은 v 147~154
export const TONE = { gamma: 0.72, u: 0.8, v: 0.82, vMin: 141 };

export const skinOn = c => c?.type === 'video' && (c.skin > 0 || c.skinTone > 0);
export const skinKey = c => ({ skin: c.skin || 0, tone: c.skinTone || 0 });

const f3 = x => (Math.round(x * 1000) / 1000).toString();
const even = x => Math.max(2, Math.round(x / 2) * 2);

// 내보내기: [inL](화면 크기 w×h 로 줄인 영상) → [outL](yuv444p). 세기 = skinKey(clip). 잔결 지우기 → 톤 밝게 순서. tag 는 이 클립만의 라벨 접두어.
export function ffSkin(inL, outL, { skin = 0, tone = 0 }, w, h, tag) {
  const k = Math.min(w, h) / 1080, { sigmaS, sigmaR, u, v, soft, blur } = SKIN;
  const band = ([a, b]) => `lut=y='255*clip((val-${a})/${soft},0,1)*clip((${b}-val)/${soft},0,1)'`;
  const c01 = x => Math.max(0, Math.min(1, x)), K = c01(skin), T = c01(tone);
  // 피부 마스크: 색차 두 평면 → 피부면 흰색 × 세기, 세 평면에 같은 값
  const mask = (src, vb, gain, t) => [
    `[${src}]extractplanes=u+v[${t}u][${t}v]`, `[${t}u]${band(u)}[${t}mu]`, `[${t}v]${band(vb)}[${t}mv]`,
    `[${t}mu][${t}mv]blend=all_mode=multiply,gblur=sigma=${f3(Math.max(0.1, (blur * k) / 2))},lut=y='val*${f3(gain)}',scale=${w}:${h},split=3[${t}m1][${t}m2][${t}m3]`,
    `[${t}m1][${t}m2][${t}m3]mergeplanes=0x001020:yuv444p[${t}m]`];
  return [
    `[${inL}]format=yuv420p,split=4[${tag}a][${tag}b][${tag}c][${tag}d]`,
    `[${tag}a]format=yuv444p[${tag}o]`,
    // 절반 해상도 → Y·U·V 세 평면 모두 양방향 필터(planes=7, 기본값 1 은 첫 평면만) → 원래 크기
    `[${tag}b]scale=${even(w / 2)}:${even(h / 2)},bilateral=sigmaS=${f3(Math.max(0.1, (sigmaS * k) / 2))}:sigmaR=${sigmaR}:planes=7,scale=${w}:${h}:flags=bicubic,format=yuv444p[${tag}s]`,
    // yuv420p 의 U·V 평면은 원래 절반 크기 → 마스크도 절반에서 만들고 키운다
    ...mask(`${tag}c`, v, K, tag),
    `[${tag}o][${tag}s][${tag}m]maskedmerge${T > 0 ? `,split[${tag}p][${tag}q]` : `[${outL}]`}`,
    ...(T > 0 ? [
      `[${tag}q]lutyuv=y='16+219*pow(clip((val-16)/219,0,1),${TONE.gamma})':u='128+(val-128)*${TONE.u}':v='128+(val-128)*${TONE.v}'[${tag}w]`,
      ...mask(`${tag}d`, [TONE.vMin, v[1]], T, `${tag}t`),
      `[${tag}p][${tag}w][${tag}tm]maskedmerge[${outL}]`] : [`[${tag}d]nullsink`]),
  ];
}
