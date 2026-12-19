#!/usr/bin/env node
// 하이라이트 쇼츠 — 완성한 롱폼 한 편에서 쇼츠를 뽑는다.
//   candidates --from <롱폼>            롱폼 대사를 문장 시각과 함께 적어 highlights/대사.md 로
//   make --from <롱폼> --name <쇼츠> --plan <plan.json> [--reset]
//     plan = { "title": ["첫 줄", "둘째 줄"], "segments": [{ "from": 12.3, "to": 19.8, "note": "후킹" , "speed": 2 }, ...], "keep": "auto" | ["fx_t_abc", ...], "ctaText": "👇 풀영상 보러 가기" }
//     화면 = 롱폼 완성 화면(자막 뺌)을 가운데 띠에, 위 제목, 아래 자막, 끝에 풀영상 안내. 전체 1.1배속, 쉼은 0.08초까지 줄인다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { api, opt, has, tc, r3, HERE, ensureTextCache } from './lib.mjs';
import { Plan, cliOptions, COLORS } from './fx.mjs';
import { bake, bandTransform, shortsChrome, emphasisHides } from './shorts.mjs';
import { CAPTION_STYLES_BAND } from './captionstyle.mjs';
import { clipEnd, clipDuration, projectDuration } from '../../2_GUI/shared/ops.mjs';

const argv = process.argv.slice(2), cmd = argv[0], FROM = opt(argv, 'from'), NAME = opt(argv, 'name');
if (!FROM) throw new Error('--from <롱폼 프로젝트> 필요');

async function candidates() {
  const { project } = await api(FROM, 'GET', '/api/project');
  const { projectDir } = await api(FROM, 'GET', '/api/info');
  const caps = (project.tracks.find(t => t.id === 't_captions')?.clips ?? []).slice().sort((a, b) => a.start - b.start);
  const emph = project.tracks.filter(t => t.kind === 'text' && t.id !== 't_captions').flatMap(t => t.clips);
  const lines = [`# ${FROM} 대사 (시각은 롱폼 타임라인 초)`, '', '★ = 그 순간 큰 글씨가 뜸(핵심 대목일 가능성이 큼)', ''];
  for (const c of caps) {
    const e = emph.find(x => x.start < clipEnd(c) && clipEnd(x) > c.start && x.id.startsWith('fx_t_'));
    lines.push(`[${c.start.toFixed(2)}–${clipEnd(c).toFixed(2)}] ${e ? `★(${(e.text || '').replace(/\n/g, ' ').slice(0, 16)}) ` : ''}${c.text.replace(/\n/g, ' ')}`);
  }
  const dir = path.join(projectDir, 'highlights'); fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, '대사.md'); fs.writeFileSync(f, lines.join('\n'));
  console.log(`✓ ${f}  (자막 ${caps.length}줄, 길이 ${tc(projectDuration(project))})`);
}

