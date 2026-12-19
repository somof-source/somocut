#!/usr/bin/env node
// 얼굴에 탈 씌우기 — 소재 하나의 얼굴을 따라다니는 탈을 구운 새 소재를 만들어 프로젝트에 넣는다 (얼굴 노출을 원치 않는 출연자용).
//   node cli.mjs --project <이름> facemask --media <id> --face a.png [--face 29.4:b.png …] [--width 2.4] [--dy 0.06] [--head x0,y0,x1,y1]
//     --face 초:그림  그 시각(원본 초)부터 이 표정으로 바꾼다. 첫 그림은 0초부터. 그림은 배경이 투명한 PNG (패키지에는 없다)
//     --head         그림에서 귀를 뺀 머리 부분(0~1 비율). 기본값은 귀가 긴 토끼 탈에 맞춘 값이라, 다른 그림이면 재서 넣는다
// 얼굴이 탈 밖으로 나온 프레임이 하나라도 있으면 소재를 넣지 않고 멈춘다. 소리는 원본 그대로 옮긴다(음정은 클립 오디오 '음정'으로).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { api as call, swiftTool } from './lib.mjs';

const argv = process.argv.slice(2);
const val = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : d; };
const all = n => argv.flatMap((a, i) => (a === `--${n}` ? [argv[i + 1]] : []));
const name = val('project'), id = val('media');
if (!name || !id || !all('face').length) { console.error('사용법: facemask.mjs --project <이름> --media <id> --face a.png [--face 초:b.png]'); process.exit(1); }
const api = (m, p, b) => call(name, m, p, b);
const sh = (b, a) => execFileSync(b, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

const info = await api('GET', '/api/info'), { project } = await api('GET', '/api/project');
const m = project.media.find(x => x.id === id);
if (!m) throw new Error(`소재 없음: ${id}`);
const sdr = path.join(info.projectDir, 'cache', `${id}.sdr.mov`); // HDR 원본은 편집용 SDR 사본으로 (다른 컷과 같은 색)
const src = m.hdr && fs.existsSync(sdr) ? sdr : path.isAbsolute(m.path) ? m.path : path.join(info.projectDir, m.path);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'facemask-'));
const BIN = await swiftTool('facemask');
try {
  // 탈 그림: 안쪽은 완전히 불투명하게, 바깥의 옅은 얼룩은 완전히 투명하게 (비치는 탈은 얼굴이 드러난다)
  const faces = all('face').map((f, i) => {
    const t = /^(\d+(?:\.\d+)?):(.+)$/.exec(f), png = path.join(tmp, `m${i}.png`);
    sh('ffmpeg', ['-v', 'error', '-y', '-i', t ? t[2] : f, '-vf', "format=rgba,lutrgb=a='clip((val-12)*1.12,0,255)'", png]);
    return { at: t ? Number(t[1]) : 0, png };
  });
  // 머리 부분 = 그림에서 폭이 가장 넓은 곳부터 아래·위로 이어지는 덩어리. 귀는 빼야 얼굴 크기에 맞는다 → 기본값은 귀가 긴 토끼 탈 실측
  const conf = path.join(tmp, 'conf.json'), vid = path.join(tmp, 'v.mp4');
  fs.writeFileSync(conf, JSON.stringify({ faces, width: Number(val('width', 2.4)), dy: Number(val('dy', 0.06)), head: val('head', '0.036,0.331,0.923,0.987').split(',').map(Number) }));
  const rep = JSON.parse(sh(BIN, [src, vid, conf]).trim().split('\n').pop());
  console.log(`프레임 ${rep.frames}개 중 얼굴 찾음 ${rep.found}개, 못 찾은 채 이은 최장 ${rep.longestGapFrames}프레임, 탈 가장자리까지 최소 여유 ${Math.round(rep.minMargin * 100)}%`);
  if (rep.leaks.length) throw new Error(`얼굴이 탈 밖으로 나온 프레임 ${rep.leaks.length}개 (${rep.leaks.slice(0, 8).join(', ')}초…) — --width 를 키우세요`);
  const out = path.join(info.projectDir, 'media', `${path.parse(m.name).name}_탈.mp4`);
  sh('ffmpeg', ['-v', 'error', '-y', '-i', vid, '-i', src, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', out]);
  console.log(`✓ ${out}\n  이 파일을 import 해서 쓰고, 타임라인에 원본 소재를 얹지 않는다.`);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
