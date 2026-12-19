// 잡음 제거 — 말소리는 두고 배경 잡음(바람·팬·웅웅거림·히스)을 줄인다.
// ffmpeg arnndn(RNNoise 신경망) + 공개 모델 vendor/rnnoise/sh.rnnn ("녹음 잡음 위의 말소리"용).
// clip.denoise = 세기 0~1 = 처리한 소리의 비율(나머지는 원본). 0.9 를 쓴다 — 원본 10% 를 남겨 숨소리·말끝이 뚝 끊기지 않게.
//   이전 영상 화면 녹화(맥 내장 마이크, 저음 웅웅거림 -52dBFS): 1.0 → 말 없는 곳 -51.5 → -72dB, 말소리 대역별 변화 0.2dB 이내.
//   afftdn(스펙트럼 차감)은 잡음 바닥이 기본 기준(-50dB)보다 낮아 효과가 없었고, 저음 잡음은 목소리 대역과 겹쳐 EQ 로는 못 뺀다.
// 미리보기 소리 사본(server.mjs)과 내보내기(render.mjs)는 shared/clip.mjs 의 audioChain 하나로 같은 소리를 만든다.
export const denoiseLevel = c => ((c?.type === 'video' || c?.type === 'audio') && c.denoise > 0 ? Math.min(1, Math.round(c.denoise * 100) / 100) : 0);
export const ffDenoise = (level, model) => `arnndn=m='${model}':mix=${level}`;
