// 미리보기 소리 — Web Audio 로 재생한다. 영상 요소는 항상 음소거로 화면만 담당한다.
// 이유: ① 브라우저(특히 Safari)는 클릭 이벤트 안에서 시작한 재생만 소리를 허용한다 → AudioContext 를 클릭 순간 깨운다
//       ② 무거운 영상(HEVC 4K)의 탐색 지연이 소리 끊김으로 번지지 않는다 → 오디오가 재생 시계의 기준이 된다
import { store, effective, assetUrl } from './store.js';
import { clipDuration, clipEnd, clipSpeed, sourceAt, findMedia } from '/shared/ops.mjs';
import { audioAssetKind, audioVariant } from '/shared/clip.mjs';
import { audioFadeIn, audioFadeOut } from '/shared/transitions.mjs';
import { hasKf, kfValue } from '/shared/keyframes.mjs';
import { voiceNodes, masterNodes, masterOn } from '/shared/voice.mjs';

let ac = null;
const buffers = new Map();   // `${mediaId}@${소리 처리}` → AudioBuffer | Promise  (배속·잡음 제거 클립은 서버가 내보내기와 같은 체인으로 만든 사본을 쓴다)
let voices = [];             // 재생 중인 소스들
let anchor = null;           // { ctxTime, t } — 재생 시계 기준점
let onLoaded = () => {};
let preferred = null;        // 이 브라우저에서 디코딩에 성공한 형식
const errors = [];          // 진단용: 최근 오류
const logErr = msg => { errors.push(`${new Date().toLocaleTimeString()} ${msg}`); if (errors.length > 20) errors.shift(); };

export function setOnBufferLoaded(fn) { onLoaded = fn; }

function ctx() {
  if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)();
  return ac;
}

const bufKey = (m, v) => `${m.id}@${audioAssetKind('audio.', v)}`; // 열쇠 = 사본 이름 → 소리 처리가 늘어도 빠뜨리지 않는다
// v = audioVariant(clip) — 배속·잡음 제거 열쇠 (shared/clip.mjs)
function load(m, v = {}) {
  const key = bufKey(m, v);
  if (buffers.has(key)) return buffers.get(key);
  // 브라우저마다 디코딩 가능한 코덱이 다르다 (VS Code 내장 브라우저는 AAC 불가) → 되는 형식을 차례로 시도
  const tryFormat = async kind => {
    const r = await fetch(assetUrl(m.id, audioAssetKind(kind, v)));
    if (!r.ok) throw new Error(`${kind} 없음 (${r.status})`);
    return ctx().decodeAudioData(await r.arrayBuffer());
  };
  // 최후 수단: 코덱 없이 원시 PCM(s16le 48kHz 스테레오)을 직접 버퍼에 채운다 — 어떤 브라우저든 동작
  const tryPcm = async () => {
    const r = await fetch(assetUrl(m.id, audioAssetKind('audio.pcm', v)));
    if (!r.ok) throw new Error(`audio.pcm 없음 (${r.status})`);
    const pcm = new Int16Array(await r.arrayBuffer());
    const frames = pcm.length >> 1;
    const buf = ctx().createBuffer(2, Math.max(1, frames), 48000);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    for (let i = 0, j = 0; i < frames; i++, j += 2) { L[i] = pcm[j] / 32768; R[i] = pcm[j + 1] / 32768; }
    return buf;
  };
  const tryKind = kind => (kind === 'audio.pcm' ? tryPcm() : tryFormat(kind)).then(b => ((preferred = kind), b));
  const pr = (preferred ? tryKind(preferred) : Promise.reject())
    .catch(() => tryKind('audio.m4a'))
    .catch(e => { logErr(`AAC 디코딩 불가 → Opus 시도 (${e?.name || e})`); return tryKind('audio.webm'); })
    .catch(e => { logErr(`Opus 디코딩 불가 → 원시 PCM 사용 (${e?.name || e})`); return tryKind('audio.pcm'); })
    .then(buf => { buffers.set(key, buf); onLoaded(m.id); return buf; })
    .catch(e => { buffers.delete(key); console.warn('[audio]', m.name, e.message); logErr(`${m.name} 로드/디코딩 실패: ${e.name} ${e.message}`); setTimeout(() => buffers.delete(key), 3000); });
  buffers.set(key, pr);
  return pr;
}

// 소리 나는 클립 목록 (트랙 음소거·숨김, 클립 음소거 반영)
function audibleClips() {
  const out = [];
  for (const track of store.project.tracks) {
    if (track.muted || (track.kind !== 'audio' && track.hidden)) continue;
    for (const raw of track.clips) {
      const c = effective(raw);
      if (c.type !== 'video' && c.type !== 'audio') continue;
      const m = findMedia(store.project, c.mediaId);
      if (!m?.hasAudio || c.muted || (c.volume ?? 1) <= 0) continue;
      out.push({ c, m, track });
    }
  }
  return out;
}

export function preload() {
  if (!store.project) return;
  for (const { c, m } of audibleClips()) load(m, audioVariant(c));
}

