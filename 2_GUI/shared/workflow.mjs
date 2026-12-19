// 제작 순서 — 일곱 단계와 단계마다 통과해야 할 확인. 에이전트(CLI)와 화면(GUI)이 같은 함수를 쓴다.
// must 를 못 넘으면 다음 단계로 못 간다. warn 은 알리기만 한다. 수치는 잘 만든 영상 6편을 잰 값이다(1_에이전트_하네스/RULES.md '기준 수치').
import { clipEnd, clipDuration, projectDuration, mainGaps } from './ops.mjs';

export const STAGES = [
  { id: 'import', n: 1, label: '촬영본 넣기', skill: 'stage-1-import', help: '촬영본을 넣고, 이 영상으로 시청자가 할 행동 하나를 정합니다.' },
  { id: 'rough', n: 2, label: '러프컷', skill: 'stage-2-roughcut', help: 'NG와 잡담을 걷어 내고 이야기 순서대로 놓습니다.' },
  { id: 'captions', n: 3, label: '자막', skill: 'stage-3-captions', help: '말에 맞춰 자막을 깝니다.' },
  { id: 'direction', n: 4, label: '연출', skill: 'stage-4-direction', help: '화면 보정, 강조 글씨, 줌, 전환, 엔딩을 넣습니다.' },
  { id: 'sound', n: 5, label: '소리', skill: 'stage-5-sound', help: '목소리를 또렷하게 하고 음량을 맞춥니다.' },
  { id: 'verify', n: 6, label: '검증', skill: 'stage-6-verify', help: '검정 화면, 자막, 음량을 기계로 재서 확인합니다.' },
  { id: 'export', n: 7, label: '내보내기', skill: 'stage-7-export', help: '완성본을 만들고 업로드 안내를 드립니다.' },
];
export const stageIndex = id => STAGES.findIndex(s => s.id === id);
export const nextStage = id => STAGES[stageIndex(id) + 1] || null;
export const isVertical = p => p.canvas.height > p.canvas.width;
export const formatSkill = p => (isVertical(p) ? 'highlight-shorts' : 'format-longform');
export const emptyWorkflow = () => ({ stage: 'import', brief: {}, verify: null, exports: [] });

const tc = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const mainTrack = p => p.tracks.find(t => t.id === 'main');
const captions = p => p.tracks.find(t => t.id === 't_captions')?.clips ?? [];
// 강조 글씨 = 자막이 아닌 글씨
export const emphasisClips = p => p.tracks.filter(t => t.kind === 'text' && t.id !== 't_captions').flatMap(t => t.clips);
const allClips = p => p.tracks.flatMap(t => t.clips);
const oneThingCount = p => new Set(allClips(p).map(c => /^fx_one(\d+)_/.exec(c.id)?.[1]).filter(Boolean)).size;
const oneThingStarts = p => allClips(p).filter(c => /^fx_one\d+_box$/.test(c.id)).map(c => c.start).sort((a, b) => a - b);

// 자막 검사: 겹침, 가운뎃점, 끝 문장부호, 너무 짧음, 너무 김, 너무 빠름
export function captionIssues(p) {
  const list = [...captions(p)].sort((a, b) => a.start - b.start), vert = isVertical(p);
  const out = { overlap: [], dot: [], end: [], short: [], long: [], fast: [] };
  const maxLine = vert ? 17 : 31;
  list.forEach((c, i) => {
    const text = c.text || '', plain = text.replace(/\s/g, ''), at = tc(c.start);
    if (list[i + 1] && clipEnd(c) > list[i + 1].start + 0.005) out.overlap.push(at);
    if (text.includes('·')) out.dot.push(at);
    if (/[.,]$/.test(text.trim())) out.end.push(at);
    if (clipDuration(c) < 0.3) out.short.push(at);
    if (text.split('\n').some(l => [...l].length > maxLine)) out.long.push(at);
    if (plain.length > 8 && plain.length / clipDuration(c) > 10) out.fast.push(at);
  });
  return out;
}

const check = (must, ok, text) => ({ must, ok: !!ok, text });
const some = (a, n = 5) => a.slice(0, n).join(', ') + (a.length > n ? ` 외 ${a.length - n}곳` : '');

