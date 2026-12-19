#!/usr/bin/env node
// 자동 자막 — 시각은 '무음·음량 골로 나눈 짧은 덩어리를 따로 받아쓴 결과'에서, 글자는 사람이 고친 자막 문장에서 가져온다.
// 긴 구간을 한 번에 받아쓰면 단어 시각이 이어 말하는 곳에서 최대 1초 틀린다 (stage-3-captions 스킬).
// 타임라인 소리는 render.mjs 의 buildRenderArgs(streams:'audio') 로 뽑는다 → 배속·트림·음소거가 내보내기와 같은 시각.
//
// 순서: pieces(덩어리 받아쓰기) → captions.txt 작성(의미 단위로 한 줄에 자막 하나) → apply → verify
//
//   node tools/autocaption.mjs pieces --project <이름> --out pieces.json [--from 초] [--to 초]
//       타임라인 대사(영상 클립 소리, 효과음·브금 트랙 제외)를 덩어리로 받아써 목록 출력·저장
//   node tools/autocaption.mjs pieces --media <파일> [--from 초] [--to 초] [--out pieces.json]
//       소재 파일 한 구간 (테이크 고르기용, 원본 시각)
//       --far = 강의·행사처럼 마이크가 먼 촬영본. 짧은 덩어리는 잡음에 묻혀 엉뚱하게 받아써지므로, 클립째 잡음을 줄여 문맥으로 받아쓰고
//               낱말 시각은 whisper DTW 정렬 + 음량 골로 정한다 (덩어리 하나 = 낱말 하나). verify 에도 --far 를 붙인다
//   node tools/autocaption.mjs apply --project <이름> --file captions.txt [--pieces pieces.json] [--style box] [--track t_captions] [--dry]
//       captions.txt: 한 줄 = 자막 하나 (말한 순서대로). ' | ' = 자막 안 줄바꿈. '#' 으로 시작하는 줄·빈 줄은 무시.
//       자막 글자를 덩어리 받아쓰기와 글자 단위로 맞춰(편집 거리 정렬) 시각을 정하고, 덩어리 안쪽 경계는 가까운 음량 골에 붙인다.
//       자막 트랙을 비우고 새로 깐다 (ops 한 번 = 되돌리기 한 번)
//   node tools/autocaption.mjs verify --project <이름> [--track t_captions] [--min 0.75] [--far] [--from 초] [--to 초]
//       자막이 떠 있는 구간의 소리만 잘라 다시 받아써 자막 글자와 대조
//   node tools/autocaption.mjs dump --project <이름> --file captions.txt [--track t_captions]
//       captions.txt 를 지금 타임라인 자막으로 다시 쓴다 — 컷·배속·사용자 글자 수정 뒤에 원문이 타임라인과 어긋나지 않게.
//       주석(#)은 원래 붙어 있던 자막 앞에, 시각 힌트(@)는 원래 힌트가 있던 줄에만 지금 자막 시각으로 다시 붙인다
//   node tools/autocaption.mjs audio --project <이름> --out timeline.wav
//       타임라인 대사 소리를 16kHz wav 로 저장 (문맥 받아쓰기·구간 재확인용)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { buildRenderArgs } from '../../2_GUI/render.mjs';
import { voiceFile } from '../../2_GUI/dereverb.mjs';
import { dereverbLevel } from '../../2_GUI/shared/dereverb.mjs';
import { clipEnd } from '../../2_GUI/shared/ops.mjs';
import { MODEL_FILE } from '../../2_GUI/paths.mjs';
import { bandEdges } from './shorts.mjs';
import { CAPTION_STYLES_BAND } from './captionstyle.mjs';
import { loadBrand } from './lib.mjs';

const MODEL = MODEL_FILE;
const BASE = `http://127.0.0.1:${process.env.EDITOR_PORT || 4870}`;
const SR = 16000, HOP = 160; // 10ms 프레임

// ── 덩어리 나누기 기준 ──
const MIN_GAP = 0.15;   // 이보다 짧은 쉼은 같은 덩어리 (점프컷 기준 0.18 보다 조금 짧게)
const MIN_RUN = 0.12;   // 이보다 짧은 소리는 버림 (클릭·키보드)
const MAX_PIECE = 3.2;  // 이보다 긴 덩어리는 가장 깊은 음량 골에서 나눔
const PAD = 0.1;        // 받아쓸 때 앞뒤로 붙이는 여유

// ── 자막 시각 규칙 (stage-3-captions: 말 시작 0.05초 전에 뜨고 다음 구절 직전까지) ──
const LEAD = 0.05;      // 말 시작보다 먼저 뜨는 시간
const HOLD_GAP = 0.8;   // 다음 자막까지 쉼이 이보다 짧으면 다음 자막 직전까지 유지
const TAIL = 0.3;       // 쉼이 길면 말 끝난 뒤 이만큼만 유지 (말 없는 동안 자막이 남지 않게)
const MIN_SHOW = 0.6;   // 최소 표시 시간
const READ_PER_CHAR = 0.065; // 글자당 최소 표시 시간 — 말이 짧게 끝나도 읽을 시간은 준다 (다음 자막은 침범하지 않음)
const SNAP = 0.35;     // 덩어리 안쪽 경계를 음량 골에 붙일 때 찾는 범위(±초)

