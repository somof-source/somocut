// 연출 공용 통로 — 강조 글씨·배지·아이콘·B롤·어둡게/흐리게 깔기·카메라·전환·효과음을 '이름 붙은 프리셋'으로만 만든다.
// 영상마다 연출 대본(projects/<이름>/fx/fx.mjs)이 Plan 으로 ops 를 쌓아 한 번에 적용한다 (ops 한 번 = 되돌리기 한 번).
// 이 통로로 넣는 클립 id 는 모두 'fx_' 로 시작한다. 다시 돌리면 지난번 연출을 지우고 새로 깔되,
//   보호 기록(fx/manifest.json)을 보고 ① 사용자가 고친 연출은 그대로 두고 ② 사용자가 지운 연출은 되살리지 않는다.
//   전면 수정(사용자가 다시 짜 달라고 한 경우)만 { reset: true } 로 보호 기록을 무시한다.
// 카메라 무빙과 '빨려 들어가기' 전환은 키프레임(shared/keyframes.mjs)으로 남긴다 → 사용자가 인스펙터 ◆ 로 이어서 고칠 수 있다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fingerprint } from '../../2_GUI/shared/fxmanifest.mjs'; // 보호 기록 지문 — 서버(에이전트 편집 자동 인정)와 같은 함수
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clipEnd, clipDuration } from '../../2_GUI/shared/ops.mjs';
import { kfValue, setKeyframe, kfList } from '../../2_GUI/shared/keyframes.mjs';
import { BRAND_DIR } from '../../2_GUI/paths.mjs';
import { api, run as runBin, loadBrand, swiftTool, findSound, findBgm, BLACK } from './lib.mjs';
export { api };

const r3 = n => Math.round(n * 1000) / 1000;
export const BRAND = loadBrand();

// ── 모양 프리셋 ──
// 이전 영상 레퍼런스: 시선은 한 곳 — 화면 가운데 큰 글씨 하나 + 뒤를 검정으로 덮거나 흐림.
//   A = 자극적인 색(형광 초록) + 굵은 검정 테두리 + 그림자 (답·핵심어),  B = 밝은 흰 글씨 + 짙은 검정 번짐 (질문·설명)
//   등장은 작게 시작해 커지며(zoom-out = 0.5배→1배 + 페이드), 핵심어는 크게 시작해 꽂힘(pop)
const BIG = { font: BRAND.fontTitle, fontRole: 'title', weight: 900, bold: true, italic: false, size: 120, color: '#ffffff', align: 'center', valign: 'middle',
  lineHeight: 1.1, letterSpacing: -2, strokeWidth: 0, shadow: true, shadowColor: '#000000', shadowOpacity: 0.55, shadowBlur: 22, shadowX: 0, shadowY: 8, bg: { enabled: false } };
export const COLORS = { purple: '#8b3dff', pink: '#ff2e7e', red: '#ff3b30', blue: '#2f5bff', green: '#12b76a', orange: '#ff7a1a', dark: '#1c1c1e', white: '#ffffff',
  leaf: BRAND.accent, // clean, 용어 카드, 쇼츠 제목의 핵심어 색
  neon: BRAND.accent }; // neon = 브랜드 강조색(lib.mjs accentOf: 어두운 브랜드 색은 밝혀 쓴다) — 핵심어·CTA 강조는 이 색으로 통일
