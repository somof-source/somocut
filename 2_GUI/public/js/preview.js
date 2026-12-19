// 미리보기 합성기 + 재생 시계 + 캔버스 위 직접 조작(이동/크기)
import { store, subscribe, setPlayhead, effective, select, override, clearOverride, dispatch, timecode, mediaUrl, emit, toast, withProject } from './store.js';
import { clipEnd, clipSpeed, sourceAt, clipTransform, findMedia, projectDuration, textStyle } from '/shared/ops.mjs';
import { colorGL } from './gl.js';
import { fillCleanup } from '/shared/cleanup.mjs';
import { skinKey } from '/shared/skin.mjs';
import { drawText, layoutText, fontWeight } from './text.js';
import { transitionState, WHIP_BLUR, isBurst, burstState } from '/shared/transitions.mjs';
import { clipAt, hasKf, kfValue, setKeyframe } from '/shared/keyframes.mjs';
import * as audio from './audio.js';
import { behindOn, matteKey, matteWindow } from '/shared/behind.mjs';

const canvas = document.getElementById('previewCanvas');
const stage = document.getElementById('stage');
const ctx = canvas.getContext('2d');
const playBtn = document.getElementById('btnPlay');
const tcCur = document.getElementById('tcCur'), tcTotal = document.getElementById('tcTotal');

const els = new Map();     // clipId → <video>/<audio>
const images = new Map();  // mediaId → <img>
let dirty = true;
let clock = null;          // { wall, t } 재생 시작 기준점
let boxes = [];            // 이번 프레임에 그려진 클립 영역 (위쪽 레이어가 뒤) — 클릭 판정용

const visibleTracks = () => store.project.tracks.filter(t => t.kind !== 'audio' && !t.hidden);
const isActive = (c, t) => t >= c.start - 1e-4 && t < clipEnd(c) - 1e-4;

function mediaEl(clip) {
  let el = els.get(clip.id);
  if (el && el.dataset.media === clip.mediaId) return el;
  el?.pause();
  const m = findMedia(store.project, clip.mediaId);
  el = document.createElement(m.type === 'audio' ? 'audio' : 'video');
  el.src = mediaUrl(m.id);
  el.preload = 'auto';
  el.playsInline = true;
  el.dataset.media = m.id;
  el.addEventListener('seeked', () => (dirty = true));
  el.addEventListener('loadeddata', () => (dirty = true));
  els.set(clip.id, el);
  return el;
}
function imageEl(m) {
  let img = images.get(m.id);
  if (!img) { img = new Image(); img.onload = () => (dirty = true); img.src = mediaUrl(m.id); images.set(m.id, img); }
  return img;
}

export function videoRect(clip, m, W, H) {
  const tf = clipTransform(clip);
  const k = Math.min(W / m.width, H / m.height) * tf.scale;
  const w = m.width * k, h = m.height * k;
  return { x: W * tf.x - w / 2, y: H * tf.y - h / 2, w, h };
}