// ── 자막 스타일 — 자막은 반드시 이 정의를 거친다 (같은 이름 = 같은 모양) ──
const FONTS = loadBrand(); // 글꼴은 브랜드 설정 한 곳에서 (brand.json fontTitle, fontBody)
export const CAPTION_STYLES = {
  // 가로 롱폼: 화면 아래 가운데, 흰 굵은 글씨 + 줄마다 검정 박스
  // 레퍼런스 스크린샷 실측(1080p 환산): 글자 높이 42px·폭은 Pretendard Bold 47.4px와 일치, 박스 높이 73.5px·좌우 여백 16px·박스 아랫변 y 0.9245
  // → line 모드 박스 높이 = 줄높이 + 0.6×여백 = 48×1.33 + 9.6, 아랫변 = y + 0.3×여백
  box: {
    style: { font: FONTS.fontBody, fontRole: 'body', size: 48, weight: 700, bold: true, color: '#ffffff', align: 'center', x: 0.5, y: 0.92, valign: 'bottom',
      lineHeight: 1.33, letterSpacing: 0, strokeWidth: 0, shadow: false, bg: { enabled: true, color: '#000000', opacity: 0.65, padding: 16, radius: 0, mode: 'line' } },
  },
  // 세로 쇼츠 — 완성본 실측: 흰 800 66 + 검정 테두리 8, 가슴 높이(y 0.72 가운데 기준), 팝 등장 0.231초.
  // 사용자가 "쇼츠는 2번이 좋은 예시"라고 지정 → 하이라이트 쇼츠부터 이 모양이 쇼츠 기본
  stroke: {
    style: { font: FONTS.fontTitle, fontRole: 'title', size: 66, weight: 800, bold: true, color: '#ffffff', align: 'center', x: 0.5, y: 0.72, valign: 'middle',
      lineHeight: 1.25, letterSpacing: -1, strokeColor: '#000000', strokeWidth: 8, shadow: false, bg: { enabled: false } },
    fadeIn: 0.231, inEffect: 'pop',
  },
  // 롱폼 쇼츠화(가운데 띠 + 위아래 검정, tools/shorts.mjs): stroke 모양 그대로, 띠 바로 아래 검정 칸에 윗줄 고정(줄이 늘면 아래로)
  band: {
    style: { font: FONTS.fontTitle, fontRole: 'title', size: 66, weight: 800, bold: true, color: '#ffffff', align: 'center', x: 0.5, y: Math.round((bandEdges({ width: 1080, height: 1920 }).bottom + 0.022) * 1000) / 1000, valign: 'top',
      lineHeight: 1.25, letterSpacing: -1, strokeColor: '#000000', strokeWidth: 8, shadow: false, bg: { enabled: false } },
    fadeIn: 0.231, inEffect: 'pop',
  },
  // band 의 차분한 모양 (기본) — 값은 captionstyle.mjs 한 곳
  bandclean: CAPTION_STYLES_BAND,
  // 세로 숏폼: 흰 글씨 + 드롭 섀도, 팝 등장
  shadow: {
    style: { font: FONTS.fontTitle, fontRole: 'title', size: 52, weight: 800, bold: true, color: '#ffffff', align: 'center', x: 0.5, y: 0.66, valign: 'top',
      lineHeight: 1.25, letterSpacing: -1, strokeWidth: 0, shadow: true, shadowColor: '#000000', shadowOpacity: 0.85, shadowBlur: 16, shadowX: 0, shadowY: 3, bg: { enabled: false } },
    fadeIn: 0.22, inEffect: 'pop',
  },
};

// 받아쓰기 힌트 — 고유명사 철자를 잡아 준다 (대본에 나오는 낱말)
// 받아쓰기 힌트(고유명사·용어). 영상마다 다르다 → projects/<이름>/captions/prompt.txt 가 있으면 그걸 쓴다
let PROMPT = [loadBrand().name, loadBrand().terms].filter(Boolean).join(', ') || '안녕하세요.';
const HALLUCINATION = /(한글자막|자막 제공|시청해 ?주셔서|구독과 좋아요|MBC|KBS|^감사합니다\.?$)/;

// ── 인자 ──
const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const has = name => argv.includes(`--${name}`);
const PROJECT = opt('project');

const r3 = n => Math.round(n * 1000) / 1000;
const log = (...a) => console.error(...a);

