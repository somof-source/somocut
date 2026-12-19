#!/usr/bin/env node
// 검증 — 사람 눈과 귀로 하던 마지막 확인을 재서 판정한다. 통과해야 내보낼 수 있다.
//   ① 단계별 확인 전부 ② 컷 경계 검정 프레임 ③ 음량 ④ 자막 받아쓰기 대조 ⑤ 사람이 읽을 대사 줄글 ⑥ 한눈에 보는 프레임 시트
// 옵션: --fast = ④ 받아쓰기 대조 생략
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { api, run, lumaStats, ensureTextCache, opt, has, tc, HERE } from './lib.mjs';
import { clipEnd, clipDuration, projectDuration } from '../../2_GUI/shared/ops.mjs';
import { STAGES, stageChecks, isVertical } from '../../2_GUI/shared/workflow.mjs';
import { allFontNames } from '../../2_GUI/userfonts.mjs';

const argv = process.argv.slice(2), NAME = opt(argv, 'project');
if (!NAME) throw new Error('--project 필요');
await ensureTextCache(NAME);
const { project, missingMedia } = await api(NAME, 'GET', '/api/project');
const { projectDir } = await api(NAME, 'GET', '/api/info');
const { workflow } = await api(NAME, 'GET', '/api/workflow');
const dir = path.join(projectDir, '검증'); fs.mkdirSync(dir, { recursive: true });
const fails = [], warns = [];
const dur = projectDuration(project), fps = project.canvas.fps, main = project.tracks.find(t => t.id === 'main').clips;

// ① 앞 단계 확인
for (const s of STAGES.filter(s => !['verify', 'export'].includes(s.id))) for (const c of stageChecks(s.id, project, workflow)) if (!c.ok) (c.must ? fails : warns).push(`[${s.label}] ${c.text}`);
if (missingMedia?.length) fails.push(`원본 파일을 못 찾는 소재 ${missingMedia.length}개`);
// 없는 글꼴은 오류 없이 기본 글꼴로 바뀌어 나간다. 눈으로 놓치기 쉬워 여기서 막는다
const fontNames = allFontNames(), lostFonts = [...new Set(project.tracks.filter(t => t.kind === 'text').flatMap(t => t.clips).map(c => c.style?.font).filter(f => f && !fontNames.has(f)))];
if (lostFonts.length) fails.push(`없는 글꼴로 적힌 글씨: ${lostFonts.join(', ')}. 글꼴 파일을 '내 영상/내 글꼴'에 다시 넣거나, 글꼴을 바꾼 뒤 'fonts --apply' 를 돌리세요`);

// ② 컷 경계 검정 프레임 (빨리 돌리려고 3개씩 동시에)
const snap = async t => { const { path: f } = await api(NAME, 'POST', '/api/snapshot', { t: Math.max(0, Math.min(dur - 1 / fps, t)) }); return f; };
const isBlackClip = c => { const m = project.media.find(x => x.id === c.mediaId); return c.id === 'end_card' || /black/i.test(m?.name || '') || /^(whip|fade)/.test(c.inEffect || '') && c.fadeIn > 0; };
const bounds = main.filter((c, i) => i > 0 && !isBlackClip(c) && !isBlackClip(main[i - 1]));
let black = [];
for (let i = 0; i < bounds.length; i += 3) {
  await Promise.all(bounds.slice(i, i + 3).map(async c => {
    for (const t of [c.start - 1 / fps, c.start + 1 / fps]) {
      const f = await snap(t), s = await lumaStats(f); fs.rmSync(f, { force: true });
      if (s.p50 < 0.02 && s.p99 < 0.1) { black.push(tc(c.start)); break; }
    }
  }));
}
if (black.length) fails.push(`컷 경계 검정 프레임: ${[...new Set(black)].sort().join(', ')}`);
console.error(`  컷 경계 ${bounds.length}곳 확인`);

// ③ 음량
const lo = await api(NAME, 'POST', '/api/audio/loudness', { author: 'agent' });
const I = lo.after?.I ?? lo.before?.I;
if (!(I >= -15.5 && I <= -12.5)) fails.push(`완성본 음량 ${I} LUFS (기준 -14 ±1.5). 'node cli.mjs sound' 를 다시 돌리세요`);
console.error(`  음량 ${I} LUFS`);

