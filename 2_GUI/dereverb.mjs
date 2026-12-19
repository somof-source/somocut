// 울림 제거 소리 파일 만들기 (clip.dereverb, shared/dereverb.mjs) — 서버·내보내기·쇼츠 굽기가 모두 이 한 통로를 쓴다.
//   cache/<id>.voice.flac      목소리만 100% (맥 내장 목소리 분리, tools/dereverb.swift)
//   cache/<id>.voice<세기>.flac 원본과 섞은 것 — 렌더와 미리보기가 원본 소리 대신 읽는다 (시각은 원본과 같음)
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dereverbLevel } from './shared/dereverb.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(ROOT, 'tools', 'dereverb.swift'), BIN = path.join(ROOT, 'tools', '.bin', 'dereverb');
const run = (bin, args) => new Promise((resolve, reject) => {
  const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] }); let err = '';
  p.stderr.on('data', d => (err += d)); p.on('error', reject);
  p.on('close', c => (c === 0 ? resolve() : reject(new Error(`${path.basename(bin)}: ${err.slice(-400)}`))));
});
const jobs = new Map(); // 같은 파일을 두 번 만들지 않게
const once = (key, fn) => { if (!jobs.has(key)) jobs.set(key, fn().finally(() => jobs.delete(key))); return jobs.get(key); };
const build = (out, make) => (fs.existsSync(out) ? Promise.resolve(out) : once(out, async () => {
  const tmp = out.replace(/\.flac$/, '.tmp.flac');
  try { await make(tmp); fs.renameSync(tmp, out); } finally { fs.rmSync(tmp, { force: true }); }
  return out;
}));
const swiftBin = () => (fs.existsSync(BIN) && fs.statSync(BIN).mtimeMs >= fs.statSync(SRC).mtimeMs ? Promise.resolve()
  : once(BIN, async () => { fs.mkdirSync(path.dirname(BIN), { recursive: true }); await run('swiftc', ['-O', SRC, '-o', BIN]); }));

export const voiceFile = (cacheDir, id, level) => path.join(cacheDir, `${id}.voice${level}.flac`);

// file = 디코딩에 쓰는 원본. 긴 강의(8분)도 몇십 초면 끝난다
export async function ensureVoice(cacheDir, id, file, level) {
  const out = voiceFile(cacheDir, id, level);
  if (fs.existsSync(out)) return out;
  const wet = await build(path.join(cacheDir, `${id}.voice.flac`), async tmp => {
    if (process.platform !== 'darwin') throw new Error('울림 제거는 맥에서만 됩니다 (맥 내장 목소리 분리)');
    await swiftBin();
    const a = path.join(cacheDir, `${id}.voicein.tmp.wav`), b = path.join(cacheDir, `${id}.voiceout.tmp.wav`);
    try {
      await run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vn', '-map', '0:a:0', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s24le', a]);
      await run(BIN, [a, b]);
      await run('ffmpeg', ['-y', '-v', 'error', '-i', b, '-c:a', 'flac', tmp]);
    } finally { for (const f of [a, b]) fs.rmSync(f, { force: true }); }
  });
  return build(out, tmp => run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-i', wet, '-filter_complex',
    `[0:a:0]aresample=48000,aformat=channel_layouts=stereo,volume=${(1 - level).toFixed(3)}[d];[1:a]volume=${level}[w];[d][w]amix=inputs=2:duration=first:normalize=0[o]`, '-map', '[o]', '-c:a', 'flac', tmp]));
}
// 렌더 전에: 울림 제거를 켠 클립들의 소리 파일을 모두 만들어 둔다 (없으면 render.mjs 가 멈춘다 — 울리는 소리로 조용히 내보내지 않게)
export async function ensureVoices(p, cacheDir, mediaFile) {
  const need = new Map();
  for (const t of p.tracks) for (const c of t.clips) { const v = dereverbLevel(c); if (v > 0 && !c.muted && !t.muted) need.set(`${c.mediaId}@${v}`, [c.mediaId, v]); }
  for (const [id, v] of need.values()) { const m = p.media.find(x => x.id === id); if (m?.hasAudio) await ensureVoice(cacheDir, id, mediaFile(m), v); }
}