export const LOOKS = {
  // 차분한 강조 (기본) — 테두리·그림자·튀는 등장 없이 크기와 굵기 차이로만. 핵심어 하나만 강조색 — 글자에 [ ] 로 감싼 부분. 뒤는 focus 로 흐린다
  clean: { style: { ...BIG, font: BRAND.fontTitle, fontRole: 'title', weight: 700, size: 84, lineHeight: 1.2, letterSpacing: -2.5, shadow: false, mark: { color: COLORS.leaf } }, in: ['fade', 0.35], out: ['fade', 0.25] },
  // B: 흰 글씨 + 짙은 검정 번짐 (레퍼런스 '프리미어 프로를 사용하면서')
  // grow = 글자 배율 키프레임 [[t, 배율, 보간]] — 커지면서 등장 (사용자 요청). 키프레임이라 인스펙터 ◆ 로 고칠 수 있다
  glow: { style: { ...BIG, italic: true, shadowOpacity: 0.95, shadowBlur: 40, shadowY: 6 }, grow: [[0, 0.6, 'out'], [0.3, 1]], out: ['fade', 0.15] },
  // A: 형광 초록 + 굵은 검정 테두리 + 그림자 (레퍼런스 '신기능 & 꿀기능')
  neon: { style: { ...BIG, size: 150, color: COLORS.neon, strokeColor: '#000000', strokeWidth: 10, shadowOpacity: 0.7, shadowBlur: 14, shadowY: 10 }, grow: [[0, 0.3, 'out'], [0.17, 1.15, 'ease'], [0.3, 1]], out: ['fade', 0.15] },
  // 어두운 CTA 화면 위 작은 흰 글씨
  caption: { style: { ...BIG, weight: 800, size: 54, shadowOpacity: 0.8, shadowBlur: 20 }, grow: [[0, 0.7, 'out'], [0.25, 1]], out: ['fade', 0.2] },
  // 이전 프리셋 (다른 영상 연출 대본이 쓸 수 있게 둔다)
  big: { style: { ...BIG, italic: true }, in: ['pop', 0.22], out: ['fade', 0.18] },
  bigOutline: { style: { ...BIG, italic: true, strokeColor: '#000000', strokeWidth: 9, shadowOpacity: 0.35 }, in: ['pop', 0.22], out: ['fade', 0.18] },
  // 알약 배지 — 색 박스 + 흰 글씨
  pill: { style: { font: BRAND.fontBody, fontRole: 'body', weight: 800, bold: true, italic: false, size: 46, color: '#ffffff', align: 'center', valign: 'middle', lineHeight: 1.2,
    letterSpacing: -0.5, strokeWidth: 0, shadow: true, shadowColor: '#000000', shadowOpacity: 0.28, shadowBlur: 16, shadowX: 0, shadowY: 6,
    bg: { enabled: true, color: COLORS.purple, opacity: 1, padding: 26, radius: 60, mode: 'box' } }, in: ['pop', 0.22], out: ['fade', 0.18] },
  // 용어 설명 카드 — 자막 바로 위 흰 박스. 개발 용어가 나오는 순간 한 줄 풀이를 붙여 '개발자가 옆에서 알려주는' 느낌
  //   툴팁 정도의 곁정보라 굵기 없이(보통 400), 상자 안 왼쪽 정렬, 검정 테두리로 밝은 화면과 구분 (사용자 판단)
  term: { style: { font: BRAND.fontBody, fontRole: 'body', weight: 400, bold: false, italic: false, size: 34, color: '#141414', align: 'left', valign: 'bottom', lineHeight: 1.45,
    letterSpacing: -0.3, strokeWidth: 0, shadow: false, x: 0.5, y: 0.815,
    bg: { enabled: true, color: '#ffffff', opacity: 0.97, padding: 22, radius: 14, mode: 'box', borderWidth: 3, borderColor: '#000000' } }, in: ['rise', 0.25], out: ['fade', 0.2] },
  // 용어 카드 (clean 과 짝, 기본) — 자막 바로 위 작은 검정 카드. 첫 줄 [용어]만 강조색, 둘째 줄 풀이.
  note: { style: { font: BRAND.fontBody, fontRole: 'body', weight: 600, bold: true, italic: false, size: 34, color: '#ffffff', align: 'left', valign: 'bottom', lineHeight: 1.45,
    letterSpacing: -0.8, strokeWidth: 0, shadow: false, x: 0.5, y: 0.825, mark: { color: COLORS.leaf },
    bg: { enabled: true, color: '#0b0b0b', opacity: 0.94, padding: 26, radius: 18, mode: 'box' } }, in: ['fade', 0.25], out: ['fade', 0.2] },
  // 토스트 — 자막 위로 '띠링' 하며 올라오는 곁말 안내(오류 안내·팁). 용어 카드와 같은 모양 (사용자: "1:41 스타일도 똑같이")
  get toast() { return { ...this.term, in: ['rise', 0.3], out: ['fade', 0.25] }; },
  emoji: { style: { font: 'Apple Color Emoji', size: 150, bold: false, weight: null, italic: false, color: '#ffffff', align: 'center', valign: 'middle',
    lineHeight: 1.1, letterSpacing: 0, strokeWidth: 0, shadow: false, bg: { enabled: false } }, in: ['rise', 0.3], out: ['fade', 0.25] },
  // 쇼츠 제목 — 롱폼 쇼츠화(가운데 띠 + 위아래 검정)의 위 검정 칸에 영상 내내 두 줄. 둘째 줄은 pos.color 로 채널색(neon)
  shortsTitle: { style: { ...BIG, weight: 900, size: 88, lineHeight: 1.15, shadow: false }, in: ['pop', 0.22], out: null },
  // '👇' 배지 — 완성본 cta_pin 실측(흰 둥근 박스 · 검정 Paperlogy 800 · 104 · rise). 고정 댓글 확인·원본 롱폼 보러 가기 공용
  pin: { style: { font: BRAND.fontTitle, fontRole: 'title', weight: 800, bold: true, italic: false, size: 104, color: '#111111', align: 'center', valign: 'middle', lineHeight: 1.25,
    letterSpacing: 0, strokeWidth: 0, shadow: false, bg: { enabled: true, color: '#ffffff', opacity: 1, padding: 34, radius: 26, mode: 'box' } }, in: ['rise', 0.313], out: null },
  // 쇼츠 제목·배지의 차분한 모양 (기본, clean 과 짝) — 테두리·튀는 등장 없음. 배지는 띠 안 화면을 덜 가리게 작다
  shortsTitleClean: { style: { ...BIG, font: BRAND.fontTitle, fontRole: 'title', weight: 800, size: 108, lineHeight: 1.15, letterSpacing: -4, shadow: false }, in: null, out: null },
  pinClean: { style: { font: BRAND.fontTitle, fontRole: 'title', weight: 700, bold: true, italic: false, size: 52, color: '#0b0b0b', align: 'center', valign: 'middle', lineHeight: 1.25,
    letterSpacing: -1.2, strokeWidth: 0, shadow: false, bg: { enabled: true, color: '#ffffff', opacity: 1, padding: 22, radius: 60, mode: 'box' } }, in: ['fade', 0.25], out: null },
  // one thing 박스(Plan.leadMagnet) — 사용자 첨부 레퍼런스: 어두운 판 + 초록 테두리, 흰 한 줄(혜택) + 초록 두 줄(행동, 핵심어 밑줄), 왼쪽 위 캐릭터 + 기울인 꼬리표
  magnetHead: { style: { ...BIG, weight: 800, size: 52, italic: false, shadow: false }, in: ['rise', 0.3], out: ['fade', 0.2] },
  magnetBody: { style: { ...BIG, weight: 900, size: 76, italic: false, color: COLORS.neon, lineHeight: 1.22, shadow: false, mark: { underline: true } }, in: ['rise', 0.3], out: ['fade', 0.2] },
  magnetTag: { style: { ...BIG, weight: 900, size: 50, italic: false, color: COLORS.neon, strokeColor: '#000000', strokeWidth: 6, shadowOpacity: 0.5, shadowBlur: 10, rotate: -12 }, in: ['pop', 0.22], out: ['fade', 0.2] },
  sticker: { in: ['pop', 0.25], out: ['fade', 0.2] },
  peek: { in: null, out: ['fade', 0.12] },
  peekCont: { in: null, out: null }, // 까꿍 캐릭터 — 다음 동작 클립으로 바로 이어질 때(끝 페이드 없음, 깜빡임 방지)
  shake: { in: null, out: ['fade', 0.12] }, // 까꿍 캐릭터의 이어지는 동작(같은 자리) — 앞 클립에서 끊김 없이 바로 // 까꿍 캐릭터 — 등장은 위치 키프레임(아래에서 쏙)으로, 사라질 땐 짧게
  bg: { in: ['fade', 0.3], out: ['fade', 0.3] }, // 사람 뒤 배경(behind) 영상 — 등장·사라짐·전환 모두 페이드 (사용자)
  // 카운트다운 타이머 숫자 — 원판(tools/card.swift 원 + 점선 테두리, spin 으로 회전) 가운데 흰 숫자가 1초마다 톡
  timerNum: { style: { ...BIG, italic: false, size: 150, shadow: false }, in: ['pop', 0.15], out: null },
  // 검정 카드 위 흰 큰 글씨 — 컷으로 바로, 1.35배에서 0.8초 동안 1배로 (3번 '그래서 만들었습니다', 카드 0.8초)
  card: { style: { ...BIG, italic: false, size: 130, shadow: false }, grow: [[0, 1.35, 'out'], [0.8, 1]], in: null, out: null }, // 컸다가 작아지며 꽂힘 (사용자)
  logo: { in: ['rise', 0.3], out: ['fade', 0.25] },
  dim: { in: ['fade', 0.15], out: ['fade', 0.15] },
  broll: { in: ['pop', 0.18], out: null },
  mg: { in: ['fade', 0.2], out: ['fade', 0.2] },
};

// ── 연출 레이어 순서 ── 아래부터: 모션그래픽 → B롤 → 어둡게 판 → 로고·그림 (글씨 트랙은 늘 그 위)
// 어둡게 판은 '뒤를 죽이고 앞을 살리는' 장치라 로고보다 반드시 아래. 트랙을 만든 순서대로 쌓으면 뒤늦게 생긴 어둡게 판 트랙이
// 먼저 생긴 로고 트랙을 덮는다. 계획을 적용할 때마다 이 순서로 다시 맞춘다.
export const LAYERS = ['t_mg', 't_fxb', 't_fxdim', 't_fxi'];
const layerOf = id => { const m = /^(t_[a-z]+?)(\d+)$/.exec(id); const r = m ? LAYERS.indexOf(m[1]) : -1; return r < 0 ? null : [r, Number(m[2])]; };
// tracks = [{id, kind}] 최종 순서 → 연출 트랙이 차지한 자리 안에서만 역할 순으로 다시 놓는 moveTrack ops (다른 트랙 자리는 그대로)
export function layerOps(tracks) {
  const vids = tracks.filter(t => t.kind === 'video'), slots = vids.map((t, i) => (layerOf(t.id) ? i : -1)).filter(i => i >= 0);
  const sorted = slots.map(i => vids[i]).sort((a, b) => { const x = layerOf(a.id), y = layerOf(b.id); return x[0] - y[0] || x[1] - y[1]; });
  const want = vids.map(t => t.id); slots.forEach((i, k) => (want[i] = sorted[k].id));
  if (want.every((id, i) => id === vids[i].id)) return [];
  return want.slice(1).map((id, i) => ({ op: 'moveTrack', id, after: want[i] })).filter(o => o.id !== 'main');
}

