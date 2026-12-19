#!/usr/bin/env node
// HTML 모션그래픽 → mp4. 페이지가 window.renderAt(t) 로 t초 장면을 그리면, 프레임마다 호출해 캡처한다(실시간 재생이 아니라 결정적 렌더).
// 사용: node tools/html2video.mjs <page.html> <out.mp4> --dur 6.2 [--fps 30] [--size 1080x1920] [--cues '{"a":1.2}']
//  - cues 는 페이지 주소의 #해시(JSON)로 전달된다 → 말(단어) 타이밍에 맞춘 애니메이션
//  - --png [--at 초]: 그 시각 한 장을 투명 배경 PNG 로 (<out> = .png). 영상 위에 겹칠 판·구멍 뚫린 화면용
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadBrand } from './lib.mjs';
import { pageFontCss } from '../../2_GUI/userfonts.mjs';
import { KIT_FONT } from '../../2_GUI/shared/fonts.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const [page, out] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
if (!page || !out) { console.error('사용: node tools/html2video.mjs <page.html> <out.mp4> --dur 초 [--fps 30] [--size 1080x1920] [--cues JSON]'); process.exit(1); }
const DUR = Number(opt('dur', 5)), FPS = Number(opt('fps', 30));
const [W, H] = opt('size', '1080x1920').split('x').map(Number);
const CUES = opt('cues', '{}');
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(p => fs.existsSync(p));
if (!CHROME) { console.error('Chrome 을 찾을 수 없습니다 (CHROME 환경변수로 경로 지정)'); process.exit(1); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9400 + Math.floor(Math.random() * 400);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'h2v-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--allow-file-access-from-files', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
// Chrome 이 완전히 꺼진 뒤 임시 프로필을 지운다 (꺼지는 중에 지우면 ENOTEMPTY)
const cleanup = () => { try { chrome.kill('SIGKILL'); } catch {} try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} };
process.on('exit', cleanup);

let targets;
for (let i = 0; i < 60 && !targets; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { await sleep(200); } }
const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
await new Promise(r => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') console.error('[페이지 오류]', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async expr => { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'eval 실패'); return r.result?.result?.value; };

await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `${pathToFileURL(path.resolve(page)).href}#${encodeURIComponent(CUES)}` });
for (let i = 0; i < 100; i++) { if (await evalJs('typeof window.renderAt === "function" && document.readyState === "complete"').catch(() => false)) break; await sleep(100); }
// 그래픽도 큰 글씨 글꼴과 같게 (kit.css 에 적힌 글꼴은 Paperlogy)
const titleFont = loadBrand().fontTitle;
if (titleFont !== KIT_FONT) await evalJs(`(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(pageFontCss(titleFont))}; document.head.append(s); return Promise.all([400, 800].map(w => document.fonts.load(w + ' 40px ' + ${JSON.stringify(JSON.stringify(titleFont))}))).then(() => true); })()`);
await evalJs('document.fonts.ready.then(() => true)');

if (argv.includes('--png')) {
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  await evalJs(`window.renderAt(${Number(opt('at', 0)).toFixed(4)})`);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
  fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
  console.log(`✓ ${out}  (${W}x${H}, 투명 배경)`);
  ws.close(); chrome.kill(); await new Promise(r => chrome.once('exit', r)); cleanup(); process.exit(0);
}

const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const frames = Math.round(DUR * FPS);
for (let f = 0; f < frames; f++) {
  await evalJs(`window.renderAt(${(f / FPS).toFixed(4)})`);
  const shot = await send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: W, height: H, scale: 1 } });
  if (!ff.stdin.write(Buffer.from(shot.result.data, 'base64'))) await new Promise(r => ff.stdin.once('drain', r));
  if (f % 30 === 0) process.stdout.write(`  ${path.basename(out)} ${Math.round((f / frames) * 100)}%\r`);
}
ff.stdin.end();
await new Promise(r => ff.on('close', r));
console.log(`✓ ${out}  (${frames}프레임, ${DUR}s)`);
ws.close(); chrome.kill(); await new Promise(r => chrome.once('exit', r)); cleanup(); process.exit(0);