// 강조 자동 고르기: 고른 구간 안의 답·숫자 글씨(강조색이 들어간 것)만, 약 10초에 하나. 엔딩 CTA 는 따로 고르지 않는다(쇼츠 끝은 풀영상 안내)
function autoKeep(project, segs) {
  const texts = project.tracks.filter(t => t.kind === 'text' && t.id !== 't_captions').flatMap(t => t.clips);
  const accent = c => (c.style?.strokeWidth ?? 0) >= 8 || c.style?.color === COLORS.leaf || (c.style?.mark?.color && /\[[^\]]+\]/.test(c.text || ''));
  const neon = texts.filter(c => /^fx_t_/.test(c.id) && accent(c) && segs.some(s => c.start >= s.from && c.start < s.to)).sort((a, b) => a.start - b.start);
  const keep = []; let last = -Infinity, acc = 0;
  for (const c of neon) { acc = segs.filter(s => s.from < c.start).reduce((n, s) => n + Math.min(s.to, c.start) - s.from, 0); if (acc - last >= 10) { keep.push(c.id); last = acc; } }
  return keep;
}
// 띠 자막은 한 줄 17자 안쪽. 넘으면 가운데 가까운 띄어쓰기에서 나눈다
function breakLine(text, max = 17) {
  const one = text.replace(/\n/g, ' ');
  if ([...one].length <= max) return one;
  const mid = one.length / 2; let best = -1;
  for (let i = 0; i < one.length; i++) if (one[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? one : `${one.slice(0, best)}\n${one.slice(best + 1)}`;
}

async function make() {
  if (!NAME) throw new Error('--name <쇼츠 프로젝트> 필요');
  const plan = JSON.parse(fs.readFileSync(opt(argv, 'plan'), 'utf8'));
  if (!plan.title?.length) throw new Error('plan.title 이 필요합니다 (보는 사람이 얻는 것으로)');
  if (!plan.segments?.length) throw new Error('plan.segments 가 필요합니다');
  const segs = plan.segments.map(s => ({ ...s, from: Number(s.from), to: Number(s.to) }));
  const { project: lf } = await api(FROM, 'GET', '/api/project');
  await ensureTextCache(FROM);
  const { projects } = await api(null, 'GET', '/api/projects');
  if (projects.some(p => p.name === NAME) && !has(argv, 'reset')) throw new Error(`이미 있는 프로젝트: ${NAME} (다시 만들려면 --reset)`);
  if (!projects.some(p => p.name === NAME)) await api(null, 'POST', '/api/projects', { name: NAME });
  const { projectDir } = await api(NAME, 'GET', '/api/info');
  const stamp = Date.now().toString(36);
  const out = path.join(projectDir, 'media', `${FROM}_하이라이트_${stamp}.mp4`);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const keep = plan.keep && plan.keep !== 'auto' ? plan.keep : autoKeep(lf, segs);
  console.error(`▶ 구간 ${segs.length}개 굽는 중 (남길 강조 ${keep.length}개)…`);
  const { snap } = await bake({ from: FROM, out, keep, ranges: segs.map(s => [s.from, s.to]) });
  const m = await api(NAME, 'POST', '/api/import-path', { path: out, author: 'agent' });
  const { project: cur } = await api(NAME, 'GET', '/api/project');
  const CANVAS = { width: 1080, height: 1920 }, tf = bandTransform(m, CANVAS);
  const ops = [{ op: 'setCanvas', width: 1080, height: 1920, fps: lf.canvas.fps, background: '#000000' }];
  const mainNow = cur.tracks.find(t => t.id === 'main').clips, all = cur.tracks.flatMap(t => t.clips).filter(c => c.mediaId !== m.id);
  if (all.length) ops.push({ op: 'delete', ids: all.map(c => c.id) });
  // 구간마다 메인 클립 하나 (사람이 이어서 고칠 수 있게 나눠 둔다)
  let t = 0; const placed = [];
  for (const [i, s] of segs.entries()) { const len = s.to - s.from, id = `seg_${i + 1}`; ops.push({ op: 'addClip', id, mediaId: m.id, trackId: 'main', start: r3(t), in: r3(t), out: r3(t + len) }, { op: 'update', id, set: { transform: tf } }); placed.push({ id, a: t, b: t + len, s }); t += len; }
  // 자막: 롱폼 자막을 잘라 낸 뒤 시각 그대로 옮긴다 (다시 받아쓰지 않는다)
  const band = CAPTION_STYLES_BAND;
  const caps = (snap.tracks.find(x => x.id === 't_captions')?.clips ?? []).filter(c => c.duration >= 0.2).sort((a, b) => a.start - b.start);
  if (!cur.tracks.some(x => x.id === 't_captions')) ops.push({ op: 'addTrack', kind: 'text', id: 't_captions' });
  // 겹치면 편집기가 다른 트랙으로 튕겨 자막 두 개가 같이 보인다. 다음 자막 시작 앞에서 끊는다(내림)
  caps.forEach((c, i) => {
    const id = `cap_${i + 1}`, end = Math.min(c.start + c.duration, caps[i + 1]?.start ?? Infinity), start = r3(c.start);
    ops.push({ op: 'addText', id, trackId: 't_captions', text: breakLine(c.text), start, duration: Math.floor((end - start) * 1000) / 1000, style: band.style });
  });
  await api(NAME, 'POST', '/api/ops', { ops, author: 'agent', note: `하이라이트 구간 ${segs.length}개 + 자막 ${caps.length}개` });
  // 쉼 줄이기
  await new Promise((res, rej) => { const p = spawn(process.execPath, [path.join(HERE, 'rough.mjs'), 'jumpcut', '--project', NAME, '--all', '--protect', JSON.stringify(placed.filter(x => x.s.speed && x.s.speed !== 1).map(x => [x.a, x.b]))], { stdio: 'inherit' }); p.on('close', c => (c ? rej(new Error('쉼 줄이기 실패')) : res())); });
  // 말 없는 '와' 구간 배속 + 전체 1.1배속
  const fast = placed.filter(x => x.s.speed && x.s.speed !== 1);
  if (fast.length) { const { project: q } = await api(NAME, 'GET', '/api/project'); const ops2 = []; for (const x of fast.reverse()) { const c = q.tracks.find(k => k.id === 'main').clips.find(k => k.id === x.id); if (c) ops2.push({ op: 'retimeRange', start: c.start, end: clipEnd(c), speed: x.s.speed }); } if (ops2.length) await api(NAME, 'POST', '/api/ops', { ops: ops2, author: 'agent', note: '말 없는 구간 빠르게' }); }
  await api(NAME, 'POST', '/api/ops', { ops: [{ op: 'retime', speed: plan.speed || 1.1 }], author: 'agent', note: '전체 1.1배속' });
  // 제목 + 풀영상 안내
  const { project: q } = await api(NAME, 'GET', '/api/project');
  const P = new Plan(NAME, q, projectDir, { ...cliOptions(), reset: true });
  const end = Math.max(...P.main.map(clipEnd));
  await shortsChrome(P, { title: plan.title, ctaAt: plan.ctaAt ?? Math.max(0, end - 4), ctaText: plan.ctaText });
  await P.apply('쇼츠 제목, 풀영상 안내');
  await api(NAME, 'POST', '/api/workflow', { brief: { oneThing: '풀영상으로 데려가기', from: FROM, mediaRoles: {} }, go: 'verify' });
  const { project: done } = await api(NAME, 'GET', '/api/project');
  console.log(`✓ 쇼츠 "${NAME}" ${projectDuration(done).toFixed(1)}초, 자막 ${caps.length}개, 남긴 강조 ${keep.length}개. 다음: node cli.mjs --project ${NAME} verify`);
}
await ({ candidates, make }[cmd] || (() => { throw new Error('사용: highlights.mjs candidates|make'); }))();