// ── 떨림(바들바들) 키프레임 ── base 값 주위를 amp 만큼 번갈아 흔든다 (step 초마다, 끝은 base). 그림·글씨 위치·각도 공용
export function jitterKf(base, amp, dur, step = 0.05) {
  const r = x => Math.round(x * 10000) / 10000, out = [];
  for (let t = 0, k = 0; t < dur - 1e-6; t += step, k++) out.push({ t: r(t), v: r(base + (k % 2 ? amp : -amp) * (k % 4 < 2 ? 1 : 0.6)), e: 'linear' });
  out.push({ t: r(dur), v: r(base), e: 'linear' });
  return out;
}

// ── 배지 가로 배치 ── 글자 길이가 달라도 배지 사이 간격이 같게
// 글씨 폭은 어림값: Pretendard 굵게 실측 한글 0.87em, 영문·숫자 0.56em, 공백 0.26em, 이모지 1.15em
export function textWidth(text, size) {
  let w = 0;
  for (const ch of text) w += /[\u3131-\uD79D]/.test(ch) ? 0.87 : /\s/.test(ch) ? 0.26 : /[\u{1F000}-\u{1FFFF}\u2600-\u27BF]/u.test(ch) ? 1.15 : /[A-Za-z0-9]/.test(ch) ? 0.56 : 0.4;
  return w * size;
}
export function rowX(texts, { size = 46, padding = 26, gap = 36, W = 1920, cx = 0.5 } = {}) {
  const ws = texts.map(t => textWidth(t, size) + 2 * padding);
  let x = cx * W - (ws.reduce((a, b) => a + b, 0) + gap * (ws.length - 1)) / 2;
  return ws.map(w => { const c = x + w / 2; x += w + gap; return Math.round((c / W) * 1000) / 1000; });
}

// ── 효과음 측정: 순간 최대 음량(LUFS)·소리 시작·가장 큰 지점 ──
function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args); let out = '', err = '';
    p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (err += d));
    p.on('close', c => (c === 0 ? resolve({ out, err }) : reject(new Error(err.slice(-500)))));
  });
}
export async function measureSfx(file) {
  // framelog=info: 프레임별 음량을 기본 로그 수준으로 찍는다 (verbose 로 하면 기본 출력에서 숨겨져 측정값이 비어 버린다)
  // apad: 순간 음량은 0.4초 창이라 그보다 짧은 효과음은 뒤에 무음을 붙여야 잴 수 있다
  const { err } = await run('ffmpeg', ['-nostats', '-i', file, '-filter_complex', 'apad=pad_dur=0.6,ebur128=framelog=info', '-f', 'null', '-']);
  let mMax = -Infinity, peakT = 0;
  for (const m of err.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+)/g)) { const v = Number(m[2]); if (v > mMax) { mMax = v; peakT = Number(m[1]); } }
  let onset = 0;
  for (const m of err.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+)/g)) { if (Number(m[2]) > mMax - 20) { onset = Math.max(0, Number(m[1]) - 0.4); break; } }
  // 측정 실패를 그냥 넘기면 볼륨이 최대치로 계산된다 — 반드시 멈춘다
  if (!Number.isFinite(mMax) || mMax < -70) throw new Error(`효과음 음량 측정 실패: ${file}`);
  return { mMax, peakT: Math.max(0, peakT - 0.2), onset };
}

const TRANSITION_IN = new Set(['zoom-in', 'zoom-out', 'whip-left', 'whip-right', 'fade', 'pop', 'rise']);

// ── 계획 ──
// 실행 옵션: --reset = 보호 기록 무시하고 전면 다시 / --add = 추가만 (있는 연출·메인 트랙은 그대로, 대본에 새로 쓴 것만 넣음) / --dry = 적용하지 않고 ops 출력
export const cliOptions = (argv = process.argv) => ({ reset: argv.includes('--reset'), add: argv.includes('--add'), dry: argv.includes('--dry') });
export class Plan {
  constructor(name, project, dir, { reset = false, add = false, dry = false } = {}) {
    this.add = add; this.dry = dry;
    this.name = name; this.p = project; this.ops = []; this.lanes = {}; this.made = new Set(project.tracks.map(t => t.id));
    this.clipIds = new Set(project.tracks.flatMap(t => t.clips.map(c => c.id)));
    this.sfxInfo = {}; this.dir = dir;
    this.manifestFile = path.join(dir, 'fx', 'manifest.json');
    const man = !reset && fs.existsSync(this.manifestFile) ? JSON.parse(fs.readFileSync(this.manifestFile, 'utf8')) : { clips: {}, deleted: [] };
    const fx = project.tracks.flatMap(t => t.clips).filter(c => c.id.startsWith('fx_'));
    // ① 사용자가 고친 것(지문이 달라짐)·이전에 고친 것은 보호  ② 기록에는 있는데 없는 것 = 사용자가 지운 것
    this.protected = new Set(fx.filter(c => man.clips[c.id] && (man.clips[c.id].user || man.clips[c.id].hash !== fingerprint(c))).map(c => c.id));
    this.deleted = new Set([...(man.deleted || []), ...Object.keys(man.clips).filter(id => !fx.some(c => c.id === id))]);
    // 추가 모드: 아무것도 지우지 않고, 이미 있는 클립 자리를 피해서 새 연출만 놓는다
    const old = add ? [] : fx.filter(c => !this.protected.has(c.id)).map(c => c.id);
    if (old.length) this.ops.push({ op: 'delete', ids: old });
    old.forEach(id => this.clipIds.delete(id));
    if (add) for (const t of project.tracks) {
      const m = /^(t_[a-z]+?)(\d+)$/.exec(t.id); if (!m) continue;
      const L = (this.lanes[m[1]] ||= []);
      while (L.length < Number(m[2])) L.push([]);
      L[Number(m[2]) - 1].push(...t.clips.map(c => [c.start, clipEnd(c)]));
    }
    this.skipped = [];
    this.main = [...project.tracks.find(t => t.id === 'main').clips].sort((a, b) => a.start - b.start);
    this.kfEdits = new Map(); // 메인 클립 id → 키프레임 (이번 계획에서 쌓은 것)
  }
  track(kind, id) { if (!this.made.has(id)) { this.ops.push({ op: 'addTrack', kind, id }); this.made.add(id); } return id; }
  lane(kind, base, start, end) {
    const L = (this.lanes[base] ||= []);
    let i = L.findIndex(spans => spans.every(([a, b]) => end <= a + 1e-3 || start >= b - 1e-3));
    if (i < 0) { L.push([]); i = L.length - 1; }
    L[i].push([start, end]);
    return this.track(kind, `${base}${i + 1}`);
  }
  effects(id, look, over = {}) {
    const [ie, id_] = over.in || look?.in || [], [oe, od] = over.out || look?.out || [];
    const set = {};
    if (ie) Object.assign(set, { inEffect: ie, fadeIn: id_ });
    if (oe) Object.assign(set, { outEffect: oe, fadeOut: od });
    if (Object.keys(set).length) this.ops.push({ op: 'update', id, set });
  }
  // 만들어도 되는 id 인가 (보호·삭제된 것은 건너뜀)
  // 시각이 없으면(사용자가 그 대사를 잘라냄 → 대본의 자막 찾기가 NaN) 그 연출만 건너뛴다 — 대본 전체가 멈추지 않게
  timed(id, ...ts) { if (ts.every(Number.isFinite)) return true; (this.untimed ||= []).push(id); return false; }
  allow(id) {
    if (!id.startsWith('fx_')) throw new Error(`연출 클립 id 는 fx_ 로 시작해야 합니다: ${id}`);
    if (this.add && this.clipIds.has(id)) return false; // 추가 모드: 이미 있는 것은 그대로
    if (this.protected.has(id) || this.deleted.has(id)) { this.skipped.push(id); return false; }
    if (this.clipIds.has(id)) throw new Error(`id 중복: ${id}`);
    this.clipIds.add(id);
    return true;
  }