// 영상 요소를 시계에 맞춘다 (소리는 audio.js 가 따로 낸다 → 영상 요소는 항상 음소거)
function syncMedia(t) {
  const p = store.project;
  const live = new Set();
  for (const track of p.tracks) {
    for (const raw of track.clips) {
      if (raw.type !== 'video') continue;
      const c = effective(raw);
      if (!isActive(c, t)) {
        // 곧 시작할 컷은 미리 첫 프레임에 세워 둔다 → 컷 경계에서 탐색을 기다리며 검게 깜빡이지 않게
        const lead = c.start - t;
        if (lead > 0 && lead < PREROLL) {
          live.add(c.id);
          const el = mediaEl(c);
          el.muted = true;
          if (!el.paused) el.pause();
          if (!el.seeking && Math.abs(el.currentTime - c.in) > 0.5 / p.canvas.fps) el.currentTime = c.in;
        }
        continue;
      }
      live.add(c.id);
      const el = mediaEl(c);
      const mt = sourceAt(c, t - c.start);
      el.muted = true;
      if (el.playbackRate !== clipSpeed(c)) el.playbackRate = clipSpeed(c);
      if (store.playing) {
        // 탐색 중에는 다시 탐색하지 않는다 (무거운 영상에서 무한 탐색 → 멈춤 방지)
        if (el.seeking) continue;
        if (el.paused) { el.currentTime = mt; el.play().catch(() => {}); }
        else if (Math.abs(el.currentTime - mt) > 0.3) el.currentTime = mt;
      } else {
        if (!el.paused) el.pause();
        if (Math.abs(el.currentTime - mt) > 0.5 / p.canvas.fps && !el.seeking) el.currentTime = mt;
      }
    }
  }
  const now = performance.now();
  for (const id of live) if (els.has(id)) els.get(id).lastUsed = now;
  for (const [id, el] of els) {
    if (!live.has(id) && !el.paused) el.pause();
    if (!findClipLive(id)) dropEl(id);
  }
  // 지나간 컷의 영상 요소는 최근 것 몇 개만 남기고 비운다. 클립마다 만든 요소가 쌓이면 저마다 원본을 미리 받느라
  // 브라우저 연결·디코더를 나눠 써서, 뒤쪽 컷일수록 새 컷이 1초 넘게 안 떴다
  const idle = [...els].filter(([id]) => !live.has(id)).sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [id] of idle.slice(0, Math.max(0, idle.length - KEEP_IDLE))) dropEl(id);
}
const PREROLL = 1.2; // 초: 이만큼 앞서 다음 컷을 준비
const KEEP_IDLE = 4; // 바로 뒤로 돌아갈 때를 위해 남겨 두는 지나간 컷 요소 수
// 영상 요소를 버린다 — src 를 빼고 load() 해야 받던 원본 연결까지 끊긴다
function dropEl(id) {
  const el = els.get(id);
  if (!el) return;
  try { el.pause(); el.removeAttribute('src'); el.load(); } catch {}
  els.delete(id);
}

// 화면에 나와야 할 영상이 아직 프레임을 못 받았는지 — 그렇다면 이번 프레임은 직전 화면을 유지한다.
// 단 끝없이 기다리지 않는다: 오래 열어 둔 탭에서 영상 요소 하나가 멈추면(디코딩 오류·끊긴 로딩) 미리보기가 직전 화면에
// 영원히 멈춰 "무엇을 잘라도 그대로"였다(3번, 2026-10-26). 1.2초 넘게 프레임이 안 오면 그 영상 요소를 새로 만들고(최대 2번)
// 이번 프레임은 기다리지 않고 그린다 — 다른 레이어·편집 결과는 바로 보이게
const WAIT_MAX_MS = 1200, REVIVE_MAX = 2;
const waitSince = new Map(), revived = new Map(); // 클립 id → 기다리기 시작한 시각 / 새로 만든 횟수
function reviveMedia(c, el) {
  const n = (revived.get(c.id) || 0) + 1;
  revived.set(c.id, n);
  waitSince.delete(c.id);
  // 상태는 비우기 전에 적는다 (비운 뒤에 적어 늘 '소스 없음'만 찍혀 원인을 못 봤다)
  const report = JSON.stringify({ videoStuck: c.id, media: c.mediaId, readyState: el.readyState, networkState: el.networkState, error: el.error?.code ?? null, attempt: n, ua: navigator.userAgent });
  dropEl(c.id); // 다음 mediaEl() 이 새 요소를 만든다
  fetch(withProject('/api/debug'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: report }).catch(() => {});
}
function waitingForVideo(t) {
  const now = performance.now();
  let waiting = false;
  for (const track of visibleTracks()) for (const raw of track.clips) {
    if (raw.type !== 'video') continue;
    const c = effective(raw);
    if (!isActive(c, t)) continue;
    const el = mediaEl(c);
    if (el.readyState >= 2) { waitSince.delete(c.id); revived.delete(c.id); continue; }
    if (!waitSince.has(c.id)) waitSince.set(c.id, now);
    if (now - waitSince.get(c.id) < WAIT_MAX_MS) { waiting = true; continue; }
    if ((revived.get(c.id) || 0) < REVIVE_MAX) reviveMedia(c, el); // 멈춘 요소 → 새로 (그동안 다른 레이어는 그린다)
  }
  return waiting;
}
let hasFrame = false;
const findClipLive = id => store.project.tracks.some(tr => tr.clips.some(c => c.id === id));

