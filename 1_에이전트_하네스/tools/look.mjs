#!/usr/bin/env node
// 화면 보정 자동 — 감으로 정하던 색을 재서 정한다. 카메라 소재마다 얼굴 밝기·벽 날림·검정 들뜸을 재며 값을 맞춘다.
// 목표치는 잘 만든 영상 2편의 얼굴·벽·검정을 잰 값이다(RULES.md '기준 수치'). 화면 녹화는 건드리지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import { api, run, swiftTool, lumaStats, opt, has, nfc, r3 } from './lib.mjs';
import { clipDuration } from '../../2_GUI/shared/ops.mjs';

const argv = process.argv.slice(2), NAME = opt(argv, 'project');
if (!NAME) throw new Error('--project 필요');
// 목표: 벽이 날아가기 직전까지만 얼굴을 올린다. 같은 촬영본에 사람이 잡은 값은 얼굴 0.38→0.48, 날림 1.1%, 어두운 곳 0.06 이었다(노출 -4, 중간 밝기 50).
export const TARGET = { face: Number(process.env.SOMO_FACE || 0.5), band: 0.025, clip: 0.012, black: 0.09 };
const SEED = { exposure: 0, midtone: 30, contrast: 20, saturation: 22, temperature: 5, blacks: 0 };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

async function faceRect(file) {
  const { out } = await run(await swiftTool('faces'), ['detect', file]);
  const j = JSON.parse(out.toString().trim().split('\n')[0] || '{}');
  const f = (j.faces || []).map(x => x.box || x).sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
  if (!f) return null;
  // 얼굴 가운데 60% 만 잰다(머리카락, 배경 제외)
  return { x: f.x + f.w * 0.2, y: f.y + f.h * 0.2, w: f.w * 0.6, h: f.h * 0.6 };
}
async function measure(t) {
  const { path: file } = await api(NAME, 'POST', '/api/snapshot', { t });
  const all = await lumaStats(file); const rect = await faceRect(file);
  const face = rect ? (await lumaStats(file, rect)).mean : null;
  fs.rmSync(file, { force: true });
  return { ...all, face };
}
const report = m => `얼굴 ${m.face == null ? '-' : m.face.toFixed(3)} · 밝은 곳 ${m.p99.toFixed(3)} (날림 ${(m.clip * 100).toFixed(1)}%) · 어두운 곳 ${m.p01.toFixed(3)}`;

const { project } = await api(NAME, 'GET', '/api/project');
const wf = (await api(NAME, 'GET', '/api/workflow')).workflow;
const roles = wf.brief?.mediaRoles || {};
const main = project.tracks.find(t => t.id === 'main').clips.filter(c => c.type === 'video');
const groups = new Map();
for (const c of main) { const m = project.media.find(x => x.id === c.mediaId); if (m && roles[nfc(m.name)] !== 'screen') (groups.get(m.id) || groups.set(m.id, { m, clips: [] }).get(m.id)).clips.push(c); }
if (!groups.size) { console.log('보정할 카메라 컷이 없습니다'); process.exit(0); }
for (const { m, clips } of groups.values()) {
  const ids = clips.map(c => c.id);
  const longest = [...clips].sort((a, b) => clipDuration(b) - clipDuration(a))[0];
  // 글씨, 어둡게 판이 없는 순간을 잰다. 연출을 넣은 뒤 다시 돌려도 값이 틀어지지 않게
  const overlays = project.tracks.filter(t => t.id !== 'main' && t.id !== 't_captions' && t.kind !== 'audio').flatMap(t => t.clips);
  const free = t => !overlays.some(c => c.start <= t && t <= c.start + clipDuration(c));
  const scan = []; for (const c of [longest, ...clips]) for (let t = c.start + 0.5; t < c.start + clipDuration(c) - 0.5; t += 1) scan.push(t);
  const at = scan.find(free) ?? longest.start + clipDuration(longest) * 0.5;
  let color = { ...SEED }, last;
  for (let i = 0; i < 9; i++) {
    await api(NAME, 'POST', '/api/ops', { ops: [{ op: 'setColor', ids, color }], author: 'agent', note: `화면 보정: ${m.name}` });
    last = await measure(at);
    const next = { ...color };
    // 벽이 날아가면 전체를 낮추고, 얼굴은 중간 밝기로 올린다. 밝기(+)는 쓰지 않는다(검정이 떠서 칙칙해진다)
    if (last.clip > TARGET.clip) next.exposure = clamp(color.exposure - 2, -14, 14);
    const level = last.face ?? last.p50, goal = last.face != null ? TARGET.face : 0.45;
    if (level < goal - TARGET.band && (last.clip <= TARGET.clip || color.midtone < 45)) next.midtone = clamp(Math.round(color.midtone + Math.min(14, (goal - level) * 120)), 0, 70);
    if (level > goal + TARGET.band) next.midtone = clamp(Math.round(color.midtone - Math.min(14, (level - goal) * 120)), 0, 70);
    // 중간 밝기를 올리면 검정이 뜬다 → 대비 말고 검정 깊이로 되돌린다
    if (last.p01 > TARGET.black) next.blacks = clamp(color.blacks + 10, 0, 60);
    if (JSON.stringify(next) === JSON.stringify(color)) break;
    color = next;
  }
  const set = { skin: last.face != null ? 0.5 : 0 };
  await api(NAME, 'POST', '/api/ops', { ops: [{ op: 'update', ids, set }], author: 'agent', note: `피부 보정: ${m.name}` });
  console.log(`✓ ${m.name}: 노출 ${color.exposure} 중간 ${color.midtone} 대비 ${color.contrast} 채도 ${color.saturation} 색온도 ${color.temperature} 검정 ${color.blacks}${set.skin ? ' 피부 50%' : ''}`);
  console.log(`  ${report(last)}`);
}
