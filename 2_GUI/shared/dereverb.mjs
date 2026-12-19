// 울림 제거·음정 — 클립 소리 값. (브라우저·node 공용. 실제 파일 만들기는 ../dereverb.mjs)
// clip.dereverb = 세기 0~1 = 목소리만 뽑은 소리의 비율(나머지는 원본). 0.9 를 쓴다 — 원본 10% 를 남겨 말끝·숨이 뚝 끊기지 않게(잡음 제거와 같은 기준).
//   맥 내장 목소리 분리(고음질 모델)라 울림과 함께 강의장 소음도 빠진다. 강의실 먼 마이크 실측: 말이 끝나고 0.1초 뒤 남은 소리 -4.5 → -16dB.
// clip.pitch = 음정 -12~12 반음 (0 = 그대로, +면 높게). 말 빠르기는 그대로, 목소리 굵기까지 함께 변한다 → 신원을 가릴 때 쓴다.
const av = c => c?.type === 'video' || c?.type === 'audio';
export const PITCH_MAX = 12;
export const dereverbLevel = c => (av(c) && c.dereverb > 0 ? Math.min(1, Math.round(c.dereverb * 100) / 100) : 0);
export const pitchLevel = c => (av(c) && c.pitch ? Math.max(-PITCH_MAX, Math.min(PITCH_MAX, Math.round(c.pitch * 10) / 10)) : 0);
// 재생 속도를 바꿔 음정을 올리고(asetrate) 길이는 atempo 로 되돌린다 (PCM 48kHz 로 맞춘 뒤)
export function ffPitch(semitones) {
  const k = 2 ** (semitones / 12);
  return ['aresample=48000', `asetrate=${Math.round(48000 * k)}`, 'aresample=48000', `atempo=${(48000 / Math.round(48000 * k)).toFixed(6)}`];
}