function run(bin, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${bin} 실패(${code}): ${Buffer.concat(err).toString().slice(-800)}`))));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

async function api(method, p, body) {
  const url = BASE + p + (PROJECT ? `${p.includes('?') ? '&' : '?'}project=${encodeURIComponent(PROJECT)}` : '');
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function loadProject() {
  if (!PROJECT) throw new Error('--project 를 지정하세요');
  const [{ project }, info] = await Promise.all([api('GET', '/api/project'), api('GET', '/api/info')]);
  const pf = path.join(info.projectDir, 'captions', 'prompt.txt');
  if (fs.existsSync(pf)) PROMPT = fs.readFileSync(pf, 'utf8').trim();
  return { project, dir: info.projectDir };
}

// 소리에 영향을 주는 클립만으로 만든 지문 — 받아쓴 뒤 컷·배속이 바뀌면 시각이 틀어지므로 apply 전에 대조한다
function audioSignature(project) {
  const parts = [];
  for (const t of project.tracks) {
    if (t.kind === 'text' || t.kind === 'audio') continue;
    // 말의 시각을 바꾸는 것만 (컷·배속·음소거). 볼륨은 빼둔다 — 음량 자동 맞춤 뒤에도 받아쓰기를 다시 하지 않게
    for (const c of t.clips) if (c.type === 'video') parts.push([t.id, t.muted, c.mediaId, c.start, c.in, c.out, c.speed ?? 1, c.muted].join(':'));
  }
  return crypto.createHash('sha1').update(parts.sort().join('|')).digest('hex').slice(0, 12);
}

// 타임라인 대사 소리 → 16kHz 모노 PCM (Int16Array). 효과음·브금(오디오 트랙)은 빼고 영상 클립 소리만.
async function timelinePcm(project, dir, from, to) {
  const p = structuredClone(project);
  for (const t of p.tracks) if (t.kind === 'audio') t.muted = true;
  for (const t of p.tracks) for (const c of t.clips) {
    delete c.pitch; // 목소리를 바꾼 소리는 받아쓰기가 틀린다 (시각은 같다)
    if (dereverbLevel(c) && !fs.existsSync(voiceFile(path.join(dir, 'cache'), c.mediaId, dereverbLevel(c)))) delete c.dereverb; // 울림 뺀 소리가 있으면 그걸 듣는다 (더 또렷)
  }
  const tmp = path.join(os.tmpdir(), `autocaption-${process.pid}-${Date.now()}.m4a`);
  const resolveMedia = m => (path.isAbsolute(m.path) ? m.path : path.join(dir, m.path));
  const { args } = buildRenderArgs(p, { from, to, resolveMedia, textPngPath: () => '', voicePath: (id, v) => voiceFile(path.join(dir, 'cache'), id, v), output: tmp, streams: 'audio' });
  await run('ffmpeg', args);
  try { return await decodePcm(tmp); } finally { fs.rmSync(tmp, { force: true }); }
}

async function decodePcm(file, from, to) {
  const args = ['-v', 'error'];
  if (from != null) args.push('-ss', String(from));
  if (to != null) args.push('-to', String(to));
  args.push('-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-');
  const buf = await run('ffmpeg', args);
  return new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
}

function wavBytes(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length * 2, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(SR, 24);
  h.writeUInt32LE(SR * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length * 2, 40);
  return Buffer.concat([h, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.length * 2)]);
}

// ── 음량 곡선 ──
function energyDb(pcm) {
  const n = Math.floor(pcm.length / HOP), db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = i * HOP; j < (i + 1) * HOP; j++) s += pcm[j] * pcm[j];
    db[i] = 10 * Math.log10(s / HOP / (32768 * 32768) + 1e-12);
  }
  return db;
}
const smooth = (a, w) => {
  const o = new Float32Array(a.length), h = Math.floor(w / 2);
  for (let i = 0; i < a.length; i++) { let s = 0, c = 0; for (let j = Math.max(0, i - h); j <= Math.min(a.length - 1, i + h); j++) { s += a[j]; c++; } o[i] = s / c; }
  return o;
};
const pct = (a, q) => { const s = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };
// t 근처 ±range 에서 가장 조용한 지점(초). 덩어리 안쪽 자막 경계를 말 사이 틈에 붙인다
const valleyNear = (valley, t, range = SNAP) => {
  let best = t, bv = Infinity;
  for (let i = Math.max(0, Math.round((t - range) * 100)); i <= Math.min(valley.length - 1, Math.round((t + range) * 100)); i++) if (valley[i] < bv) { bv = valley[i]; best = i / 100; }
  return best;
};

// 말소리 구간 [시작, 끝] (초, pcm 기준). cuts = 반드시 나눌 시각(클립 경계)
function speechPieces(pcm, cuts = []) {
  const db = smooth(energyDb(pcm), 3);
  const floor = pct(db, 0.1), loud = pct(db, 0.97);
  const thr = Math.max(floor + 8, loud - 28);
  const fr = t => Math.round(t * 100);
  // 1) 문턱 위 구간
  let runs = [];
  for (let i = 0, s = -1; i <= db.length; i++) {
    const on = i < db.length && db[i] > thr;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { runs.push([s, i]); s = -1; }
  }
  // 2) 짧은 쉼 메우기 → 짧은 소리 버리기
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && r[0] - last[1] < fr(MIN_GAP)) last[1] = r[1]; else merged.push([...r]);
  }
  runs = merged.filter(r => r[1] - r[0] >= fr(MIN_RUN));
  // 3) 클립 경계에서 자르기
  const cutF = [...new Set(cuts.map(fr))].sort((x, y) => x - y); // 영상 트랙이 여럿이면 컷 시각이 순서대로 오지 않는다
  runs = runs.flatMap(([a, b]) => {
    const inner = cutF.filter(c => c > a + 5 && c < b - 5);
    const pts = [a, ...inner, b];
    return pts.slice(1).map((e, i) => [pts[i], e]);
  });
  // 4) 긴 덩어리는 가장 깊은 음량 골에서 나누기 (양 끝 0.5초는 피함)
  const valley = smooth(db, 7);
  const split = ([a, b]) => {
    if (b - a <= fr(MAX_PIECE)) return [[a, b]];
    let m = -1, mv = Infinity;
    for (let i = a + 50; i < b - 50; i++) if (valley[i] < mv) { mv = valley[i]; m = i; }
    if (m < 0) return [[a, b]];
    return [...split([a, m]), ...split([m, b])];
  };
  return { pieces: runs.flatMap(split).map(([a, b]) => [a / 100, b / 100]), thr, floor, loud };
}

// ── whisper-server ──
let server = null;
async function startWhisper() {
  const port = 8170 + Math.floor(Math.random() * 20);
  server = spawn('whisper-server', ['-m', MODEL, '-l', 'ko', '--port', String(port), '-sns', '-nt'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let errText = '';
  server.stderr.on('data', d => { errText += d; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) {
    if (server.exitCode != null) throw new Error('whisper-server 시작 실패: ' + errText.slice(-500));
    try { await fetch(url); return url; } catch { await new Promise(r => setTimeout(r, 200)); }
  }
  throw new Error('whisper-server 응답 없음');
}
const stopWhisper = () => { if (server) server.kill(); };

// prompt: 받아쓰기는 고유명사 힌트를 주고, 검증은 힌트 없이 듣는다 (힌트에 끌려 없는 말을 지어내는 것을 막음)
async function transcribe(url, pcm, { prompt = PROMPT } = {}) {
  // 0.1초 미만 조각은 받아쓸 게 없다 — 받아쓰기 서버가 'Invalid request' 로 거부해 전체가 멈췄다(3번: 컷 사이 0.5초 검정 카드 뒤)
  if (pcm.length < SR * 0.1) return '';
  const fd = new FormData();
  fd.append('file', new Blob([wavBytes(pcm)], { type: 'audio/wav' }), 'a.wav');
  fd.append('temperature', '0.0');
  fd.append('response_format', 'json');
  if (prompt) fd.append('prompt', prompt);
  const res = await fetch(`${url}/inference`, { method: 'POST', body: fd });
  const raw = await res.text();
  let j;
  try { j = JSON.parse(raw); } catch { console.warn(`  (받아쓰기 서버가 거부한 조각 ${(pcm.length / SR).toFixed(2)}초: ${raw.slice(0, 60)} → 빈 글자로)`); return ''; }
  return String(j.text || '').replace(/\s+/g, ' ').trim();
}

// 구간 [a,b] 들을 앞뒤 여유를 붙여 하나씩 받아쓴다 (이웃 구간과의 가운데를 넘지 않게)
async function transcribeAll(url, pcm, spans, onEach) {
  const out = [];
  for (let i = 0; i < spans.length; i++) {
    const [a, b] = spans[i];
    const lo = Math.max(a - PAD, i ? (spans[i - 1][1] + a) / 2 : 0);
    const hi = Math.min(b + PAD, i < spans.length - 1 ? (b + spans[i + 1][0]) / 2 : pcm.length / SR);
    const text = await transcribe(url, pcm.subarray(Math.floor(lo * SR), Math.ceil(hi * SR)));
    out.push(text);
    onEach?.(i, text);
  }
  return out;
}

// ── 먼 마이크(--far): 클립째 잡음을 줄여 문맥으로 받아쓰고, 낱말 시각은 DTW 정렬로 ──
const FAR_LOUD = -20;       // 말소리를 이 크기(dB)까지 올려서 들려준다
const FAR_WINDOW = 28;      // 한 번에 듣는 길이(초) — whisper 창 30초 안
const FAR_GAP = 0.6;        // 낱말 사이가 이보다 벌어지면 쉼으로 보고 말 시작·끝을 따로 잡는다
const farFilter = pcm => `highpass=f=100,afftdn=nr=12:nf=-40,volume=${Math.max(0, Math.min(24, FAR_LOUD - pct(smooth(energyDb(pcm), 3), 0.9))).toFixed(1)}dB`;
async function cleanPcm(pcm) {
  const buf = await run('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-af', farFilter(pcm), '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'], { input: wavBytes(pcm) });
  return new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
}
// 한 클립 소리 → [{ text, t }] 낱말과 DTW 시각(초)
async function dtwWords(pcm) {
  const tmp = path.join(os.tmpdir(), `autocaption-far-${process.pid}-${crypto.randomUUID()}`);
  const preset = path.basename(MODEL).replace(/^ggml-|\.bin$/g, '').replace(/-/g, '.'); // ggml-large-v3-turbo.bin → large.v3.turbo
  fs.writeFileSync(`${tmp}.wav`, wavBytes(await cleanPcm(pcm)));
  try {
    await run('whisper-cli', ['-m', MODEL, '-l', 'ko', '-f', `${tmp}.wav`, '-np', '-mc', '0', '-dtw', preset, '-nfa', '-ojf', '-of', tmp]);
    // 한글 한 글자가 토큰 여러 개로 쪼개져 나온다 → 바이트(latin1)로 읽어 이어 붙인 뒤 utf8 로 되돌린다
    const j = JSON.parse(fs.readFileSync(`${tmp}.json`, 'latin1'));
    const words = [];
    for (const seg of j.transcription) {
      let fresh = true;
      for (const t of seg.tokens) {
        if (t.text.startsWith('[_') || t.t_dtw < 0) continue;
        if (fresh || t.text.startsWith(' ')) words.push({ raw: '', t: t.t_dtw / 100, last: 0 });
        fresh = false;
        const w = words[words.length - 1];
        w.raw += t.text; w.last = t.t_dtw / 100;
      }
    }
    return words.map(w => ({ text: Buffer.from(w.raw, 'latin1').toString('utf8').trim(), t: w.t, last: w.last })).filter(w => compareChars(w.text).length);
  } finally { for (const e of ['wav', 'json']) fs.rmSync(`${tmp}.${e}`, { force: true }); }
}
// 낱말 → 덩어리 [시작, 끝]. 붙은 낱말은 사이 음량 골에서 나누고, 쉼이 길면 소리가 나기 시작·끝난 곳을 찾는다
async function farPieces(pcm, cuts) {
  // 컷 여러 개를 FAR_WINDOW 초까지 묶어 듣는다 — 점프컷 뒤엔 컷이 1~3초라 하나씩 들으면 문맥이 없어 틀리고, 모델을 컷 수만큼 새로 열어 몇 배 느리다
  const all = [...new Set(cuts.map(r3)), pcm.length / SR].sort((a, b) => a - b), pts = [0], groups = [];
  all.forEach((t, i) => { if (i === all.length - 1 || all[i + 1] - pts.at(-1) > FAR_WINDOW) pts.push(t); });
  for (let k = 1; k < pts.length; k++) if (pts[k] - pts[k - 1] >= 0.3) groups.push([pts[k - 1], pts[k]]);
  const results = new Array(groups.length); let next = 0;
  const work = async () => { while (next < groups.length) { const k = next++; results[k] = await farGroup(pcm, ...groups[k]); } };
  await Promise.all([work(), work()]); // 동시에 2개까지 (모델 하나가 1.5GB — 4개는 메모리가 모자라 오히려 느렸다)
  return results.flat();
}
async function farGroup(pcm, a, b) {
  const out = [];
  {
    const part = pcm.subarray(Math.floor(a * SR), Math.ceil(b * SR)), words = await dtwWords(part);
    const db = smooth(energyDb(part), 5), thr = pct(db, 0.1) + (pct(db, 0.9) - pct(db, 0.1)) * 0.35, at = t => Math.max(0, Math.min(db.length - 1, Math.round(t * 100)));
    const onset = (t, lo) => { let i = at(t); while (i > at(lo) && db[i] < thr) i--; if (db[i] < thr) return t; while (i > at(lo) && db[i - 1] >= thr) i--; return i / 100; };
    const offset = (t, hi) => { let i = at(t); while (i < at(hi) && db[i] >= thr) i++; return i / 100; };
    words.forEach((w, i) => {
      const p = words[i - 1];
      if (!p) { w.start = onset(w.t, Math.max(0, w.t - 0.5)); return; }
      if (w.t - p.last > FAR_GAP) { p.end = offset(p.last + 0.1, w.t - 0.1); w.start = Math.max(p.end, onset(w.t, Math.max(p.end, w.t - 0.5))); } else {
        let v = at(p.last); for (let x = at(p.last); x <= at(w.t); x++) if (db[x] <= db[v]) v = x;
        p.end = w.start = Math.max(v / 100, (p.start ?? 0) + 0.02);
      }
    });
    const z = words[words.length - 1];
    if (z) z.end = offset(z.last + 0.1, b - a);
    for (const w of words) out.push({ a: a + w.start, b: Math.max(a + w.end, a + w.start + 0.02), text: w.text });
    log(`  ${r3(a)}~${r3(b)}초 낱말 ${words.length}개`);
  }
  return out;
}

// ── 명령: pieces ──
async function cmdPieces() {
  const from = Number(opt('from', 0));
  const to = opt('to') != null ? Number(opt('to')) : undefined;
  let pcm, cuts = [], label, signature = null;
  if (opt('media')) {
    if (PROJECT) await loadProject(); // 프로젝트를 주면 그 영상의 받아쓰기 힌트를 쓴다
    pcm = await decodePcm(opt('media'), from, to);
    label = path.basename(opt('media'));
  } else {
    const { project, dir } = await loadProject();
    pcm = await timelinePcm(project, dir, from, to);
    signature = audioSignature(project);
    for (const t of project.tracks) if (t.kind !== 'text' && t.kind !== 'audio') for (const c of t.clips) if (c.type === 'video') cuts.push(clipEnd(c) - from); // 사진은 소리가 없다 — 말 중간에서 나누지 않게
    cuts = cuts.filter(t => t > 0 && t < pcm.length / SR);
    label = `${PROJECT} 타임라인`;
  }
  const source = opt('media') ? { media: opt('media') } : { project: PROJECT, signature };
  if (has('far')) {
    const rows = (await farPieces(pcm, cuts)).map((p, i) => ({ id: i, start: r3(p.a + from), end: r3(p.b + from), text: p.text }));
    for (const p of rows) console.log(`${String(p.id).padStart(4)}  ${p.start.toFixed(2).padStart(8)} ${p.end.toFixed(2).padStart(8)}  ${p.text}`);
    if (opt('out')) { fs.writeFileSync(opt('out'), JSON.stringify({ source, from, pieces: rows }, null, 1)); log(`저장: ${opt('out')}`); }
    return;
  }
  const { pieces, thr, floor, loud } = speechPieces(pcm, cuts);
  log(`${label}: ${(pcm.length / SR).toFixed(1)}초 · 덩어리 ${pieces.length}개 (문턱 ${thr.toFixed(1)}dB, 바닥 ${floor.toFixed(1)}, 말 ${loud.toFixed(1)})`);
  const url = await startWhisper();
  try {
    const texts = await transcribeAll(url, pcm, pieces, (i, text) => {
      const [a, b] = pieces[i];
      console.log(`${String(i).padStart(4)}  ${(a + from).toFixed(2).padStart(8)} ${(b + from).toFixed(2).padStart(8)}  ${HALLUCINATION.test(text) ? '⚠ ' : ''}${text}`);
    });
    const rows = pieces.map(([a, b], i) => ({ id: i, start: r3(a + from), end: r3(b + from), text: texts[i], ...(HALLUCINATION.test(texts[i]) || !texts[i] ? { suspect: true } : {}) }));
    const out = opt('out');
    if (out) { fs.writeFileSync(out, JSON.stringify({ source, from, pieces: rows }, null, 1)); log(`저장: ${out}`); }
  } finally { stopWhisper(); }
}

// ── 자막 글자 ↔ 덩어리 받아쓰기 정렬 ──
// 비교용 글자: 띄어쓰기·문장부호를 빼고 소문자로. 원래 글자 위치도 같이 돌려준다
const COMPARE_SKIP = /[\s.,!?~…'"“”‘’·\-()|:;]/;
function compareChars(s) { const out = []; for (const ch of s.toLowerCase()) if (!COMPARE_SKIP.test(ch)) out.push(ch); return out; }

// 덩어리 받아쓰기 → 글자마다 [시작, 끝] (덩어리 안에서는 글자 수로 고르게 나눈다)
function heardChars(pieces) {
  const out = [];
  for (const p of pieces) {
    if (p.suspect) continue;
    const cs = compareChars(p.text);
    cs.forEach((ch, k) => out.push({ ch, t0: p.start + ((p.end - p.start) * k) / cs.length, t1: p.start + ((p.end - p.start) * (k + 1)) / cs.length, piece: p.id, first: k === 0, last: k === cs.length - 1 }));
  }
  return out;
}

// 편집 거리 정렬: 자막 글자 i → 들린 글자 j (없으면 -1)
function align(a, b) {
  const n = a.length, m = b.length, W = m + 1;
  const tb = new Uint8Array((n + 1) * W); // 0 대각, 1 위(자막 글자만), 2 왼쪽(들린 글자만)
  let prev = new Uint32Array(W), cur = new Uint32Array(W);
  for (let j = 0; j <= m; j++) { prev[j] = j; tb[j] = 2; }
  for (let i = 1; i <= n; i++) {
    cur[0] = i; tb[i * W] = 1;
    for (let j = 1; j <= m; j++) {
      const d = prev[j - 1] + (a[i - 1] === b[j - 1].ch ? 0 : 1), u = prev[j] + 1, l = cur[j - 1] + 1;
      if (d <= u && d <= l) { cur[j] = d; tb[i * W + j] = 0; } else if (u <= l) { cur[j] = u; tb[i * W + j] = 1; } else { cur[j] = l; tb[i * W + j] = 2; }
    }
    [prev, cur] = [cur, prev];
  }
  const map = new Int32Array(n).fill(-1);
  for (let i = n, j = m; i > 0 || j > 0;) {
    const t = tb[i * W + j];
    if (i > 0 && j > 0 && t === 0) { map[i - 1] = j - 1; i--; j--; } else if (i > 0 && (t === 1 || j === 0)) i--; else j--;
  }
  return map;
}

// 줄 앞 '@시작' 또는 '@시작-끝'(타임라인 초) = 말 시각을 직접 지정 (받아쓰기가 낱말을 빠뜨려 정렬이 쏠린 곳을 verify 로 찾아 고칠 때)
function readCaptionLines(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(l => {
    const m = l.match(/^@(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?\s+(.*)$/);
    // 자막 끝 마침표·쉼표는 뗀다 (레퍼런스 자막 형식. ?·! 는 말투라 남김)
    const text = (m ? m[3] : l).replace(/\s*\|\s*/g, '\n').replace(/[.,]+$/, '');
    return { text, at: m ? Number(m[1]) : null, until: m?.[2] ? Number(m[2]) : null };
  });
}

// 자막 문장들 → 말 시작·끝(초). 정렬이 안 된 글자는 가까운 정렬된 글자로 메운다
function speechSpans(entries, pieces, valley) {
  const lines = entries.map(e => e.text);
  const heard = heardChars(pieces);
  const flat = [], owner = [];
  lines.forEach((l, k) => compareChars(l).forEach(ch => { flat.push(ch); owner.push(k); }));
  const map = align(flat, heard);
  const spans = lines.map(() => ({ first: -1, last: -1, matched: 0, total: 0 }));
  flat.forEach((ch, i) => {
    const s = spans[owner[i]];
    s.total++;
    if (map[i] < 0) return;
    if (heard[map[i]].ch === ch) s.matched++;
    if (s.first < 0) s.first = map[i];
    s.last = map[i];
  });
  const out = spans.map((s, k) => {
    if (s.first < 0) return { text: lines[k], missing: true };
    const a = heard[s.first], b = heard[s.last];
    return { text: lines[k], start: a.t0, end: b.t1, startInside: !a.first, endInside: !b.last, startPiece: a.piece, endPiece: b.piece, score: s.matched / s.total };
  });
  // 덩어리 안쪽 경계 → 음량 골. 앞 자막 끝과 뒷 자막 시작이 같은 덩어리 안이면 같은 골을 나눠 쓴다
  for (let k = 0; k < out.length; k++) {
    const c = out[k], n = out[k + 1];
    if (c.missing) continue;
    if (n && !n.missing && c.endPiece === n.startPiece) { const v = valleyNear(valley, (c.end + n.start) / 2); c.end = v; n.start = v; n.startInside = false; continue; }
    if (c.startInside) c.start = valleyNear(valley, c.start);
    if (c.endInside) c.end = valleyNear(valley, c.end);
  }
  // 정렬 못 한 자막은 앞뒤 사이에 끼운다 (경고)
  out.forEach((c, k) => {
    if (!c.missing) return;
    const p = out.slice(0, k).reverse().find(x => !x.missing), n = out.slice(k + 1).find(x => !x.missing);
    c.start = p ? p.end : 0; c.end = n ? n.start : c.start + 1;
  });
  // '@' 로 직접 지정한 시각이 우선. 시작을 당기거나 미루면 앞 자막의 말 끝도 그 앞에서 끊는다
  entries.forEach((e, k) => {
    const c = out[k];
    if (e.at != null) { c.start = e.at; c.manual = true; if (k && out[k - 1].end > e.at) out[k - 1].end = e.at; }
    if (e.until != null) c.end = e.until;
    if (c.end <= c.start) c.end = c.start + 0.3;
  });
  return out;
}

// 말 시작·끝 → 화면 표시 시각 (규칙은 위 상수 한 곳)
export function captionTimes(spans) {
  return spans.map((s, i) => {
    const start = Math.max(0, s.start - LEAD);
    const next = spans[i + 1] ? Math.max(0, spans[i + 1].start - LEAD) : Infinity;
    let end = next - s.end <= HOLD_GAP ? next : s.end + TAIL;
    end = Math.min(Math.max(end, start + MIN_SHOW, start + compareChars(s.text).length * READ_PER_CHAR), next);
    return { start: r3(start), duration: r3(end - start), text: s.text };
  });
}

// ── 명령: apply ──
async function cmdApply() {
  const file = opt('file');
  const entries = readCaptionLines(file);
  const piecesFile = opt('pieces', path.join(path.dirname(file), 'pieces.json'));
  const pj = JSON.parse(fs.readFileSync(piecesFile, 'utf8'));
  const style = opt('style', 'box'), preset = CAPTION_STYLES[style];
  if (!preset) throw new Error(`스타일 없음: ${style} (가능: ${Object.keys(CAPTION_STYLES).join(', ')})`);
  const trackId = opt('track', 't_captions');
  const { project, dir } = await loadProject();
  if (pj.source?.signature && pj.source.signature !== audioSignature(project)) throw new Error('덩어리를 받아쓴 뒤 컷·배속이 바뀌었습니다. pieces 를 다시 실행하세요');
  const valley = smooth(smooth(energyDb(await timelinePcm(project, dir, 0)), 3), 7);
  const spans = speechSpans(entries, pj.pieces, valley);
  for (const s of spans) if (!s.manual && (s.missing || s.score < 0.5)) log(`⚠ 정렬 약함 ${s.missing ? '(못 찾음)' : s.score.toFixed(2)}  ${s.start?.toFixed(2)}  ${s.text.replace(/\n/g, ' ')}`);
  const times = captionTimes(spans);
  // 마지막 자막의 여유(TAIL)가 영상 끝을 넘으면 검은 화면이 생긴다 → 영상 끝에서 끊는다
  const videoEnd = Math.max(...project.tracks.filter(t => t.kind === 'video').flatMap(t => t.clips.map(clipEnd)));
  for (const c of times) if (c.start < videoEnd) c.duration = r3(Math.min(c.duration, videoEnd - c.start));
  const bad = times.filter((c, i) => c.duration <= 0 || (i && c.start < times[i - 1].start));
  if (bad.length) throw new Error(`순서가 꼬인 자막 ${bad.length}개: ${bad.slice(0, 3).map(c => `${c.start} ${c.text}`).join(' / ')}`);
  if (has('dry')) { for (const c of times) console.log(`${c.start.toFixed(2).padStart(8)} +${c.duration.toFixed(2)}  ${c.text.replace(/\n/g, '⏎')}`); return; }
  const track = project.tracks.find(t => t.id === trackId);
  const ops = [];
  if (!track) ops.push({ op: 'addTrack', kind: 'text', id: trackId });
  else if (track.clips.length) ops.push({ op: 'delete', ids: track.clips.map(c => c.id) });
  times.forEach((c, i) => {
    const id = `cap_${String(i + 1).padStart(4, '0')}`;
    ops.push({ op: 'addText', id, trackId, text: c.text, start: c.start, duration: c.duration, style: preset.style });
    if (preset.inEffect) ops.push({ op: 'update', id, set: { fadeIn: preset.fadeIn, inEffect: preset.inEffect } });
  });
  const r = await api('POST', '/api/ops', { ops, author: 'agent', note: opt('note', `자동 자막 ${times.length}개 (${style})`) });
  console.log(`✓ 자막 ${times.length}개 → 트랙 ${trackId}  (v${r.project?.version})`);
}

// ── 명령: verify ──
function similarity(a, b) {
  a = compareChars(a); b = compareChars(b);
  if (!a.length && !b.length) return 1;
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
  return (2 * dp[a.length][b.length]) / (a.length + b.length);
}
// 1차에서 어긋난 줄을 문맥을 붙여 다시 듣는다. 1초 남짓한 소리만 떼어 들려주면 받아쓰기가 없는 말을 지어내 헛경보가 난다.
//   ① 자막 시작부터 5초 → 이 자막 글자로 시작하면 맞음  ② (첫 구절을 빠뜨렸을 때) 시작 직전 4초 → 앞 자막으로 끝나면 맞음, 이 자막으로 끝나면 늦게 뜬 것
const CTX_OK = 0.6, CTX_CHARS = 10;
async function contextCheck(hear, caps, i) {
  const ch = t => compareChars(t), head = t => ch(t).slice(0, CTX_CHARS).join(''), tail = t => ch(t).slice(-CTX_CHARS).join('');
  const c = caps[i], next = caps.slice(i, i + 4).map(x => x.text).join(' ');
  const fwd = await hear(c.start, c.start + 5);
  if (similarity(head(next), head(fwd)) >= CTX_OK) return { ok: true };
  if (i === 0) return { ok: false, why: '앞뒤로 들어도 안 맞음', heard: fwd };
  const back = await hear(c.start - 4, c.start), P = similarity(tail(caps[i - 1].text), tail(back)), C = similarity(tail(c.text), tail(back));
  if (P >= CTX_OK && P > C) return { ok: true };
  return { ok: false, why: C > P && C >= 0.5 ? '늦게 뜸(앞에서 이미 말함)' : '앞뒤로 들어도 안 맞음', heard: `…${back.slice(-24)} | ${fwd.slice(0, 30)}…` };
}
async function cmdVerify() {
  const { project, dir } = await loadProject();
  const track = project.tracks.find(t => t.id === opt('track', 't_captions'));
  if (!track?.clips.length) throw new Error('자막 트랙이 비어 있습니다');
  const min = Number(opt('min', 0.75));
  const from = Number(opt('from', 0)), to = Number(opt('to', Infinity)); // 긴 영상은 구간을 나눠 동시에 돌린다
  const every = [...track.clips].sort((a, b) => a.start - b.start), caps = every.filter(c => c.start >= from && c.start < to);
  const raw = await timelinePcm(project, dir, 0), pcm = has('far') ? await cleanPcm(raw) : raw;
  const url = await startWhisper();
  const rows = [];
  try {
    const hear = (a, b) => transcribe(url, pcm.subarray(Math.floor(Math.max(0, a) * SR), Math.ceil(b * SR)), { prompt: null });
    for (const c of caps) {
      const heard = await hear(c.start, c.start + c.duration), sim = similarity(c.text, heard);
      const ctx = sim < min ? await contextCheck(hear, every, every.indexOf(c)) : { ok: true };
      rows.push({ id: c.id, start: c.start, end: r3(c.start + c.duration), text: c.text, heard, sim: r3(sim), ok: ctx.ok });
      if (!ctx.ok) console.log(`✗ ${c.id} ${c.start.toFixed(2)}  ${ctx.why}  자막 "${c.text.replace(/\n/g, ' ')}"  ← 들림 "${ctx.heard}"`);
    }
  } finally { stopWhisper(); }
  if (opt('out')) fs.writeFileSync(opt('out'), JSON.stringify(rows, null, 1));
  console.log(`대조 ${caps.length}개 · 문맥까지 들어 확인 ${rows.filter(r => r.sim < min).length}개 · 어긋남 ${rows.filter(r => !r.ok).length}개 (기준 ${min})`);
}

// ── 명령: dump ── (빈자리 메우기·배속 뒤 힌트 시각을 손으로 옮기던 일을 대신한다)
async function cmdDump() {
  const file = opt('file');
  const key = t => compareChars(t.replace(/\s*\|\s*/g, ' ')).join('');
  const notes = new Map(), hinted = new Map(), head = [];
  let pending = [], seen = false;
  if (fs.existsSync(file)) for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const l = raw.trim();
    if (!l) continue;
    if (l.startsWith('#')) { (seen ? pending : head).push(l); continue; }
    seen = true;
    const m = l.match(/^@(\d+(?:\.\d+)?)(?:-(\d+(?:\.\d+)?))?\s+(.*)$/), k = key(m ? m[3] : l);
    if (pending.length && !notes.has(k)) notes.set(k, pending);
    pending = [];
    if (m) hinted.set(k, !!m[2]);
  }
  const { project } = await loadProject();
  const track = project.tracks.find(t => t.id === opt('track', 't_captions'));
  if (!track?.clips.length) throw new Error('자막 트랙이 비어 있습니다');
  const out = [...head, ''];
  let hints = 0;
  for (const c of [...track.clips].sort((a, b) => a.start - b.start)) {
    const k = key(c.text), text = c.text.replace(/\n/g, ' | ');
    if (notes.has(k)) { out.push('', ...notes.get(k)); notes.delete(k); }
    // 힌트 = 말 시각 (자막은 말보다 LEAD 먼저 뜨고, 끝나고 TAIL 더 남는다)
    if (hinted.has(k)) { out.push(`@${r3(c.start + LEAD)}${hinted.get(k) ? `-${r3(Math.max(c.start + LEAD + 0.1, c.start + c.duration - TAIL))}` : ''} ${text}`); hints++; hinted.delete(k); }
    else out.push(text);
  }
  fs.writeFileSync(file, out.join('\n').replace(/\n{3,}/g, '\n\n') + '\n');
  console.log(`✓ ${file}: 자막 ${track.clips.length}줄 · 시각 힌트 ${hints}개${notes.size ? ` · 타임라인에서 사라진 자막 앞 주석 ${notes.size}개는 버림` : ''}`);
}

async function cmdAudio() {
  const { project, dir } = await loadProject();
  const pcm = await timelinePcm(project, dir, 0);
  fs.writeFileSync(opt('out'), wavBytes(pcm));
  console.log(`✓ ${opt('out')} (${(pcm.length / SR).toFixed(1)}초)`);
}

// 말이 있는 구간만 재서 저장 (받아쓰기 없음). 쉼 줄이기(rough.mjs jumpcut)가 쓴다
async function cmdPauses() {
  const { project, dir } = await loadProject();
  const pcm = await timelinePcm(project, dir, 0);
  const { pieces } = speechPieces(pcm, []);
  fs.writeFileSync(opt('out'), JSON.stringify({ spans: pieces }));
  console.log(`✓ 말 구간 ${pieces.length}개`);
}

const cmds = { pieces: cmdPieces, apply: cmdApply, verify: cmdVerify, dump: cmdDump, audio: cmdAudio, pauses: cmdPauses };
if (!fs.existsSync(MODEL) && cmd !== 'pauses' && cmd !== 'dump' && cmds[cmd]) { console.error("오류: 받아쓰기 모델이 없습니다. 'node cli.mjs doctor --fix' 로 받으세요."); process.exit(1); }
if (!cmds[cmd]) { console.log(fs.readFileSync(new URL(import.meta.url)).toString().split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n')); process.exit(cmd ? 1 : 0); }
cmds[cmd]().catch(e => { stopWhisper(); console.error('오류:', e.message); process.exit(1); });