function render() {
  const p = store.project;
  if (!p) return;
  const { width: W, height: H, background } = p.canvas;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; fit(); }
  const t = store.playhead;
  syncMedia(t);
  // 준비 안 된 영상 때문에 검은 화면을 그리느니 직전 화면을 잠깐 유지 (다음 rAF 에서 다시 시도)
  if (hasFrame && waitingForVideo(t)) { dirty = true; return; }
  hasFrame = true;
  ctx.globalAlpha = 1;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);
  boxes = [];
  for (const track of visibleTracks()) {
    for (const raw of track.clips) {
      const c0 = effective(raw);
      if (!isActive(c0, t)) continue;
      const c = clipAt(c0, t - c0.start); // 키프레임 값 (shared/keyframes.mjs — 내보내기와 같은 곡선)
      const st = transitionState(c, t);
      if (c.type !== 'text' && c.rotation) st.rot = (st.rot || 0) + (c.rotation * Math.PI) / 180; // 고정 각도
      if (c.type === 'text' && c.scale && c.scale !== 1) st.scale *= c.scale;                       // 텍스트 배율
      const a = st.alpha * (c.opacity ?? 1);
      if (c.backdrop > 0 && c.type !== 'text') backdropBlur((c.backdrop * H) / 1080, st.alpha); // 뒤 흐리게: 지금까지 그린 화면을 흐려 덮는다
      const moving = st.scale !== 1 || st.dx !== 0 || st.dy !== 0 || st.blur;
      if (c.type === 'text') {
        const bh = behindOn(raw) ? behindBegin(p, raw, t) : null; // 인물 뒤로: 글씨 전 화면을 떠 둔다
        if (!moving) { boxes.push({ id: c.id, ...drawText(ctx, c, W, H, a), kind: 'text' }); behindEnd(bh); continue; }
        // 휩팬·줌 중인 텍스트: 화면 크기 레이어에 그린 뒤 화면 중심 기준으로 변형 (ffmpeg 쪽과 같은 기준)
        textLayer.width = W; textLayer.height = H;
        const lctx = textLayer.getContext('2d');
        drawText(lctx, c, W, H, 1);
        const ts = textStyle(c), anchor = { x: ts.x * W, y: ts.y * H };
        composite(textLayer, { x: 0, y: 0, w: W, h: H }, st, a, anchor);
        behindEnd(bh);
        const box = layoutText(lctx, c, W, H).box;
        const full = transformRect({ x: 0, y: 0, w: W, h: H }, st, W, anchor);
        const k = st.scale;
        boxes.push({ id: c.id, x: full.x + box.x * k, y: full.y + box.y * k, w: box.w * k, h: box.h * k, kind: 'text' });
        continue;
      }
      const m = findMedia(p, c.mediaId);
      if (!m || !m.width) continue;
      const r = videoRect(c, m, W, H);
      const src = c.type === 'image' ? imageEl(m) : mediaEl(c);
      const ready = c.type === 'image' ? src.complete && src.naturalWidth : src.readyState >= 2;
      if (ready) {
        const out = colorGL.apply(c.cleanup?.length && c.type === 'video' ? cleaned(src, c) : src, c.color, Math.min(m.width, r.w), Math.min(m.height, r.h), c.type === 'video' ? skinKey(c) : undefined);
        if (isBurst(c)) { // 흩뿌리기: 복제본마다 변위·크기·회전을 더해 그린다
          for (const P of burstState(c, t, W / H)) composite(out, r, { ...st, dx: st.dx + P.dx, dy: st.dy + P.dy, scale: st.scale * P.scale, rot: (st.rot || 0) + P.rot }, a, undefined, c.radius);
        } else {
          if (c.fill) { ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = c.fill; ctx.fillRect(0, 0, W, H); ctx.restore(); } // 뒤 채우기 (내보내기와 같은 단색 화면)
          const bh = behindOn(raw) ? behindBegin(p, raw, t) : null; // 인물 뒤로(사람 뒤 배경): 그리기 전 화면을 떠 둔다
          composite(out, r, st, a, undefined, c.radius);
          behindEnd(bh);
        }
      }
      boxes.push({ id: c.id, ...transformRect(r, st, W), kind: 'video' });
    }
  }
  drawSelection();
  tcCur.textContent = timecode(t, p.canvas.fps);
  tcTotal.textContent = timecode(projectDuration(p), p.canvas.fps);
}

