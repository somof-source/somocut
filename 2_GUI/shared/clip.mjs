// 클립 시간 계산 — 타임라인 시간 ↔ 원본 시간 변환은 반드시 이 파일의 함수로만 한다.
// (리듀서·미리보기·소리·타임라인·내보내기가 각자 `out - in` 을 계산하면 배속이 한 곳에서만 빠져도 싱크가 어긋난다)
// in/out 은 원본 초, start/길이는 타임라인 초. speed 1.15 = 원본 1.15초가 타임라인 1초에 재생된다.
import { denoiseLevel, ffDenoise } from './denoise.mjs';
import { dereverbLevel, pitchLevel, ffPitch } from './dereverb.mjs';

export const SPEED_MIN = 0.25, SPEED_MAX = 4;

export const hasSpeed = c => c.type === 'video' || c.type === 'audio';
export const clipSpeed = c => (hasSpeed(c) && c.speed > 0 ? c.speed : 1);
export const clipDuration = c => (c.type === 'text' ? c.duration : (c.out - c.in) / clipSpeed(c));
export const clipEnd = c => c.start + clipDuration(c);
// 클립 안 타임라인 위치(초, 클립 시작 기준) → 원본 시각
export const sourceAt = (c, local) => (c.in ?? 0) + local * clipSpeed(c);

// 소리 배속 (음정 유지) — ffmpeg atempo 는 한 번에 0.5~2배만 되므로 나눠서 건다. 내보내기·미리보기 사본 공용
export function atempoChain(sp) {
  const out = [];
  while (sp > 2 + 1e-9) { out.push('atempo=2'); sp /= 2; }
  while (sp < 0.5 - 1e-9) { out.push('atempo=0.5'); sp /= 0.5; }
  if (Math.abs(sp - 1) > 1e-6) out.push(`atempo=${sp.toFixed(6)}`);
  return out;
}
// 소리 처리 열쇠 = 배속 + 잡음 제거 + 울림 제거 + 음정. 미리보기 사본 이름·버퍼·내보내기 체인이 모두 이 열쇠 하나로 정해진다
// (한쪽에만 새 처리를 넣으면 미리보기와 결과 소리가 달라진다 → 새 소리 처리는 여기와 audioChain 에만 더한다)
export const audioVariant = c => ({ sp: clipSpeed(c), dn: denoiseLevel(c), rv: dereverbLevel(c), pt: pitchLevel(c) });
const plainSp = sp => Math.abs(sp - 1) < 1e-6;
// 미리보기용 소리 사본 이름: <id>.audio.m4a → <id>.audio_x1.15_dn0.9.m4a (배속 1·잡음 제거 0 이면 원래 이름)
export const audioAssetKind = (kind, { sp = 1, dn = 0, rv = 0, pt = 0 } = {}) =>
  kind.replace(/^audio\./, `audio${plainSp(sp) ? '' : `_x${+sp.toFixed(4)}`}${dn > 0 ? `_dn${+dn.toFixed(2)}` : ''}${rv > 0 ? `_rv${+rv.toFixed(2)}` : ''}${pt ? `_pt${+pt.toFixed(1)}` : ''}.`);
// 사본 이름 → 열쇠 (server.mjs 가 요청받은 사본을 만들 때)
export function parseAudioAsset(name) {
  const m = name.match(/^([\w-]+)\.audio(?:_x([\d.]+))?(?:_dn([\d.]+))?(?:_rv([\d.]+))?(?:_pt(-?[\d.]+))?\.(m4a|webm|pcm)$/);
  if (!m || m.slice(2, 6).every(x => x == null)) return null;
  const n = (x, def) => (x != null ? Number(x) : def);
  return { id: m[1], sp: n(m[2], 1), dn: n(m[3], 0), rv: n(m[4], 0), pt: n(m[5], 0), ext: m[6] };
}
// 소리 처리 체인: 잡음 제거(원래 속도의 말소리에서) → 음정 → 배속(음정 유지). 울림 제거(rv)는 필터가 아니라 입력 파일을 바꾼다(../dereverb.mjs). model = RNNoise 모델 파일 경로 (node 쪽에서만 앎)
export const audioChain = ({ sp = 1, dn = 0, pt = 0 }, model) => [...(dn > 0 ? [ffDenoise(dn, model)] : []), ...(pt ? ffPitch(pt) : []), ...atempoChain(sp)];