// 소리 경로 (내보내기와 같은 순서, 수치는 shared/voice.mjs): 클립 → [목소리 보정 트랙이면 그 트랙의 보정 체인] → [최종 음량 + 리미터] → 스피커
let graph = null; // { sig, out, buses: Map(트랙 id → 보정 체인 입력), nodes }
function route(trackId) {
  const p = store.project, a = ctx();
  const sig = JSON.stringify([masterOn(p) ? p.audio.gain : null, p.tracks.filter(t => t.voice).map(t => t.id)]);
  if (graph?.sig !== sig) {
    graph?.nodes.forEach(n => n.disconnect());
    const nodes = [], buses = new Map();
    let out = a.destination;
    if (masterOn(p)) { const m = masterNodes(a, p.audio); m.output.connect(a.destination); nodes.push(...m.nodes); out = m.input; }
    for (const t of p.tracks) if (t.voice) { const v = voiceNodes(a); v.output.connect(out); nodes.push(...v.nodes); buses.set(t.id, v.input); }
    graph = { sig, out, buses, nodes };
  }
  return graph.buses.get(trackId) || graph.out;
}

function stopVoices() {
  for (const v of voices) { try { v.src.stop(); } catch {} v.src.disconnect(); v.gain.disconnect(); }
  voices = [];
}

function schedule(t) {
  stopVoices();
  const a = ctx(), now = a.currentTime + 0.03;
  anchor = { ctxTime: now, t };
  for (const { c, m, track } of audibleClips()) {
    if (clipEnd(c) <= t) continue;
    const v = audioVariant(c), sp = v.sp;
    const buf = buffers.get(bufKey(m, v));
    if (!(buf instanceof AudioBuffer)) { load(m, v); continue; }
    const startAt = now + Math.max(0, c.start - t);
    const L0 = Math.max(0, t - c.start);           // 클립 내부 시작 위치
    const dur = clipDuration(c), remain = dur - L0;
    const src = a.createBufferSource();
    src.buffer = buf;
    const gain = a.createGain();
    envelope(gain.gain, c, startAt, L0, dur);
    src.connect(gain).connect(route(track.id));
    src.start(startAt, sourceAt(c, L0) / sp, remain); // 늘인 사본 안에서의 위치 = 원본 시각 ÷ 배속
    voices.push({ src, gain });
  }
}

// 볼륨 + 페이드 인/아웃 (전환 길이와 같은 구간, 내보내기의 afade 와 동일)
function envelope(g, c, startAt, L0, dur) {
  const v = c.volume ?? 1;
  c = { ...c, fadeIn: audioFadeIn(c), fadeOut: audioFadeOut(c) }; // 카메라 무빙(move)은 소리를 페이드하지 않는다 (shared/transitions.mjs)
  const at = local => startAt + (local - L0);
  const level = local => {
    let k = 1;
    if (c.fadeIn > 0 && local < c.fadeIn) k = Math.min(k, local / c.fadeIn);
    if (c.fadeOut > 0 && dur - local < c.fadeOut) k = Math.min(k, (dur - local) / c.fadeOut);
    return (hasKf(c, 'volume') ? kfValue(c, 'volume', local) : v) * Math.max(0, k);
  };
  if (hasKf(c, 'volume')) { // 볼륨 키프레임: 50ms 간격으로 곡선을 예약 (내보내기는 volume=eval=frame 식)
    g.setValueAtTime(level(L0), startAt);
    for (let L = L0 + 0.05; L < dur; L += 0.05) g.linearRampToValueAtTime(level(L), at(L));
    g.linearRampToValueAtTime(level(dur), at(dur));
    return;
  }
  g.setValueAtTime(level(L0), startAt);
  if (c.fadeIn > 0 && L0 < c.fadeIn) g.linearRampToValueAtTime(v, at(c.fadeIn));
  if (c.fadeOut > 0) {
    const fs = Math.max(L0, dur - c.fadeOut);
    g.setValueAtTime(level(fs), at(fs));
    g.linearRampToValueAtTime(0, at(dur));
  }
}

// 재생 시작 — 반드시 클릭/키 입력 처리 중에 호출해야 소리가 허용된다
export function start(t) {
  const a = ctx();
  if (a.state !== 'running') a.resume().catch(e => logErr(`resume 실패: ${e.name} ${e.message}`));
  schedule(t);
}
export function stop() { stopVoices(); anchor = null; }
export function reschedule(t) { if (anchor) schedule(t); }

// 진단 정보 — 재생 후 서버에 보고되고, 문제가 있으면 화면에 표시된다
export function diagnostics() {
  const media = store.project ? audibleClips().map(({ c, m }) => ({ ...m, key: bufKey(m, audioVariant(c)) })) : [];
  const uniq = [...new Map(media.map(m => [m.key, m])).values()];
  return {
    ctxState: ac?.state ?? 'none', sampleRate: ac?.sampleRate, baseLatency: ac?.baseLatency,
    voices: voices.length, audibleClips: media.length,
    buffers: uniq.map(m => { const b = buffers.get(m.key); return { name: m.name, status: b instanceof AudioBuffer ? `ok ${b.duration.toFixed(1)}s ${b.numberOfChannels}ch` : b ? 'loading' : 'missing' }; }),
    errors: errors.slice(-8),
  };
}

// 재생 중 현재 시각 (오디오 하드웨어 시계 기준)
export function now() {
  if (!anchor || !ac || ac.state !== 'running') return null; // 오디오가 아직 안 깨어났으면 벽시계 사용
  return anchor.t + Math.max(0, ac.currentTime - anchor.ctxTime);
}