const textLayer = document.createElement('canvas');
// 인물 뒤로 글씨 (shared/behind.mjs): 글씨를 그리기 전 화면을 떠 두고(under), 글씨를 그린 뒤 그 화면에서 사람만 다시 덮는다
// — 내보내기(render.mjs)와 같은 순서. 마스크는 서버가 만든 프레임별 PNG(알파 = 사람). 영상(webm 알파)으로 했더니 VS Code 내장
// 브라우저에서 안 읽혀 글씨가 사람 앞에 그려졌다 → 어느 브라우저나 읽는 PNG, 프레임 번호로 맞춘다. 아직 없으면 보통 글씨처럼 그린다
const underLayer = document.createElement('canvas'), personLayer = document.createElement('canvas');
const matteFrames = new Map(); // `${열쇠}/${프레임}` → <img>
function matteFrame(key, i) {
  const id = `${key}/${i}`;
  let img = matteFrames.get(id);
  if (!img) {
    img = new Image();
    img.onload = () => (dirty = true);
    img.onerror = () => { matteFrames.delete(id); fetch(withProject('/api/debug'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ matteError: id, ua: navigator.userAgent }) }).catch(() => {}); };
    img.src = withProject(`/cache/matte_${key}/f${String(i).padStart(4, '0')}.png`);
    matteFrames.set(id, img);
  }
  return img;
}
function behindBegin(p, clip, t) {
  const [w0, w1] = matteWindow(clip), key = matteKey(p, clip), fps = p.canvas.fps, n = Math.max(1, Math.round((w1 - w0) * fps));
  const i = Math.max(0, Math.min(n - 1, Math.floor((t - clip.start) * fps + 1e-6)));
  for (let k = 1; k <= 6 && i + k < n; k++) matteFrame(key, i + k); // 재생 중 끊기지 않게 앞 프레임 미리
  const img = matteFrame(key, i);
  if (!img.complete || !img.naturalWidth) { dirty = true; return null; }
  const W = canvas.width, H = canvas.height;
  if (underLayer.width !== W || underLayer.height !== H) { underLayer.width = personLayer.width = W; underLayer.height = personLayer.height = H; }
  const u = underLayer.getContext('2d');
  u.clearRect(0, 0, W, H); u.drawImage(canvas, 0, 0);
  return img;
}
function behindEnd(v) { // v = 마스크 프레임 그림
  if (!v) return;
  const W = canvas.width, H = canvas.height, pc = personLayer.getContext('2d');
  pc.globalCompositeOperation = 'copy'; pc.drawImage(underLayer, 0, 0);
  pc.globalCompositeOperation = 'destination-in'; pc.drawImage(v, 0, 0, W, H);
  pc.globalCompositeOperation = 'source-over';
  ctx.save(); ctx.globalAlpha = 1; ctx.drawImage(personLayer, 0, 0); ctx.restore();
}
// 뒤 흐리게(clip.backdrop): 이 레이어 아래에 이미 그려진 화면 전체를 흐려서 덮는다 (내보내기: render.mjs gblur 와 같은 세기)
const blurLayer = document.createElement('canvas');
function backdropBlur(px, alpha) {
  const W = canvas.width, H = canvas.height, m = px * 2; // 가장자리가 투명하게 번지지 않게 살짝 크게 그린다
  if (blurLayer.width !== W || blurLayer.height !== H) { blurLayer.width = W; blurLayer.height = H; }
  const b = blurLayer.getContext('2d');
  b.filter = `blur(${px}px)`; b.clearRect(0, 0, W, H); b.drawImage(canvas, -m, -m, W + 2 * m, H + 2 * m); b.filter = 'none';
  ctx.globalAlpha = alpha; ctx.drawImage(blurLayer, 0, 0); ctx.globalAlpha = 1;
}
// 얼룩 지우기: 영상 프레임을 원본 해상도로 옮겨 그린 뒤 같은 수식(shared/cleanup.mjs)으로 메운다 → 색보정은 그 다음
const cleanLayer = document.createElement('canvas');
const cleanCtx = cleanLayer.getContext('2d', { willReadFrequently: true });
function cleaned(video, c) {
  const w = video.videoWidth, h = video.videoHeight;
  if (!w || !h) return video;
  if (cleanLayer.width !== w || cleanLayer.height !== h) { cleanLayer.width = w; cleanLayer.height = h; }
  cleanCtx.drawImage(video, 0, 0, w, h);
  fillCleanup(cleanCtx, c, w, h);
  return cleanLayer;
}
// 전환 상태(scale: 사각형 중심 기준, dx: 화면 폭 비율)를 적용한 사각형
// anchor: 크기 변화의 기준점 (생략하면 사각형 중심). 텍스트는 글자 블록 중심을 기준으로 해야 제자리에서 커졌다 작아진다
function transformRect(r, st, W, anchor) {
  const ax = anchor ? anchor.x : r.x + r.w / 2, ay = anchor ? anchor.y : r.y + r.h / 2, k = st.scale;
  return { x: ax + (r.x - ax) * k + st.dx * W, y: ay + (r.y - ay) * k + (st.dy || 0) * canvas.height, w: r.w * k, h: r.h * k };
}
function composite(src, r, st, alpha, anchor, radius = 0) {
  const W = canvas.width, H = canvas.height;
  const R = transformRect(r, st, W, anchor);
  // 휩팬(감싸며 밀기, shared/transitions.mjs wx): 클립 사각형 안에서 그림을 밀고, 밀려 나간 만큼 반대편에 이어 그린다 (내보내기 crop 감싸기와 같음)
  if (st.wx) {
    const k = R.w / r.w, off = ((((-st.wx * W) % r.w) + r.w) % r.w) * k;
    const tmp = wrapLayer, tc = tmp.getContext('2d');
    if (tmp.width !== Math.round(R.w) || tmp.height !== Math.round(R.h)) { tmp.width = Math.round(R.w); tmp.height = Math.round(R.h); }
    tc.clearRect(0, 0, tmp.width, tmp.height);
    tc.drawImage(src, -off, 0, R.w, R.h); tc.drawImage(src, R.w - off, 0, R.w, R.h);
    src = tmp;
  }
  if (st.rot || radius > 0) { // 회전(사각형 중심 기준)·모서리 둥글기(영상·이미지)
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(R.x + R.w / 2, R.y + R.h / 2);
    if (st.rot) ctx.rotate(st.rot);
    if (radius > 0) { ctx.beginPath(); ctx.roundRect(-R.w / 2, -R.h / 2, R.w, R.h, Math.min(R.w, R.h) * radius); ctx.clip(); }
    ctx.drawImage(src, -R.w / 2, -R.h / 2, R.w, R.h);
    ctx.restore();
  } else if (!st.blur) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(src, R.x, R.y, R.w, R.h);
  } else {
    // 휩팬 가로 모션 블러: 가로로 어긋난 복사본들의 평균 (i번째를 1/(i+1) 불투명도로 겹치면 평균이 된다)
    const sigma = (WHIP_BLUR * H) / 1080, N = 9;
    for (let i = 0; i < N; i++) {
      const off = (i / (N - 1) - 0.5) * 4 * sigma;
      ctx.globalAlpha = alpha / (i + 1);
      ctx.drawImage(src, R.x + off, R.y, R.w, R.h);
    }
  }
  ctx.globalAlpha = 1;
}

