// 인물 뒤로 — 글씨·영상·그림 클립을 사람과 배경 사이로 보낸다 (사람이 그 앞에 선다). clip.behind = true.
// 방법: 그 클립이 보이는 구간의 '그 클립 아래 영상 트랙만 합친 화면'을 렌더해 맥 Vision 인물 분리로 프레임마다 사람 마스크를 만든다
//   (tools/matte.swift, 캐시). 그리기 순서 = 아래 화면 → 이 글씨 → 같은 아래 화면에서 사람만 다시 덮기.
//   화면에 보이는 그대로 오리므로 확대·키프레임·색보정·피부 보정과 어긋나지 않는다.
// 마스크 열쇠 = 그 구간의 영상 트랙 클립 내용 + 구간 + 화면 크기 → 아래 화면이나 글씨 구간을 고치면 새로 만든다.
// 내보내기(render.mjs)·미리보기(preview.js)·마스크 만들기(server.mjs)가 이 파일의 열쇠·구간만 쓴다.
//   마스크 파일: cache/matte_<열쇠>.mp4 (내보내기용 회색) · cache/matte_<열쇠>/f0000.png… (미리보기용 프레임, 알파, 절반 해상도)
import { clipEnd, clipDuration } from './ops.mjs';

export const MATTE_VERSION = 4; // 3: 영상·그림 클립도 (배경 바꾸기), 마스크 화면 = 그 클립보다 아래 트랙 / 4: 다른 배경 클립은 빼고
// 글씨는 사람 뒤 글씨, 영상·그림은 사람 뒤 배경(가상 배경 — 3번: 실리콘밸리·미국 대사에 도시 야경)
export const behindOn = c => !!c?.behind && (c.type === 'text' || c.type === 'video' || c.type === 'image');
export const matteWindow = c => [c.start, c.start + clipDuration(c)];
// 마스크를 뽑을 화면 = 이 클립보다 아래에 있는 영상 트랙만 (글씨·소리 트랙 빼고). 글씨 트랙은 늘 영상 트랙 위라 글씨면 영상 트랙 전부
// 다른 '인물 뒤로' 클립(사람 뒤 배경)은 뺀다 — 배경끼리 크로스페이드로 겹치면 앞 배경이 사람을 가린 화면에서 마스크를 뽑게 된다
export function baseProject(p, c) {
  const at = p.tracks.findIndex(t => t.clips.some(x => x.id === c.id));
  return { ...p, tracks: p.tracks.filter((t, i) => t.kind === 'video' && (c.type === 'text' || i < at)).map(t => ({ ...t, clips: t.clips.filter(x => !behindOn(x)) })) };
}

const r3 = n => Math.round(n * 1000) / 1000;
export function matteKey(p, c) {
  const [a, b] = matteWindow(c);
  const under = baseProject(p, c).tracks.filter(t => !t.hidden).flatMap(t => t.clips.filter(x => x.start < b && clipEnd(x) > a).map(x => [t.id, x]));
  const media = [...new Set(under.map(([, x]) => x.mediaId))].map(id => { const m = p.media.find(m => m.id === id); return m ? [m.id, m.path, m.size] : id; });
  const s = JSON.stringify([MATTE_VERSION, r3(a), r3(b), p.canvas, under, media]);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 16777619) >>> 0; h2 = Math.imul(h2 ^ ch, 2246822519) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}
