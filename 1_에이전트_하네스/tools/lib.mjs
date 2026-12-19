// 도구 공용 통로 — 서버 호출, 브랜드 읽기, 외부 프로그램 실행, 글씨 그림 채우기.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BRAND_FILE, BRAND_DIR, BIN_DIR, SFX_DIR, BGM_DIR } from '../../2_GUI/paths.mjs';
import { textCacheKey } from '../../2_GUI/shared/ops.mjs';
import { DEFAULT_FONT } from '../../2_GUI/shared/fonts.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ASSETS = path.resolve(HERE, '../assets');
export const BLACK = path.join(ASSETS, 'black_1920x1080.png');
export const BASE = `http://127.0.0.1:${process.env.EDITOR_PORT || 4870}`;

export async function api(project, method, p, body) {
  const url = BASE + p + (project ? `${p.includes('?') ? '&' : '?'}project=${encodeURIComponent(project)}` : '');
  let res;
  try { res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error(`편집기 서버가 꺼져 있습니다. 먼저 'node cli.mjs start' 를 실행하세요.`); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

export function run(bin, args, { input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', e => reject(new Error(`${bin} 를 실행할 수 없습니다. 'node cli.mjs doctor' 로 설치를 확인하세요. (${e.message})`)));
    p.on('close', code => (code === 0 ? resolve({ out: Buffer.concat(out), err: Buffer.concat(err).toString() }) : reject(new Error(`${bin} 실패(${code}): ${Buffer.concat(err).toString().slice(-600)}`))));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

// ── 브랜드 ── '내 영상/브랜드/brand.json' 한 곳. 없으면 기본값으로 돌되 제작 시작 때 brand-setup 이 먼저 채운다.
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbHex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const luminance = rgb => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; const [r, g, b] = rgb.map(f); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
// 강조 글씨는 검정 테두리와 함께 영상 위에 뜬다. 브랜드 색이 어두우면(남색, 짙은 초록) 테두리에 묻히므로
// 같은 색상을 유지한 채 채도와 명도를 올린다. 흰색을 섞으면 회색이 되어 강조가 안 된다.
const rgbHsl = ([r, g, b]) => { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn; if (!d) return [0, 0, l]; const s = d / (1 - Math.abs(2 * l - 1)); const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [h * 60, s, l]; };
const hslRgb = ([h, s, l]) => { const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2; const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]; return [r, g, b].map(v => (v + m) * 255); };
export function accentOf(hex, min = 0.3) {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex || '')) return '#ffd23f';
  const rgb = hexRgb(hex);
  if (luminance(rgb) >= min) return hex.toLowerCase();
  let [h, s, l] = rgbHsl(rgb);
  s = Math.max(s, 0.85);
  for (let i = 0; i < 40 && luminance(hslRgb([h, s, l])) < min; i++) l = Math.min(0.92, l + 0.02);
  return rgbHex(hslRgb([h, s, l]));
}
export function loadBrand() {
  const b = fs.existsSync(BRAND_FILE) ? JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8')) : {};
  return { name: '', color: '#ffd23f', logo: '', customer: '', offer: '', ctaHead: '', ctaBody: '', ctaTag: '', endText: '다음 영상도 놓치지 마세요', terms: '', fontTitle: DEFAULT_FONT.title, fontBody: DEFAULT_FONT.body, ...b, accent: accentOf(b.color), exists: fs.existsSync(BRAND_FILE), logoPath: b.logo ? path.join(BRAND_DIR, b.logo) : null };
}

// ── 스위프트 도구 ── 처음 쓸 때 한 번만 컴파일 ('내 영상/.bin')
export async function swiftTool(name) {
  const src = path.join(HERE, `${name}.swift`), bin = path.join(BIN_DIR, name);
  if (fs.existsSync(bin) && fs.statSync(bin).mtimeMs >= fs.statSync(src).mtimeMs) return bin;
  fs.mkdirSync(BIN_DIR, { recursive: true });
  await run('swiftc', ['-O', src, '-o', bin]);
  return bin;
}

// ── 사용자가 가져온 효과음·브금 ── 패키지에는 없다. '내 효과음/<이름>.mp3' 처럼 넣으면 쓴다(효과음 가이드.pdf)
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aif', '.aiff'];
export function findSound(names) {
  if (!fs.existsSync(SFX_DIR)) return null;
  const files = fs.readdirSync(SFX_DIR).map(f => [f.normalize('NFC'), f]);
  for (const n of names) for (const [nf, f] of files) if (AUDIO_EXT.includes(path.extname(nf).toLowerCase()) && path.basename(nf, path.extname(nf)) === n) return path.join(SFX_DIR, f);
  return null;
}
export function findBgm() {
  if (!fs.existsSync(BGM_DIR)) return null;
  const f = fs.readdirSync(BGM_DIR).filter(x => AUDIO_EXT.includes(path.extname(x).toLowerCase())).sort()[0];
  return f ? path.join(BGM_DIR, f) : null;
}

// ── 크롬 ──
export const findChrome = () => process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(p => fs.existsSync(p));

// ── 글씨 그림 채우기 ── 글씨는 브라우저가 그려 서버에 올린다. 편집기 화면이 안 열려 있어도 자막이 완성본에서 빠지지 않게 보이지 않는 크롬으로 채운다.
export async function ensureTextCache(project, { timeout = 180000 } = {}) {
  const { project: p } = await api(project, 'GET', '/api/project');
  const clips = p.tracks.flatMap(t => t.clips).filter(c => c.type === 'text');
  if (!clips.length) return 0;
  const keys = [...new Set(clips.map(c => textCacheKey(c, p.canvas)))];
  const missing = async () => (await api(project, 'POST', '/api/textcache/missing', { keys })).missing.length;
  let left = await missing();
  if (!left) return 0;
  const first = left;
  // 화면이 열려 있으면 잠깐 사이 채워진다
  for (let i = 0; i < 6 && left; i++) { await new Promise(r => setTimeout(r, 500)); left = await missing(); }
  if (!left) return first;
  const chrome = findChrome();
  if (!chrome) throw new Error(`글씨 그림 ${left}개가 비어 있습니다. 편집기 화면을 브라우저에 열어 두거나 Chrome 을 설치하세요.`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'somocut-text-'));
  const ch = spawn(chrome, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--window-size=1280,800', `${BASE}/?project=${encodeURIComponent(project)}&bg=1`], { stdio: 'ignore' });
  try {
    const until = Date.now() + timeout;
    while (left && Date.now() < until) { await new Promise(r => setTimeout(r, 800)); left = await missing(); }
    if (left) throw new Error(`글씨 그림 ${left}개를 만들지 못했습니다.`);
    return first;
  } finally {
    ch.kill();
    await new Promise(r => { if (ch.exitCode != null) return r(); ch.once('close', r); setTimeout(r, 3000); });
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더는 시스템이 치운다 */ }
  }
}