  // 글씨 (강조 글씨·배지·이모지 공용). pos = {x, y, rotate, size, color, ...스타일 덮어쓰기}
  text(id, text, start, end, lookName, pos = {}, over = {}) {
    if (!this.timed(id, start, end) || !this.allow(id)) return id;
    const look = LOOKS[lookName]; if (!look) throw new Error(`모양 없음: ${lookName}`);
    const style = { ...look.style, ...pos, bg: { ...(look.style.bg || {}), ...(pos.bg || {}) } };
    this.ops.push({ op: 'addText', id, trackId: this.lane('text', 't_fx', start, end), text, start: r3(start), duration: r3(end - start), style });
    this.effects(id, look, over);
    if (look.grow && !over.in) this.ops.push({ op: 'update', id, set: { keyframes: {
      scale: look.grow.map(([t, v, e]) => ({ t, v, e: e || 'linear' })),
      opacity: [{ t: 0, v: 0, e: 'linear' }, { t: 0.1, v: 1, e: 'linear' }] } } });
    if (over.set) this.ops.push({ op: 'update', id, set: over.set });
    return id;
  }
  pill(id, text, start, end, color, pos = {}, over = {}) {
    return this.text(id, text, start, end, 'pill', { ...pos, bg: { color: COLORS[color] || color, ...(pos.bg || {}) }, ...(color === 'white' ? { color: '#111111' } : {}) }, over);
  }
  emoji(id, ch, start, end, pos = {}, over = {}) { return this.text(id, ch, start, end, 'emoji', pos, over); }

  // 이미지 (로고·어둡게 깔기). tf = {x, y, scale}, set = 그 밖의 속성 (radius, opacity, backdrop…)
  image(id, mediaId, start, end, lookName, tf, set = {}, base = 't_fxi') {
    if (!this.timed(id, start, end) || !this.allow(id)) return id;
    this.ops.push({ op: 'addClip', id, mediaId, start: r3(start), duration: r3(end - start), trackId: this.lane('video', base, start, end) });
    this.ops.push({ op: 'update', id, set: { transform: { x: 0.5, y: 0.5, scale: 1, ...tf }, ...set } });
    this.effects(id, LOOKS[lookName], {});
    return id;
  }
  // one thing 박스 — 영상의 one thing(무료 자료 받기) 안내. 화면 아래쪽 판에 혜택 한 줄 + 행동 두 줄, 왼쪽 위에 채널 캐릭터와 꼬리표.
  //   m = { box: 박스 그림 미디어(tools/card.swift, 판 1400×316 + 여백 25), character: 캐릭터 누끼 미디어 }
  //   head = 흰 한 줄(무엇을 주는지), body = 초록 두 줄(무엇을 하면 되는지, [핵심어] 밑줄), tag = 캐릭터 위 꼬리표
  //   위치는 1080p 기준 판 위쪽 y=top 에서 아래로 쌓는다. 위 공간(0~700px)은 제품 화면 몫.
  leadMagnet(id, start, end, { m, head, body, tag, top = 728, k }) {
    // 화면 크기를 따라간다 — 가로(롱폼 1920×1080)에선 예전과 같은 자리, 세로(쇼츠 1080×1920)에선 폭에 맞춰 줄인다(k).
    //   top = 판 위 끝(px). 위치는 판 기준으로 계산: 캐릭터는 판 왼쪽 끝 + 9px, 꼬리표는 그 위
    //   크기는 전부 'k=1 일 때 몇 px' 로 정하고, 이미지 scale 은 그 px ÷ 이 화면에 꽉 맞춘 크기로 바꾼다 (화면 비율을 곱하면 세로에서 2배로 커짐)
    const { width: W, height: H } = this.p.canvas, boxImgW = 1450, boxImgH = 366, plateH = 316, charH = 230;
    // 판 밖으로 튀어나온 캐릭터·꼬리표까지 한 덩어리로 보고 화면 안에 넣는다 — 판 폭만 맞추면 쇼츠에서 캐릭터가 잘린다
    const L = Math.max(691 + 115, 662.4 + (tag ? [...tag].length * 50 * 0.45 : 0)), R = boxImgW / 2, margin = W * 0.03;
    k ??= Math.min(1, (W - 2 * margin) / (L + R));
    const off = Math.max(0, L * k + margin - W / 2); // 왼쪽이 넘치면 덩어리째 오른쪽으로 민다 (롱폼은 0)
    const fitOf = id => { const md = this.p.media.find(x => x.id === id); return Math.min(W / md.width, H / md.height) * md.height; }; // scale 1 일 때 높이 px
    const ax = dx => r3(0.5 + (dx * k + off) / W), ay = py => r3(py / H);
    this.image(`${id}_box`, m.box, start, end, 'logo', { x: ax(0), y: ay(top + (plateH * k) / 2), scale: r3((boxImgH * k) / fitOf(m.box)) });
    // 로고: 판 왼쪽 위 모서리에. 가로로 긴 로고도 폭 300px(k=1) 안에 들어가게 맞춘다
    if (m.character) { const md = this.p.media.find(x => x.id === m.character), sc = Math.min(charH * k / fitOf(m.character), (300 * k) / (fitOf(m.character) * md.width / md.height)); this.image(`${id}_char`, m.character, start + 0.12, end, 'sticker', { x: ax(-560), y: ay(top - 6 * k), scale: r3(sc) }); }
    if (tag && m.character) this.text(`${id}_tag`, tag, start + 0.25, end, 'magnetTag', { x: ax(-662.4), y: ay(top - 128 * k), size: r3(50 * k) });
    this.text(`${id}_head`, head, start + 0.15, end, 'magnetHead', { x: ax(0), y: ay(top + 63 * k), size: r3(52 * k) });
    this.text(`${id}_body`, body, start + 0.35, end, 'magnetBody', { x: ax(0), y: ay(top + 199 * k), size: r3(76 * k) });
    return { head: start + 0.15, body: start + 0.35 };
  }
  // 시선 모으기: 화면 전체를 검정으로 덮는다(opacity). blur 를 주면 뒤를 흐려 날린다 (레퍼런스: 큰 모션그래픽 때 배경 블러)
  focus(id, dimMedia, start, end, { opacity = 0.5, blur = 0 } = {}) {
    return this.image(id, dimMedia, start, end, 'dim', {}, { opacity, ...(blur ? { backdrop: blur } : {}) }, 't_fxdim');
  }
  // 영상 일부 구간을 위 트랙에 덮는다 (B롤). 소리는 아래 원본에서 나오므로 음소거. in/out = 원본 초
  clip(id, mediaId, start, srcIn, srcOut, { tf = {}, look = 'broll', base = 't_fxb', set = {}, over = {} } = {}) {
    if (!this.timed(id, start) || !this.allow(id)) return id;
    this.ops.push({ op: 'addClip', id, mediaId, start: r3(start), in: r3(srcIn), out: r3(srcOut), trackId: this.lane('video', base, start, start + (srcOut - srcIn)) });
    this.ops.push({ op: 'update', id, set: { muted: true, transform: { x: 0.5, y: 0.5, scale: 1, ...tf }, ...set } });
    this.effects(id, LOOKS[look], over);
    return id;
  }
  // 영상 (모션그래픽 등) 전체
  video(id, mediaId, start, lookName, set = {}, base = 't_mg') {
    if (!this.timed(id, start) || !this.allow(id)) return id;
    const m = this.p.media.find(x => x.id === mediaId);
    this.ops.push({ op: 'addClip', id, mediaId, start: r3(start), trackId: this.lane('video', base, start, start + m.duration) });
    this.ops.push({ op: 'update', id, set: { muted: true, ...set } });
    this.effects(id, LOOKS[lookName], {});
    return id;
  }