const wrapLayer = document.createElement('canvas');
const HANDLE = () => canvas.width / 90;
function drawSelection() {
  const sel = boxes.filter(b => store.selection.includes(b.id));
  ctx.save();
  for (const b0 of sel) {
    const b = selRect(b0);
    const lw = Math.max(2, canvas.width / 700);
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = lw * 2.2; ctx.setLineDash([]); // 밝은 화면에서도 보이게 바깥 어두운 선
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = lw;
    ctx.setLineDash(b0.kind === 'text' ? [Math.max(6, canvas.width / 160), Math.max(4, canvas.width / 240)] : []);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.setLineDash([]);
    const s = HANDLE();
    ctx.fillStyle = '#fff';
    for (const [hx, hy] of corners(b)) ctx.fillRect(hx - s / 2, hy - s / 2, s, s);
  }
  ctx.restore();
}
const corners = b => [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]];
// 선택 틀 (그리기·모서리 핸들 판정 공용): 글씨는 상자 가장자리에서 한 칸 띄운다
// — 딱 붙여 그리면 흰 선택 선이 글씨 상자의 테두리(용어 카드 검정 테두리)를 덮어 테두리가 사라져 보였다
const selRect = b => { const g = b.kind === 'text' ? Math.max(4, canvas.width / 320) : 0; return { ...b, x: b.x - g, y: b.y - g, w: b.w + g * 2, h: b.h + g * 2 }; };
// 키프레임이 있는 속성은 고정값 대신 재생헤드 위치(클립 안 L초)의 점으로 저장한다
function kfPatch(raw, patch, L) {
  const out = structuredClone(patch), kf = { ...(raw.keyframes || {}) };
  let used = false;
  for (const [grp, vals] of Object.entries(patch)) for (const [k, v] of Object.entries(vals)) {
    const prop = `${grp}.${k}`;
    if (hasKf(raw, prop)) { kf[prop] = setKeyframe(kf[prop], Math.round(L * 1000) / 1000, v); delete out[grp][k]; used = true; }
  }
  return used ? { ...out, keyframes: kf } : patch;
}

