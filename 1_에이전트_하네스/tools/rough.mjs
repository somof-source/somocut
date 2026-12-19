#!/usr/bin/env node
// 러프컷 — 구성안(plan.json)대로 메인 트랙에 놓고(apply), 쉼을 줄인다(jumpcut).
//   apply --plan <plan.json> [--reset]
//     plan = { "clips": [{ "media": "파일 이름", "in": 12.3, "out": 45.6, "note": "후킹" }, ...] }
//   jumpcut [--min 초] [--keep 초] [--all] [--protect '[[a,b],...]']
//     쉼을 줄인다. 기본값은 잘 만든 영상을 잰 값이다: 가로 0.8초 넘는 쉼 → 0.4초, 세로 0.3초 넘는 쉼 → 0.08초
//     화면 녹화 구간은 자르지 않는다(말이 없어도 화면이 움직이는 시연일 수 있다). --all 이면 전부.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { api, opt, has, HERE, nfc, r3, tc } from './lib.mjs';
import { clipEnd, clipDuration, rippleRangesOps } from '../../2_GUI/shared/ops.mjs';

const argv = process.argv.slice(2), cmd = argv[0], NAME = opt(argv, 'project');
if (!NAME) throw new Error('--project 필요');

async function cmdApply() {
  const { project } = await api(NAME, 'GET', '/api/project');
  const plan = JSON.parse(fs.readFileSync(opt(argv, 'plan'), 'utf8'));
  const main = project.tracks.find(t => t.id === 'main');
  if (main.clips.length && !has(argv, 'reset')) throw new Error(`메인에 영상 ${main.clips.length}개가 있어 덮지 않았습니다. 다시 깔려면 --reset`);
  // 화면 규격을 먼저 못 박는다. 맨 앞에 놓은 소재 크기로 화면이 정해지면 안 된다
  const ops = [{ op: 'setCanvas', width: has(argv, 'vertical') ? 1080 : 1920, height: has(argv, 'vertical') ? 1920 : 1080, fps: 30 }];
  if (main.clips.length) ops.push({ op: 'delete', ids: main.clips.map(c => c.id) });
  let t = 0;
  for (const c of plan.clips) {
    const m = project.media.find(x => x.id === c.media || nfc(x.name) === nfc(c.media));
    if (!m) throw new Error(`소재 없음: ${c.media}`);
    if (!(c.out > c.in)) throw new Error(`구간이 잘못됨: ${c.media} ${c.in}~${c.out}`);
    if (c.out > m.duration + 0.05) throw new Error(`소재 길이를 넘음: ${c.media} ${c.out} > ${m.duration}`);
    ops.push({ op: 'addClip', mediaId: m.id, trackId: 'main', start: r3(t), in: r3(c.in), out: r3(c.out) });
    t += c.out - c.in;
  }
  const r = await api(NAME, 'POST', '/api/ops', { ops, author: 'agent', note: `러프컷 ${plan.clips.length}구간` });
  console.log(`✓ 러프컷 ${plan.clips.length}구간, 길이 ${tc(t)} (v${r.project.version})`);
}

async function cmdJumpcut() {
  const { project } = await api(NAME, 'GET', '/api/project');
  const wf = (await api(NAME, 'GET', '/api/workflow')).workflow;
  const vert = project.canvas.height > project.canvas.width;
  const min = Number(opt(argv, 'min', vert ? 0.3 : 0.8)), keep = Number(opt(argv, 'keep', vert ? 0.08 : 0.4));
  const tmp = path.join(os.tmpdir(), `somo_pauses_${process.pid}.json`);
  await new Promise((res, rej) => { const p = spawn(process.execPath, [path.join(HERE, 'autocaption.mjs'), 'pauses', '--project', NAME, '--out', tmp], { stdio: ['ignore', 'ignore', 'inherit'] }); p.on('close', c => (c ? rej(new Error('소리 분석 실패')) : res())); });
  const { spans } = JSON.parse(fs.readFileSync(tmp, 'utf8')); fs.rmSync(tmp, { force: true });
  const main = project.tracks.find(t => t.id === 'main').clips;
  const roles = wf.brief?.mediaRoles || {};
  const protect = JSON.parse(opt(argv, 'protect', '[]'));
  const cuttable = c => { const m = project.media.find(x => x.id === c.mediaId); return c.id !== 'end_card' && m?.type === 'video' && (has(argv, 'all') || roles[nfc(m.name)] !== 'screen'); };
  const ranges = [];
  for (let i = 1; i < spans.length; i++) {
    const a = spans[i - 1][1], b = spans[i][0];
    if (b - a < min || protect.some(([x, y]) => a < y && b > x)) continue;
    // 쉼이 여러 클립에 걸치면 자를 수 있는 클립 안쪽만 자른다. 쉼이 화면 녹화까지 이어져도 화면 녹화는 그대로 둔다
    for (const c of main) {
      const s0 = Math.max(a, c.start), e0 = Math.min(b, clipEnd(c));
      if (e0 - s0 < min || !cuttable(c)) continue;
      ranges.push([r3(s0 + (s0 === a ? keep / 2 : 0)), r3(e0 - (e0 === b ? keep / 2 : 0))]);
    }
  }
  if (!ranges.length) return console.log(`줄일 쉼이 없습니다 (${min}초 기준)`);
  const saved = ranges.reduce((s, [a, b]) => s + b - a, 0);
  const r = await api(NAME, 'POST', '/api/ops', { ops: rippleRangesOps(project, ranges), author: 'agent', note: `쉼 ${ranges.length}곳 줄임` });
  console.log(`✓ 쉼 ${ranges.length}곳, ${saved.toFixed(1)}초 줄임 (기준 ${min}초 → ${keep}초, v${r.project.version})`);
}
await ({ apply: cmdApply, jumpcut: cmdJumpcut }[cmd] || (() => { throw new Error('사용: rough.mjs apply|jumpcut'); }))();