  // 효과음: at 에 소리 시작(onset) 또는 가장 큰 지점(peak)이 오게 놓고, 순간 최대 lufs 가 되게 볼륨을 계산한다
  async sfx(id, mediaId, at, { align = 'onset', lufs = -33 } = {}) {
    if (!this.timed(id, at) || !this.allow(id)) return id;
    const m = this.p.media.find(x => x.id === mediaId);
    const file = path.isAbsolute(m.path) ? m.path : path.join(this.dir, m.path);
    const info = (this.sfxInfo[mediaId] ||= await measureSfx(file));
    const start = Math.max(0, at - (align === 'peak' ? info.peakT : info.onset));
    const volume = Math.min(4, Math.pow(10, (lufs - info.mMax) / 20));
    this.ops.push({ op: 'addClip', id, mediaId, start: r3(start), trackId: this.lane('audio', 't_sfx', start, start + m.duration) });
    this.ops.push({ op: 'update', id, set: { volume: Math.round(volume * 1000) / 1000 } });
    return id;
  }

  // 짧은 배경음 깔기: 소재의 [srcIn, srcIn+길이] 를 start~end 에, 앞뒤 페이드. 볼륨은 순간 최대 lufs 기준
  async bed(id, mediaId, start, end, { srcIn = 0, lufs = -30, fadeIn = 0.15, fadeOut = 0.5 } = {}) {
    if (!this.timed(id, start, end) || !this.allow(id)) return id;
    const m = this.p.media.find(x => x.id === mediaId);
    const file = path.isAbsolute(m.path) ? m.path : path.join(this.dir, m.path);
    const info = (this.sfxInfo[mediaId] ||= await measureSfx(file));
    const len = Math.min(end - start, m.duration - srcIn);
    this.ops.push({ op: 'addClip', id, mediaId, start: r3(start), in: r3(srcIn), out: r3(srcIn + len), trackId: this.lane('audio', 't_bgm', start, start + len) });
    this.ops.push({ op: 'update', id, set: { volume: Math.round(Math.min(4, Math.pow(10, (lufs - info.mMax) / 20)) * 1000) / 1000, fadeIn, fadeOut } });
    return id;
  }

  // ── 메인 트랙 (카메라·전환) — 키프레임으로 남긴다 ──
  // 메인 클립 정리: 지난 실행의 전환(소재가 같은 컷에 남은 반쪽 포함)을 지우고, 옛 'move' 무빙은 키프레임으로 옮긴다
  resetMain() {
    if (this.add) return;
    for (const c of this.main) {
      const set = {}, kf = this.kfOf(c);
      if (c.inEffect === 'move' && c.transformFrom && c.fadeIn > 0) {
        const to = { x: 0.5, y: 0.5, scale: 1, ...(c.transform || {}) }, from = { ...to, ...c.transformFrom };
        for (const [k, prop] of [['scale', 'transform.scale'], ['x', 'transform.x'], ['y', 'transform.y']]) {
          if (Math.abs(from[k] - to[k]) < 1e-6) continue;
          kf[prop] = setKeyframe(setKeyframe(kf[prop], 0, from[k], 'out'), r3(c.fadeIn), to[k]);
        }
        Object.assign(set, { inEffect: 'fade', fadeIn: 0, transformFrom: null });
      } else if (TRANSITION_IN.has(c.inEffect) && c.fadeIn > 0) Object.assign(set, { inEffect: 'fade', fadeIn: 0 });
      if (c.fadeOut > 0) Object.assign(set, { outEffect: 'fade', fadeOut: 0 });
      // 지난번 '빨려 들어가기' 키프레임은 transitionAt 이 같은 시각·같은 값으로 다시 넣어 덮어쓴다 (중복되지 않음)
      if (Object.keys(set).length) this.ops.push({ op: 'update', id: c.id, set });
    }
    // 위 앵글 트랙(t_angle*)에 transitionAt 이 함께 건 휩팬도 지운다 — 대본에서 전환을 빼면 같이 사라지게
    for (const t of this.p.tracks.filter(t => /^t_angle/.test(t.id))) for (const c of t.clips) {
      const set = {};
      if (/^whip/.test(c.inEffect || '') && c.fadeIn > 0) Object.assign(set, { inEffect: 'fade', fadeIn: 0 });
      if (/^whip/.test(c.outEffect || '') && c.fadeOut > 0) Object.assign(set, { outEffect: 'fade', fadeOut: 0 });
      if (Object.keys(set).length) this.ops.push({ op: 'update', id: c.id, set });
    }
  }
  kfOf(c) { if (!this.kfEdits.has(c.id)) this.kfEdits.set(c.id, structuredClone(c.keyframes || {})); return this.kfEdits.get(c.id); }
  // 카메라: 메인 클립(이미 나뉜 조각) 하나에 크기·위치 키프레임. moves = [{ t(클립 안 초), scale, x, y, e }]
  camera(clipId, moves) {
    if (this.add) return;
    if (!this.main.some(x => x.id === clipId)) return void (this.untimed ||= []).push(clipId); // 사용자가 지운 컷
    const c = this.main.find(x => x.id === clipId); if (!c) throw new Error(`메인 클립 없음: ${clipId}`);
    const kf = this.kfOf(c);
    for (const mv of moves) for (const [k, prop] of [['scale', 'transform.scale'], ['x', 'transform.x'], ['y', 'transform.y']]) {
      if (mv[k] == null) continue;
      kf[prop] = setKeyframe(kf[prop], r3(Math.max(0, Math.min(clipDuration(c), mv.t))), mv[k], mv.e || 'linear');
    }
  }
  // 시각 t 의 메인 트랙 경계를 찾아 전환을 건다 (클립 id 가 아니라 시각 — 사용자가 컷을 나눠도 엉뚱한 곳에 걸리지 않게)
  //   suck = 앞 화면이 끝에서 2배로 빨려 들어가고 뒤 화면이 2배에서 자리 잡는다 (크기 키프레임, ◆ 로 고칠 수 있음)
  //   whipL/whipR = 휩팬 (모션 블러가 있어 전환 효과로 둔다)
  transitionAt(t, kind, dur = 0.3) {
    if (this.add) return [];
    if (!Number.isFinite(t)) return [];
    const t0 = t;
    const i = this.main.findIndex((c, k) => k > 0 && Math.abs(c.start - t) < 0.02);
    if (i < 1) throw new Error(`경계 없음: ${t}`);
    const a = this.main[i - 1], b = this.main[i];
    if (kind === 'suck') {
      const ka = this.kfOf(a), kb = this.kfOf(b), da = clipDuration(a);
      const sa = kfValue({ ...a, keyframes: ka }, 'transform.scale', da - dur), sb = kfValue({ ...b, keyframes: kb }, 'transform.scale', dur);
      ka['transform.scale'] = setKeyframe(setKeyframe(ka['transform.scale'], r3(da - dur), sa, 'in'), r3(da), sa * 2);
      kb['transform.scale'] = setKeyframe(setKeyframe(kb['transform.scale'], 0, sb * 2, 'out'), r3(dur), sb);
      return [a.id, b.id];
    }
    const fx = { whipL: 'whip-left', whipR: 'whip-right', fade: 'fade' }[kind];
    if (!fx) throw new Error(`전환 없음: ${kind}`);
    this.ops.push({ op: 'update', id: a.id, set: { outEffect: fx, fadeOut: dur } }, { op: 'update', id: b.id, set: { inEffect: fx, fadeIn: dur } });
    // 메인 위에 덮인 다른 앵글(t_angle*: 카메라 위 화면 녹화 등)이 경계에서 끝나거나 시작하면 그 클립에도 같은 전환 —
    // 보이는 건 맨 위 화면이라, 메인에만 걸면 위 화면은 뚝 끊기고 전환이 반쪽만 보였다(3번 엔딩·직접 풀어 보기)
    const ids = [a.id, b.id];
    for (const t of this.p.tracks.filter(t => /^t_angle/.test(t.id))) for (const c of t.clips) {
      if (Math.abs(clipEnd(c) - t0) < 0.02) { this.ops.push({ op: 'update', id: c.id, set: { outEffect: fx, fadeOut: dur } }); ids.push(c.id); }
      if (Math.abs(c.start - t0) < 0.02) { this.ops.push({ op: 'update', id: c.id, set: { inEffect: fx, fadeIn: dur } }); ids.push(c.id); }
    }
    return ids;
  }