function fit() {
  if (!store.project) return;
  const { width: W, height: H } = store.project.canvas;
  const sw = stage.clientWidth - 16, sh = stage.clientHeight - 16;
  const k = Math.min(sw / W, sh / H);
  canvas.style.width = `${Math.floor(W * k)}px`;
  canvas.style.height = `${Math.floor(H * k)}px`;
  document.getElementById('previewInfo').textContent = `${W}×${H} · ${store.project.canvas.fps}fps`;
}
new ResizeObserver(fit).observe(stage);

// ---------- 재생 ----------
export function play() {
  const d = projectDuration(store.project);
  if (d <= 0) return;
  if (store.playhead >= d - 0.01) setPlayhead(0);
  store.playing = true;
  clock = { wall: performance.now(), t: store.playhead };
  audio.start(store.playhead); // 클릭 처리 중에 호출되어야 브라우저가 소리를 허용한다
  setTimeout(reportAudio, 1500);
  playBtn.classList.add('playing');
  emit('playing');
}
export function pause() {
  store.playing = false;
  clock = null;
  audio.stop();
  playBtn.classList.remove('playing');
  for (const el of els.values()) el.pause();
  dirty = true;
  emit('playing');
}
export const togglePlay = () => (store.playing ? pause() : play());
playBtn.onclick = togglePlay;

function loop() {
  if (store.playing && clock) {
    const d = projectDuration(store.project);
    const t = audio.now() ?? clock.t + (performance.now() - clock.wall) / 1000; // 오디오 시계 우선
    if (t >= d) { setPlayhead(d, { fromPlayback: true }); pause(); }
    else setPlayhead(t, { fromPlayback: true });
    dirty = true;
  }
  if (dirty) { dirty = false; render(); }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

subscribe((kind, data) => {
  if (kind === 'time' && !store.playing) dirty = true;
  if (['project', 'selection', 'preview'].includes(kind)) dirty = true;
  // 재생 루프가 아닌 곳(눈금자 클릭·방향키)에서 재생헤드가 바뀌면 = 재생 중 사용자 탐색
  if (kind === 'time' && store.playing && clock && !data?.fromPlayback) {
    clock = { wall: performance.now(), t: store.playhead };
    audio.reschedule(store.playhead);
  }
  if (kind === 'project') { audio.preload(); if (store.playing) audio.reschedule(store.playhead); }
  if (kind === 'project') { fit(); preloadFonts(); }
});
document.fonts?.addEventListener?.('loadingdone', () => (dirty = true));
// 텍스트에 쓰인 글꼴을 미리 불러온다 — 캔버스는 쓰는 글꼴을 스스로 불러오지 않는다.
// 글씨 캐시 PNG 를 다른 탭이 만들면 이 탭은 그 글꼴을 한 번도 불러오지 않아 미리보기만 대체 글꼴로 그려졌다
const fontsAsked = new Set();
function preloadFonts() {
  for (const t of store.project?.tracks || []) for (const c of t.clips) {
    if (c.type !== 'text') continue;
    const st = textStyle(c), spec = `${st.italic ? 'italic ' : ''}${fontWeight(st)} 40px "${st.font}"`;
    if (fontsAsked.has(spec)) continue;
    fontsAsked.add(spec);
    document.fonts?.load(spec).then(() => { dirty = true; }).catch(() => {});
  }
}
preloadFonts();

// ---------- 캔버스 직접 조작 ----------
const toCanvas = e => {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height };
};
const inside = (b, p) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;

