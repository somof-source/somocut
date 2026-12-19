// 연출 대본(tools/fx.mjs Plan)의 보호 기록 — 대본이 만든 연출 클립마다 지문을 fx/manifest.json 에 적어 두고,
// 지문이 달라진 클립은 '사용자가 손으로 고친 것'으로 보고 대본을 다시 돌려도 덮어쓰지 않는다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// 지문: 시작 시각은 빼고(구간 잘라내기로 당겨져도 '사용자가 고친 것'으로 보지 않게) 나머지 전부
export const fingerprint = c => { const { start, ...rest } = c; return crypto.createHash('sha1').update(JSON.stringify(rest)).digest('hex').slice(0, 16); };
export const manifestFile = projectDir => path.join(projectDir, 'fx', 'manifest.json');

// 에이전트 편집(도구·cli·되돌리기)이 대본 소유 클립을 바꾸면 지문을 따라 갱신한다 — 보호는 사용자 손 편집에만 건다.
//   예전엔 도구 편집 뒤 'fx.mjs adopt' 를 기억해서 돌려야 했고, 빠뜨리면
//   다음 대본 실행이 그 클립을 사용자 편집으로 굳혀 버렸다 → 서버의 편집 통로(commit)가 자동으로 하게 바꿈.
//   편집 직전에 이미 지문이 달랐던 클립(= 사용자가 고친 것)은 건드리지 않아서 손 편집과 섞여도 안전하다.
export function adoptAgentEdit(projectDir, before, after) {
  const file = manifestFile(projectDir);
  if (!fs.existsSync(file)) return 0;
  const man = JSON.parse(fs.readFileSync(file, 'utf8'));
  const prev = new Map(before.tracks.flatMap(t => t.clips).map(c => [c.id, c]));
  let n = 0;
  for (const c of after.tracks.flatMap(t => t.clips)) {
    const e = man.clips?.[c.id], p = prev.get(c.id);
    if (!e || e.user || !p || fingerprint(p) !== e.hash) continue;
    const h = fingerprint(c);
    if (h !== e.hash) { e.hash = h; n++; }
  }
  if (n) fs.writeFileSync(file, JSON.stringify(man, null, 1));
  return n;
}