  async apply(note) {
    for (const [id, kf] of this.kfEdits) this.ops.push({ op: 'update', id, set: { keyframes: kf } });
    // 이번 계획으로 생길 트랙까지 넣은 최종 순서(비디오 새 트랙은 첫 텍스트 트랙 앞에 붙는다)로 레이어 순서를 맞춘다
    const final = this.p.tracks.map(t => ({ id: t.id, kind: t.kind }));
    for (const o of this.ops) if (o.op === 'addTrack') { const ft = final.findIndex(t => t.kind === 'text'); o.kind === 'video' && ft >= 0 ? final.splice(ft, 0, { id: o.id, kind: o.kind }) : final.push({ id: o.id, kind: o.kind }); }
    this.ops.push(...layerOps(final));
    if (this.dry) return { version: null, count: this.ops.length, skipped: this.skipped, untimed: this.untimed || [], ops: this.ops };
    const r = await api(this.name, 'POST', '/api/ops', { ops: this.ops, author: 'agent', note });
    // 보호 기록: 이번에 이 통로로 있는 연출 클립의 지문 (보호한 것은 user 표시 유지)
    const fx = r.project.tracks.flatMap(t => t.clips).filter(c => c.id.startsWith('fx_'));
    const man = { clips: Object.fromEntries(fx.map(c => [c.id, { hash: fingerprint(c), user: this.protected.has(c.id) }])), deleted: [...this.deleted] };
    fs.mkdirSync(path.dirname(this.manifestFile), { recursive: true });
    fs.writeFileSync(this.manifestFile, JSON.stringify(man, null, 1));
    // 대본에서 빠졌는데 '사용자가 고친 것'으로 보호돼 남은 연출 — 대본에서 지운 연출이 화면에 그대로 남는 걸 놓치지 않게 알린다
    //
    const asked = new Set(this.skipped), orphans = [...this.protected].filter(id => !asked.has(id));
    if (orphans.length) console.warn(`⚠ 대본에 없는데 보호돼 남은 연출 ${orphans.length}개: ${orphans.join(', ')} — 일부러 둔 게 아니면 delete`);
    return { version: r.project?.version, count: this.ops.length, skipped: this.skipped, untimed: this.untimed || [], orphans };
  }
}

// 미디어 준비: 경로로 찾고 없으면 가져온다 (copy = 프로젝트 media 폴더로 복사)
export async function ensureMedia(name, file, { copy = false } = {}) {
  const { project } = await api(name, 'GET', '/api/project');
  const base = path.basename(file);
  const found = project.media.find(m => m.name === base);
  if (found) return found.id;
  if (!fs.existsSync(file)) throw new Error(`파일 없음: ${file}`);
  const m = await api(name, 'POST', '/api/import-path', { path: file, copy, author: 'agent' });
  return m.id;
}

// ※ 2026-10-26부터 서버가 에이전트 편집마다 자동으로 한다(shared/fxmanifest.mjs adoptAgentEdit). 이건 서버 밖에서 바뀐 경우의 수동 복구용.
// 도구가 바꾼 것 인정 — 구간 배속(retimeRange)처럼 사람이 아니라 도구가 연출 클립의 길이·키프레임을 바꾼 직후에 부른다.
// 지문이 달라졌어도 '사용자 표시'가 없는 연출 클립은 지문을 지금 상태로 새로 적는다 → 다음 대본 실행이 '사용자가 고친 것'으로 오해해
// 보호(=대본을 고쳐도 안 바뀜)하지 않게. 손 편집과 섞이지 않게 순서를 지킨다: 대본 한 번 실행(그때까지의 손 편집은 user 표시) → 도구 편집 → 바로 이것.
// 실행: node tools/fx.mjs adopt --project <이름>
export async function adoptToolEdits(name) {
  const { project } = await api(name, 'GET', '/api/project');
  const { projectDir } = await api(name, 'GET', '/api/info');
  const file = path.join(projectDir, 'fx', 'manifest.json');
  if (!fs.existsSync(file)) return 0;
  const man = JSON.parse(fs.readFileSync(file, 'utf8'));
  let n = 0;
  for (const c of project.tracks.flatMap(t => t.clips)) {
    const e = man.clips[c.id];
    if (!e || e.user) continue;
    const h = fingerprint(c);
    if (h !== e.hash) { e.hash = h; n++; }
  }
  fs.writeFileSync(file, JSON.stringify(man, null, 1));
  return n;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === 'adopt') {
  const i = process.argv.indexOf('--project');
  if (i < 0) { console.error('사용법: node tools/fx.mjs adopt --project <이름>'); process.exit(1); }
  console.log(`도구 편집 인정: 연출 클립 ${await adoptToolEdits(process.argv[i + 1])}개 지문 갱신`);
}


// 연출 대본 도중에 쓰는 소재를 프로젝트에 넣고 Plan 이 아는 목록에도 올린다 (Plan 은 시작할 때의 소재 목록만 안다)
export async function planMedia(P, file) {
  const id = await ensureMedia(P.name, file);
  if (!P.p.media.some(m => m.id === id)) P.p.media.push((await api(P.name, 'GET', '/api/project')).project.media.find(m => m.id === id));
  return id;
}