canvas.addEventListener('pointerdown', e => {
  if (!store.project) return;
  const pt = toCanvas(e);
  const s = HANDLE() * 1.6;
  // 선택된 클립의 모서리 → 크기 조절
  let hit = null, mode = 'move';
  for (const b of boxes.filter(b => store.selection.includes(b.id))) {
    if (corners(selRect(b)).some(([hx, hy]) => Math.abs(hx - pt.x) < s && Math.abs(hy - pt.y) < s)) { hit = b; mode = 'scale'; break; }
  }
  if (!hit) hit = [...boxes].reverse().find(b => inside(b, pt));
  if (!hit) { select([]); return; }
  if (!store.selection.includes(hit.id) || e.shiftKey) select([hit.id], e.shiftKey);
  const raw = store.project.tracks.flatMap(t => t.clips).find(c => c.id === hit.id);
  if (!raw) return;
  const W = canvas.width, H = canvas.height;
  const isText = raw.type === 'text';
  const L = store.playhead - raw.start, at = (prop, base) => kfValue({ ...raw, keyframes: raw.keyframes }, prop, L) ?? base;
  const start = isText ? { x: at('style.x', textStyle(raw).x), y: at('style.y', textStyle(raw).y), size: textStyle(raw).size }
    : { ...clipTransform(raw), x: at('transform.x', clipTransform(raw).x), y: at('transform.y', clipTransform(raw).y), scale: at('transform.scale', clipTransform(raw).scale) };
  const center = { x: hit.x + hit.w / 2, y: hit.y + hit.h / 2 };
  const d0 = Math.hypot(pt.x - center.x, pt.y - center.y) || 1;
  let patch = null;
  canvas.setPointerCapture(e.pointerId);
  const onMove = ev => {
    const q = toCanvas(ev);
    if (mode === 'move') {
      let nx = start.x + (q.x - pt.x) / W, ny = start.y + (q.y - pt.y) / H;
      if (Math.abs(nx - 0.5) < 0.01) nx = 0.5; // 중앙 스냅
      if (Math.abs(ny - 0.5) < 0.01) ny = 0.5;
      nx = Math.round(nx * 1000) / 1000; ny = Math.round(ny * 1000) / 1000;
      patch = isText ? { style: { x: nx, y: ny } } : { transform: { x: nx, y: ny } };
    } else {
      const f = Math.hypot(q.x - center.x, q.y - center.y) / d0;
      patch = isText ? { style: { size: Math.round(Math.max(6, start.size * f)) } } : { transform: { scale: Math.round(Math.max(0.05, start.scale * f) * 1000) / 1000 } };
    }
    patch = kfPatch(raw, patch, L);
    override(raw.id, patch);
  };
  const onUp = () => {
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    if (patch) dispatch([{ op: 'update', id: raw.id, set: patch }]).finally(() => clearOverride(raw.id));
  };
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
});
canvas.addEventListener('dblclick', e => {
  const pt = toCanvas(e);
  const hit = [...boxes].reverse().find(b => inside(b, pt) && b.kind === 'text');
  if (hit) { select([hit.id]); emit('focus-text'); }
});

// 재생 1.5초 후 소리 상태를 서버에 보고 (AI 에이전트가 원인 진단에 사용) + 문제가 보이면 화면에 알림
let audioWarned = false;
function reportAudio() {
  if (!store.playing) return;
  const d = { ...audio.diagnostics(), ua: navigator.userAgent, playhead: store.playhead, time: Date.now() };
  fetch(withProject('/api/debug'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) }).catch(() => {});
  const problem = d.audibleClips === 0 ? null
    : d.ctxState !== 'running' ? `브라우저가 소리를 막고 있습니다 (오디오 상태: ${d.ctxState})`
    : d.voices === 0 ? `소리를 아직 불러오지 못했습니다${d.errors.length ? ': ' + d.errors.at(-1) : ''}`
    : null;
  if (problem && !audioWarned) { audioWarned = true; toast(`🔇 ${problem}`, 'error'); }
}
export function requestRender() { dirty = true; }
audio.setOnBufferLoaded(() => { if (store.playing) audio.reschedule(store.playhead); });
export { layoutText };
