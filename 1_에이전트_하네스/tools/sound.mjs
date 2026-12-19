#!/usr/bin/env node
// 소리 자동 — 목소리 보정 켜기, 소스마다 잡음 재서 잡음 제거, 소스별 크기 맞추기, 완성본 -14 LUFS.
//   --room     강의실, 행사장처럼 멀리서 찍어 울리는 소리: 말소리 클립 전부에 울림 제거(화면의 '목소리 프리셋 › 강의실'과 같은 값)
//   --no-room  울림 제거를 다시 끈다
//   둘 다 없으면 brief 의 farMic(마이크가 먼 촬영본) 값을 따른다
import path from 'node:path';
import { api, opt, has, floorAndSpeech } from './lib.mjs';
import { voicePresetOps, VOICE_PRESETS } from '../../2_GUI/shared/voice.mjs';

const argv = process.argv.slice(2), NAME = opt(argv, 'project');
if (!NAME) throw new Error('--project 필요');
const { project } = await api(NAME, 'GET', '/api/project');
const farMic = !!(await api(NAME, 'GET', '/api/workflow')).workflow.brief?.farMic, room = !has(argv, 'no-room') && (has(argv, 'room') || farMic);
const { projectDir } = await api(NAME, 'GET', '/api/info');
const main = project.tracks.find(t => t.id === 'main');
const vert = project.canvas.height > project.canvas.width;

const ops = [{ op: 'updateTrack', id: 'main', set: { voice: true } }];
// 울림 제거는 잡음도 같이 뺀다 → 잡음 제거와 겹쳐 걸지 않는다. 한 번 걸었으면 나중에 넣은 같은 소재 컷에도 이어 건다
if (has(argv, 'no-room')) ops.push(...voicePresetOps(project, 'clean'));
else if (room) ops.push(...voicePresetOps(project, 'classroom'));
const wet = id => !has(argv, 'no-room') && (room || main.clips.some(c => c.mediaId === id && c.dereverb > 0));
const sources = new Map();
for (const c of main.clips.filter(c => c.type === 'video')) (sources.get(c.mediaId) || sources.set(c.mediaId, []).get(c.mediaId)).push(c.id);
for (const [id, ids] of sources) {
  const m = project.media.find(x => x.id === id); if (!m?.hasAudio) continue;
  if (wet(id)) { ops.push({ op: 'update', ids, set: { denoise: 0, dereverb: VOICE_PRESETS.classroom.clip.dereverb } }); console.log(`  ${m.name}: 울림 제거 90% (처음엔 소리를 만드느라 조금 걸립니다)`); continue; }
  const file = path.isAbsolute(m.path) ? m.path : path.join(projectDir, m.path);
  const { floor, speech } = await floorAndSpeech(file);
  const gap = speech - floor, need = gap < 20;
  console.log(`  ${m.name}: 잡음 ${floor.toFixed(0)}dB, 말소리 ${speech.toFixed(0)}dB, 차이 ${gap.toFixed(0)}dB → ${need ? '잡음 제거 90%' : '잡음 제거 안 함'}`);
  if (need) ops.push({ op: 'update', ids, set: { denoise: 0.9 } });
}
await api(NAME, 'POST', '/api/ops', { ops, author: 'agent', note: '목소리 보정·잡음 제거' });
const r = await api(NAME, 'POST', '/api/audio/loudness', { level: true, normalize: true, author: 'agent' });
const L = x => (x ? `${x.I} LUFS (최고 ${x.peak}dB)` : '-');
console.log(`✓ 소리 맞춤: ${L(r.before)} → ${L(r.after)}`);