// ── 효과음 역할 ── 패키지에는 소리가 없다. '내 영상/내 효과음/<이름>.mp3' 가 있으면 넣고, 없으면 건너뛴다(효과음 가이드.pdf).
//   크기는 파일을 재서 계산한다(대사보다 약 8LU 작게). lufs = 순간 최대 기준
export const SFX_ROLES = {
  pop: { names: ['팝'], lufs: -36 }, soft: { names: ['작은팝', '팝'], lufs: -37 },
  whoosh: { names: ['쉭'], lufs: -36, align: 'peak' }, swish: { names: ['휘익', '쉭'], lufs: -33, align: 'peak' }, suck: { names: ['후욱', '쉭'], lufs: -33, align: 'peak' },
  ding: { names: ['띠링'], lufs: -35 }, drum: { names: ['둥'], lufs: -33 }, stinger: { names: ['두둥', '둥'], lufs: -33 },
  click: { names: ['클릭'], lufs: -33 }, wrong: { names: ['삐삑'], lufs: -35 }, tick: { names: ['째깍'], lufs: -33 }, question: { names: ['물음표'], lufs: -35 }, aha: { names: ['깨달음'], lufs: -35 },
};

// ── 연출 대본의 손잡이 ── 대본은 export default async function (S) { ... } 하나다. 경로·id·시각 찾기·소리는 여기서 처리한다.
export async function openScript(name, options = cliOptions()) {
  const { project } = await api(name, 'GET', '/api/project');
  const info = await api(name, 'GET', '/api/info');
  const { workflow } = await api(name, 'GET', '/api/workflow');
  const P = new Plan(name, project, info.projectDir, options);
  const roles = workflow.brief?.mediaRoles || {};
  const caps = project.tracks.find(t => t.id === 't_captions')?.clips ?? [];
  const squeeze = s => (s || '').replace(/\s+/g, '');
  const cap = text => caps.find(c => c.text === text) || caps.find(c => squeeze(c.text).includes(squeeze(text)));
  const At = text => cap(text)?.start ?? NaN, End = text => { const c = cap(text); return c ? c.start + c.duration : NaN; };
  const word = (text, w) => { const c = cap(text); if (!c) return NaN; const i = c.text.indexOf(w); if (i < 0) throw new Error(`'${w}' 없음: ${c.text}`); return c.start + 0.05 + (i / c.text.length) * (c.duration - 0.05); };
  const seen = new Map(), lacking = new Set(), capGone = new Set(), capEnd = new Map();
  const sid = (text, base = 'fx_t') => { const n = seen.get(text) || 0; seen.set(text, n + 1); return `${base}_${crypto.createHash('sha1').update(text + (n ? `#${n}` : '')).digest('hex').slice(0, 6)}`; };
  P.track('video', 't_fxb1'); P.track('video', 't_mg1'); P.track('video', 't_fxdim1'); P.track('video', 't_fxi1');
  P.resetMain();
  // 지난번 박스 때문에 숨긴 자막을 되살린다. 이번 대본의 박스가 다시 숨긴다
  if (!options.add) for (const c of caps) if (c.opacity === 0) P.ops.push({ op: 'update', id: c.id, set: { opacity: 1 } });
  const dim = await planMedia(P, BLACK);
  const mainEnd = () => Math.max(0, ...P.main.filter(c => c.id !== 'end_card').map(clipEnd)); // 본편 끝 (최종 화면 제외)
  const C = { x: 0.5, y: 0.46 };

  const sound = async (role, at, over = {}) => {
    if (!role) return null;
    const r = SFX_ROLES[role]; if (!r) throw new Error(`효과음 역할 없음: ${role}`);
    const file = findSound(r.names); if (!file) { lacking.add(r.names[0]); return null; }
    const id = await planMedia(P, file);
    return P.sfx(`fx_s_${role}_${Math.round(at * 100)}`, id, at, { align: r.align || 'onset', lufs: r.lufs, ...over });
  };
  // 가운데 큰 글씨 하나 + 뒤 어둡게. look = 'clean'(기본. 핵심어는 [ ] 로 감싸면 강조색) | 'neon'(굵은 테두리) | 'glow'(흰 기울임) — 뒤 둘은 사용자가 원할 때만
  const say = async (look, text, a, b, { dim: d = 0.5, blur = 0, pos = {}, sfx = 'whoosh', idFrom = text } = {}) => {
    const id = sid(idFrom);
    if (d) P.focus(`${id}_dim`, dim, a - 0.05, b, { opacity: d, blur });
    P.text(id, text, a, b, look, { ...C, ...pos });
    await sound(sfx, a);
    return id;
  };
  // 목록: 말에 맞춰 알약이 하나씩. items = [{ text, at, color }]
  const pills = async (items, end, { y = 0.2, size = 46 } = {}) => {
    const xs = rowX(items.map(i => i.text), { size, W: P.p.canvas.width });
    for (const [k, it] of items.entries()) { P.pill(sid(it.text, 'fx_p'), it.text, it.at, end, it.color || 'purple', { x: xs[k], y, size }); await sound('pop', it.at); }
  };
  const term = async (title, body, a, b) => { P.text(sid(title, 'fx_term'), `[${title}]\n${body}`, a, b, 'note'); await sound('soft', a); };
  const toast = async (text, a, b) => { P.text(sid(text, 'fx_toast'), text, a, b, 'toast'); await sound('ding', a); };
  const logo = async (file, a, b, { x = 0.5, y = 0.5, scale = 0.25, radius = 0 } = {}) => P.image(sid(path.basename(file) + a, 'fx_logo'), await planMedia(P, file), a, b, 'logo', { x, y, scale }, radius ? { radius } : {});
  const broll = async (file, a, srcIn, srcOut, { scale = 0.62, radius = 0.02, x = 0.5, y = 0.5, sfx = 'pop', ...rest } = {}) => { const id = await planMedia(P, file); P.clip(sid(`${path.basename(file)}${a}`, 'fx_b'), id, a, srcIn, srcOut, { tf: { x, y, scale }, set: { radius }, ...rest }); await sound(sfx, a); };
  // 모션그래픽 영상을 화면 전체에 덮는다. 말소리는 그 아래로 계속 들린다
  const motion = async (file, a, { sfx = 'whoosh' } = {}) => { const id = await planMedia(P, file); P.video(sid(`${path.basename(file)}${a}`, 'fx_mg'), id, a, 'mg'); await sound(sfx, a); };
  const card = async (text, a, b) => { const id = sid(text, 'fx_card'); P.focus(`${id}_dim`, dim, a, b, { opacity: 1 }); P.text(id, text, a, b, 'card', C); await sound('stinger', a); };
  const behind = async (text, a, b, pos = {}) => { P.text(sid(text), text, a, b, 'clean', { x: 0.5, y: 0.27, size: 230, weight: 900, ...pos }, { set: { behind: true } }); await sound('drum', a); };
  // 카운트다운 타이머: a 부터 n 초
  const timer = async (a, n, { x = 0.5, y = 0.5 } = {}) => {
    const file = path.join(BRAND_DIR, 'timer_disc.png');
    if (!fs.existsSync(file)) await runBin(await swiftTool('card'), [file, '300', '300', '150', '#121413', '0.9', COLORS.red, '8', '10', '22,16']);
    P.image('fx_timer_disc', await planMedia(P, file), a, a + n, null, { x, y, scale: 0.28 }, { spin: 0.25 });
    for (let k = 0; k < n; k++) P.text(`fx_timer_${k}`, String(n - k), a + k, a + k + 1, 'timerNum', { x, y, size: 120 });
    await sound('tick', a);
  };
  // 시청자가 할 행동 하나. 앞, 중간, 끝에 같은 모양으로 세 번. k = 1, 2, 3
  const oneThing = async (k, a, b, { head = BRAND.ctaHead, body = BRAND.ctaBody, tag = BRAND.ctaTag } = {}) => {
    if (!head || !body) throw new Error('one thing 글귀가 없습니다. brand.json 의 ctaHead, ctaBody 를 채우세요');
    const box = path.join(BRAND_DIR, 'one_thing_box.png');
    if (!fs.existsSync(box) || fs.statSync(box).mtimeMs < fs.statSync(path.join(BRAND_DIR, 'brand.json')).mtimeMs) await runBin(await swiftTool('card'), [box, '1400', '316', '36', '#121413', '0.88', COLORS.neon, '7', '18']);
    const m = { box: await planMedia(P, box), character: BRAND.logoPath && fs.existsSync(BRAND.logoPath) ? await planMedia(P, BRAND.logoPath) : null };
    if (!Number.isFinite(a) || !Number.isFinite(b)) { (P.untimed ||= []).push(`one thing ${k}`); return; }
    // 박스가 뜨는 동안 볼 곳은 박스 하나다. 박스에 대부분 덮이는 자막은 숨기고(지우지 않는다. 시각 찾기, 대사 읽기, 쇼츠 자막이 계속 쓴다),
    // 조금만 걸치는 자막은 건드리지 않고 박스가 그 자막을 피해 뜨고 내린다.
    if (!P.add) for (const c of [...caps].sort((x, y) => x.start - y.start)) {
      const e = c.start + c.duration, inside = Math.min(b, e) - Math.max(a, c.start);
      if (inside <= 0.02) continue;
      if (inside >= c.duration * 0.5) P.ops.push({ op: 'update', id: c.id, set: { opacity: 0 } });
      else if (c.start < a) a = e;
      else b = c.start;
    }
    const t = P.leadMagnet(`fx_one${k}`, a, b, { m, head, body, tag });
    await sound('ding', t.body);
  };
  // 엔딩 CTA: 뒤를 흐리고 어둡게 → 질문 한 줄 → 회사 이름 → 좋아요, 구독, 알림 배지
  const cta = async (a, end, { ask = '소식 놓치고 싶지 않다면?', name = BRAND.name } = {}) => {
    P.focus('fx_cta_dim', dim, a, end, { opacity: 0.6, blur: 16 });
    P.text('fx_cta1', ask, a + 0.1, end, 'clean', { x: 0.5, y: 0.28, size: 60, weight: 600 });
    P.text('fx_cta2', name, a + 0.6, end, 'clean', { x: 0.5, y: 0.45, size: 130, weight: 800, letterSpacing: -4, color: COLORS.leaf });
    const row = [['👍', '좋아요', 'blue'], ['▶', '구독', 'red'], ['🔔', '알림', 'orange']], xs = rowX(row.map(r => `${r[0]} ${r[1]}`), { size: 58, W: P.p.canvas.width, gap: 44 });
    for (const [i, [em, lb, col]] of row.entries()) { const t = a + 1.2 + i * 0.45; P.pill(`fx_cta_b${i}`, `${em} ${lb}`, t, end, col, { x: xs[i], y: 0.64, size: 58 }); await sound('click', t + 0.12); }
  };
  // 최종 화면 5초: 본편 뒤 검정 + 위쪽 문구(유튜브 추천 영상 자리). 브금 파일이 있으면 깐다
  const endCard = async ({ text = BRAND.endText, seconds = 5 } = {}) => {
    const existing = P.main.find(c => c.id === 'end_card');
    const at = existing ? existing.start : mainEnd();
    if (!existing) { P.ops.push({ op: 'addClip', id: 'end_card', mediaId: dim, trackId: 'main', start: r3(at), duration: seconds }); }
    P.ops.push({ op: 'update', id: 'end_card', set: { inEffect: 'fade', fadeIn: 0.3 } });
    P.text('fx_end_text', text, at + 0.3, at + seconds, 'clean', { x: 0.5, y: 0.18, size: 84, letterSpacing: -3 });
    const bgm = findBgm();
    if (bgm) { const id = await planMedia(P, bgm), len = P.p.media.find(x => x.id === id).duration; await P.bed('fx_bgm_end', id, at, at + seconds, { srcIn: len > 40 ? 30 : 0, lufs: -30, fadeIn: 0.3, fadeOut: 1 }); }
    return at;
  };
  // 메인 트랙 경계 찾기 (전환은 경계에만 걸린다)
  const cutNear = (t, tol = 1.2) => { const c = P.main.filter((_, i) => i > 0).sort((a, b) => Math.abs(a.start - t) - Math.abs(b.start - t))[0]; return c && Math.abs(c.start - t) <= tol ? c.start : NaN; };
  const transition = async (t, kind = 'whipL', sfx) => { const at = cutNear(t); if (!Number.isFinite(at)) { (P.untimed ||= []).push(`전환 ${t}`); return; } P.transitionAt(at, kind, kind === 'suck' ? 0.25 : 0.3); await sound(sfx || (kind === 'suck' ? 'suck' : 'whoosh'), at); };
  // 카메라 무빙 자동: 카메라 컷에서 every 초마다 문장 머리에서 거리를 바꾸고(1.0 ↔ 1.2), 그동안 천천히 민다(+0.05). punch = 답, 결론에서 펀치인 할 시각들
  const autoCamera = ({ every = 11, punch = [] } = {}) => {
    const isCam = c => { const m = P.p.media.find(x => x.id === c.mediaId); return m?.type === 'video' && roles[(m.name || '').normalize('NFC')] !== 'screen'; };
    const push = dt => r3(0.05 * Math.min(1, dt / every));
    // 시간은 클립마다 새로 세지 않고 타임라인 전체로 센다. 컷이 짧아도 거리가 바뀌게
    let near = false, last = -Infinity;
    for (const c of P.main.filter(isCam).sort((x, y) => x.start - y.start)) {
      const d = clipDuration(c); if (d < 0.5) continue;
      if (c.start - last >= every) { if (last > -Infinity) near = !near; last = c.start; }
      let z = near ? 1.2 : 1.0, from = 0;
      const moves = [{ t: 0, scale: z }];
      for (const t of caps.map(x => x.start - c.start).filter(t => t > 0.6 && t < d - 0.6).sort((x, y) => x - y)) {
        if (c.start + t - last < every) continue;
        moves.push({ t: t - 0.034, scale: r3(z + push(t - from)) });
        near = !near; z = near ? 1.2 : 1.0; from = t; last = c.start + t;
        moves.push({ t, scale: z });
      }
      moves.push({ t: d, scale: r3(z + push(d - from)) });
      for (const at of punch) { const t = at - c.start; if (t > 0.2 && t < d - 0.2) moves.push({ t: t - 0.15, scale: z }, { t, scale: 1.38 }); }
      P.camera(c.id, moves.sort((x, y) => x.t - y.t));
    }
  };
  const apply = async note => {
    const r = await P.apply(note);
    if (lacking.size) console.log(`  (효과음 파일 없음, 건너뜀: ${[...lacking].join(', ')} — 효과음 가이드.pdf 참고)`);
    return r;
  };
  return { P, brand: BRAND, roles, COLORS, At, End, word, sound, say, pills, term, toast, logo, broll, motion, card, behind, timer, oneThing, cta, endCard, cutNear, transition, autoCamera, mainEnd, dim, apply, caps };
}