// ── 프레임 재기 ── 그림 파일 → 밝기(0~1) 분포
export async function lumaStats(file, rect) {
  const crop = rect ? [`crop=iw*${rect.w}:ih*${rect.h}:iw*${rect.x}:ih*${rect.y}`] : [];
  const { out } = await run('ffmpeg', ['-v', 'error', '-i', file, '-vf', [...crop, 'scale=320:-2', 'format=gray'].join(','), '-f', 'rawvideo', '-frames:v', '1', '-']);
  const a = Float32Array.from(out, v => v / 255).sort();
  const q = p => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { mean: a.reduce((s, v) => s + v, 0) / a.length, p01: q(0.01), p50: q(0.5), p99: q(0.99), clip: a.filter(v => v >= 0.98).length / a.length };
}

// 소재 소리 재기: 잡음 바닥(말 없는 곳)과 말소리 크기(dB). sound, footage 공용
export async function floorAndSpeech(file) {
  const { out } = await run('ffmpeg', ['-v', 'error', '-t', '600', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-']);
  const pcm = new Int16Array(out.buffer, out.byteOffset, out.length >> 1), hop = 1600, db = [];
  for (let i = 0; i + hop <= pcm.length; i += hop) { let s = 0; for (let j = i; j < i + hop; j++) s += pcm[j] * pcm[j]; db.push(10 * Math.log10(s / hop / (32768 * 32768) + 1e-12)); }
  db.sort((a, b) => a - b);
  return { floor: db[Math.floor(db.length * 0.1)], speech: db[Math.floor(db.length * 0.75)] };
}

export const opt = (argv, name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
export const has = (argv, name) => argv.includes(`--${name}`);
export const tc = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
export const r3 = n => Math.round(n * 1000) / 1000;
export const nfc = s => String(s).normalize('NFC');
export const execBg = (bin, args) => execFile(bin, args, () => {});
