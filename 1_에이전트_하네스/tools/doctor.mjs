#!/usr/bin/env node
// 설치 점검 — 무엇이 없고 어떻게 설치하는지 쉬운 말로. --fix 면 설치까지 한다.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { MODEL_FILE, WORK_DIR, PKG_DIR } from '../../2_GUI/paths.mjs';
import { findChrome } from './lib.mjs';

const fix = process.argv.includes('--fix');
const MODEL_URL = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin';
const which = b => { try { return execFileSync('/usr/bin/which', [b], { encoding: 'utf8' }).trim(); } catch { return null; } };
const ffFilters = () => { try { return execFileSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return ''; } };
const items = [
  { name: '맥 컴퓨터', ok: () => process.platform === 'darwin', how: '이 패키지는 맥에서만 돕니다(인물 분리에 맥 기능을 씁니다).' },
  { name: 'Node.js 20 이상', ok: () => Number(process.versions.node.split('.')[0]) >= 20, how: 'https://nodejs.org 에서 설치' },
  { name: 'Homebrew', ok: () => which('brew'), how: 'https://brew.sh 첫 화면의 설치 명령을 터미널에 붙여 넣기' },
  { name: '화면 도구(Xcode Command Line Tools)', ok: () => which('swiftc'), how: '터미널에서 xcode-select --install (뜨는 창에서 설치를 누릅니다)', fix: ['xcode-select', '--install'] },
  { name: '영상 도구 ffmpeg', ok: () => which('ffmpeg') && which('ffprobe') && /arnndn/.test(ffFilters()) && /ebur128/.test(ffFilters()), how: 'brew install ffmpeg', fix: ['brew', 'install', 'ffmpeg'] },
  { name: '받아쓰기 도구 whisper', ok: () => which('whisper-server') && which('whisper-cli'), how: 'brew install whisper-cpp', fix: ['brew', 'install', 'whisper-cpp'] },
  { name: 'Google Chrome', ok: () => findChrome(), how: 'brew install --cask google-chrome', fix: ['brew', 'install', '--cask', 'google-chrome'] },
  { name: '받아쓰기 모델 (1.6GB)', ok: () => fs.existsSync(MODEL_FILE) && fs.statSync(MODEL_FILE).size > 1e9, how: `node cli.mjs doctor --fix 로 받기 (→ ${MODEL_FILE})`,
    run: () => { fs.mkdirSync(path.dirname(MODEL_FILE), { recursive: true }); return spawnSync('curl', ['-L', '--fail', '-C', '-', '-o', MODEL_FILE, MODEL_URL], { stdio: 'inherit' }).status === 0; } },
];
let bad = 0;
for (const it of items) {
  let ok = !!it.ok();
  if (!ok && fix && (it.fix || it.run)) {
    console.log(`… ${it.name} 설치 중`);
    if (it.fix) spawnSync(it.fix[0], it.fix.slice(1), { stdio: 'inherit' }); else it.run();
    ok = !!it.ok();
  }
  console.log(`${ok ? '✓' : '✗'} ${it.name}${ok ? '' : `  →  ${it.how}`}`);
  if (!ok) bad++;
}
try { const free = Number(execFileSync('/bin/df', ['-k', PKG_DIR], { encoding: 'utf8' }).split('\n')[1].split(/\s+/)[3]) * 1024; console.log(`${free > 2e10 ? '✓' : '△'} 남은 저장 공간 ${(free / 1e9).toFixed(0)}GB${free > 2e10 ? '' : ' (영상 한 편에 20GB 쯤 여유를 권합니다)'}`); } catch {}
console.log(bad ? `\n✗ ${bad}개가 비어 있습니다. 위 안내대로 설치하세요.` : `\n✓ 준비 완료. 자료는 ${WORK_DIR} 에 쌓입니다.`);
process.exit(bad ? 1 : 0);
