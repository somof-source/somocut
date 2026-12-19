#!/usr/bin/env node
// 완성본 파일 점검 — 나온 파일을 직접 잰다. 규격, 음량, 검정 구간.
import { run, opt, tc, api } from './lib.mjs';
import { clipEnd } from '../../2_GUI/shared/ops.mjs';
const argv = process.argv.slice(2), file = opt(argv, 'file');
const { out } = await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size', '-of', 'json', file]);
const j = JSON.parse(out.toString()), v = j.streams.find(s => s.codec_type === 'video'), a = j.streams.find(s => s.codec_type === 'audio');
const dur = Number(j.format.duration);
// 일부러 어둡게 만든 곳(검정 카드, 그래픽, 최종 화면)은 검정 구간으로 치지 않는다
const name = opt(argv, 'project'); let intended = [[dur - 6, dur]];
if (name) { const { project } = await api(name, 'GET', '/api/project'); intended = project.tracks.flatMap(t => t.clips).filter(c => /^(end_card|fx_card|fx_mg)/.test(c.id)).map(c => [c.start, clipEnd(c)]); }
const { err } = await run('ffmpeg', ['-nostats', '-hide_banner', '-i', file, '-filter_complex', '[0:v]blackdetect=d=0.05:pic_th=0.98[v];[0:a]ebur128=peak=true[a]', '-map', '[v]', '-map', '[a]', '-f', 'null', '-']);
const I = Number(/I:\s*(-?[\d.]+) LUFS/.exec(err.slice(-1500))?.[1]), TP = Number(/Peak:\s*(-?[\d.]+) dBFS/.exec(err.slice(-1500))?.[1]);
const blacks = [...err.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])]).filter(([st, e]) => !intended.some(([x, y]) => st < y + 0.1 && e > x - 0.1));
console.log(`  규격 ${v.width}×${v.height} ${eval(v.r_frame_rate).toFixed(0)}fps ${v.codec_name}/${a?.codec_name} · 길이 ${tc(dur)} · ${(Number(j.format.size) / 1e6).toFixed(0)}MB`);
console.log(`  음량 ${I} LUFS, 최고 ${TP} dB ${I >= -15.5 && I <= -12.5 && TP <= -0.5 ? '✓' : '✗ 기준(-14 ±1.5, 최고 -0.5 아래) 벗어남'}`);
console.log(blacks.length ? `  ✗ 검정 구간: ${blacks.map(([s, e]) => `${tc(s)}~${tc(e)}`).join(', ')}` : '  ✓ 본편 안에 검정 구간 없음');
if (blacks.length || !(I >= -15.5 && I <= -12.5)) process.exitCode = 1;