export function stageChecks(id, p, wf = emptyWorkflow()) {
  const vert = isVertical(p), main = mainTrack(p)?.clips ?? [], dur = projectDuration(p), caps = captions(p);
  const emph = emphasisClips(p);
  switch (id) {
    case 'import': return [
      check(true, p.media.some(m => m.type === 'video'), '촬영본(영상)이 들어 있다'),
      check(true, wf.brief?.oneThing, '시청자가 할 행동 하나(one thing)가 정해져 있다'),
    ];
    case 'rough': {
      const gaps = mainGaps(p);
      return [
        check(true, main.length > 0, '이야기 순서대로 영상이 놓여 있다'),
        check(true, !gaps.length, gaps.length ? `메인 영상 사이 빈자리 ${gaps.length}곳 없애기` : '메인 영상 사이 빈자리가 없다'),
        ...(vert ? [] : [check(true, wf.brief?.planOk, '사용자가 이야기 순서를 확인했다')]),
        vert ? check(false, dur >= 25 && dur <= 60, `쇼츠 길이 25~60초 (지금 ${Math.round(dur)}초)`)
          : check(false, dur >= 180 && dur <= 720, `본편 길이 3~12분 (지금 ${tc(dur)})`),
      ];
    }
    case 'captions': {
      const q = captionIssues(p);
      return [
        check(true, caps.length > 0, '자막이 깔려 있다'),
        check(true, !allClips(p).some(c => /^cap_/.test(c.id) && !caps.some(k => k.id === c.id)), '자막이 전부 자막 줄 안에 있다'),
        check(true, !q.overlap.length, q.overlap.length ? `겹친 자막 ${some(q.overlap)}` : '겹친 자막이 없다'),
        check(true, !q.dot.length, q.dot.length ? `가운뎃점 쓴 자막 ${some(q.dot)}` : '자막에 가운뎃점이 없다'),
        check(false, !q.end.length, q.end.length ? `끝에 마침표, 쉼표 ${some(q.end)}` : '자막 끝에 마침표, 쉼표가 없다'),
        check(false, !q.short.length, q.short.length ? `0.3초도 안 되는 자막 ${some(q.short)}` : '너무 짧은 자막이 없다'),
        check(false, !q.long.length, q.long.length ? `한 줄이 너무 긴 자막 ${some(q.long)}` : '한 줄 길이가 적당하다'),
        check(false, !q.fast.length, q.fast.length ? `읽기 힘들게 빠른 자막 ${some(q.fast)}` : '읽을 시간이 충분하다'),
      ];
    }
    case 'direction': {
      const hook = emph.some(c => c.start <= 1);
      const dots = emph.filter(c => (c.text || '').includes('·')).map(c => tc(c.start));
      const mins = Math.max(dur, 1) / 60, density = emph.length / mins;
      const common = [
        check(true, hook, '첫 1초 안에 큰 글씨가 뜬다'),
        check(true, !dots.length, dots.length ? `화면 글씨에 가운뎃점 ${some(dots)}` : '화면 글씨에 가운뎃점이 없다'),
      ];
      if (vert) return [...common,
        check(true, allClips(p).some(c => c.id === 'fx_title1'), '위 칸에 제목이 있다'),
        check(true, allClips(p).some(c => c.id === 'fx_longform_cta'), "'풀영상 보러 가기' 안내가 있다"),
      ];
      const starts = oneThingStarts(p), endCard = main.find(c => c.id === 'end_card');
      return [...common,
        check(true, oneThingCount(p) >= 3, `one thing 박스가 앞, 중간, 끝에 있다 (지금 ${oneThingCount(p)}번)`),
        check(false, !starts.length || (starts[0] <= dur * 0.35 && starts.at(-1) >= dur * 0.75), 'one thing 박스가 앞쪽과 끝쪽에 고르게 있다'),
        check(true, endCard && clipEnd(endCard) >= dur - 0.05 && clipDuration(endCard) >= 4.5, '맨 끝에 최종 화면 5초가 있다'),
        check(false, density >= 4 && density <= 13, `강조 글씨 분당 4~13개 (지금 ${density.toFixed(1)}개)`),
      ];
    }
    case 'sound': return [
      ...(vert ? [] : [check(true, mainTrack(p)?.voice, '목소리 보정이 켜져 있다')]),
      check(true, p.audio?.gain != null, '최종 음량이 맞춰져 있다'),
    ];
    case 'verify': return [
      check(true, wf.verify?.ok, wf.verify?.ok ? '검증을 통과했다' : '검증을 아직 통과하지 못했다'),
      check(true, wf.verify?.version === p.version, wf.verify?.version === p.version ? '검증 뒤로 바뀐 편집이 없다' : '검증 뒤에 편집이 바뀌어 다시 검증해야 한다'),
    ];
    case 'export': return [check(true, wf.exports?.some(x => x.version === p.version && !x.error), '지금 편집 그대로 완성본이 나왔다')];
    default: return [];
  }
}
export const canExport = (p, wf) => stageChecks('verify', p, wf).every(c => c.ok);