// ④ 자막 대조: 자막이 떠 있는 동안 그 말을 하는지
if (!has(argv, 'fast')) {
  const out = path.join(dir, '자막대조.json');
  await new Promise(res => { const p = spawn(process.execPath, [path.join(HERE, 'autocaption.mjs'), 'verify', '--project', NAME, '--out', out, '--min', '0.6', ...(workflow.brief?.farMic ? ['--far'] : [])], { stdio: ['ignore', 'ignore', 'inherit'] }); p.on('close', res); });
  if (fs.existsSync(out)) {
    const rows = JSON.parse(fs.readFileSync(out, 'utf8'));
    const bad = rows.filter(r => !r.ok); // 앞뒤 문맥까지 다시 들어도 안 맞는 줄만 (autocaption contextCheck)
    if (bad.length > rows.length * 0.2) fails.push(`자막과 말이 안 맞는 곳이 많습니다 ${bad.length}/${rows.length}. 싱크를 다시 맞추세요`);
    else if (bad.length) warns.push(`자막과 말이 다른 곳 ${bad.length}/${rows.length} (대부분 표기 차이. ${out} 확인)`);
    console.error(`  자막 대조 ${rows.length}줄, 다른 곳 ${bad.length}`);
  }
}

if (has(argv, 'fast') && !isVertical(project)) warns.push('자막 대조를 건너뛰었습니다. 마지막 확인은 --fast 없이 돌리세요');

// 화면 변화 간격 (컷, 연출, 키프레임). 잘 만든 롱폼도 8초 넘는 곳이 영상당 5~18곳이다
{
  const ev = new Set([0, dur]);
  for (const t of project.tracks.filter(t => t.kind !== 'audio' && t.id !== 't_captions')) for (const c of t.clips) { ev.add(c.start); ev.add(clipEnd(c)); for (const k of Object.values(c.keyframes || {})) for (const x of k) ev.add(c.start + x.t); }
  const es = [...ev].sort((a, b) => a - b), long = [];
  for (let i = 1; i < es.length; i++) if (es[i] - es[i - 1] > 8) long.push([es[i - 1], es[i] - es[i - 1]]);
  const limit = Math.max(3, Math.ceil(dur / 60 * 2));
  if (long.length > limit) warns.push(`화면이 8초 넘게 그대로인 곳 ${long.length}곳: ${long.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t, d]) => `${tc(t)}(${Math.round(d)}초)`).join(', ')}`);
}

// ⑤ 대사 줄글: 잘라 낸 뒤 끊긴 문장이 있는지 에이전트가 읽는다
const caps = (project.tracks.find(t => t.id === 't_captions')?.clips ?? []).slice().sort((a, b) => a.start - b.start);
const flow = path.join(dir, '대사_줄글.txt');
fs.writeFileSync(flow, caps.map(c => `[${tc(c.start)}] ${c.text.replace(/\n/g, ' ')}`).join('\n'));

// ⑥ 프레임 시트: 24칸 + 강조 글씨 많은 처음 30초 6칸
const marks = project.tracks.flatMap(t => t.clips).filter(c => /^(fx_one\d+_box|fx_logo|fx_card|fx_cta1|fx_title1|fx_longform_cta)/.test(c.id) && !/_dim$/.test(c.id)).map(c => c.start + 0.7).filter(t => t < dur);
const shots = [...new Set([...[...Array(6).keys()].map(i => 0.5 + i * 5).filter(t => t < dur), ...[...Array(18).keys()].map(i => dur * (i + 1) / 19), ...marks])].sort((a, b) => a - b).slice(0, 48);
const tmp = path.join(dir, '.tmp'); fs.mkdirSync(tmp, { recursive: true });
for (let i = 0; i < shots.length; i += 3) await Promise.all(shots.slice(i, i + 3).map(async (t, k) => fs.renameSync(await snap(t), path.join(tmp, `${String(i + k).padStart(3, '0')}.png`))));
const sheet = path.join(dir, '프레임시트.png'), vert = isVertical(project);
await run('ffmpeg', ['-y', '-v', 'error', '-framerate', '1', '-i', path.join(tmp, '%03d.png'), '-vf', `scale=${vert ? 240 : 400}:-2,tile=${vert ? 8 : 6}x${Math.ceil(shots.length / (vert ? 8 : 6))}:padding=4`, '-frames:v', '1', sheet]);
fs.rmSync(tmp, { recursive: true, force: true });

const ok = !fails.length;
await api(NAME, 'POST', '/api/workflow', { verify: { ok, version: project.version, at: Date.now(), fails, warns } });
console.log(ok ? '✓ 검증 통과' : `✗ 검증 실패 ${fails.length}건`);
for (const f of fails) console.log(`  ✗ ${f}`);
for (const w of warns) console.log(`  △ ${w}`);
console.log(`\n눈으로 확인: ${sheet}\n끊긴 문장 확인: ${flow}`);
process.exit(ok ? 0 : 1);
