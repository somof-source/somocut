// 쇼츠 공용 통로 — 롱폼(가로)을 쇼츠(세로 1080×1920)로 옮기는 배치·소재 준비.
//
// ■ 롱폼 쇼츠화 기본형: 롱폼 화면을 양옆만 조금 잘라 가운데 띠로 꽉 차게, 위·아래 빈 곳은 검정.
//   → bandTransform. 소재가 달라도(카메라 16:9, 화면 녹화 1668×1080) 띠 높이가 같아 위 제목·아래 자막 자리가 흔들리지 않는다.
//   위 검정 칸 = 제목, 아래 검정 칸 = 대사 자막(autocaption 'band' — 위치를 bandEdges 에서 계산). 띠 위치는 BAND 한 곳에서만 정한다.
// ■ 롱폼 완성 화면 굽기 (bake): 롱폼 프로젝트를 읽기만 해서(복제) 자막 트랙만 숨기고 편집기 렌더러로 그대로 뽑는다.
//   롱폼에서 사용자가 다듬은 큰 글씨·로고·B롤·효과음은 살리고, 롱폼 자막(아래 박스)은 쇼츠 자막과 겹치지 않게 뺀다.
//   영상별 굽기 설정(무엇을 남길지)은 projects/<쇼츠>/cut/bake.mjs 에 둔다 → bake({ from, out, hide, keep })
//
// 편집기 transform.scale 1 = '들어가게 맞춤'(contain). 가로 1920×1080 을 세로에 놓으면 scale 1 은 폭 1080 짜리 띠.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildRenderArgs } from '../../2_GUI/render.mjs';
import { ensureVoices, voiceFile } from '../../2_GUI/dereverb.mjs';
import { projectDuration, clipEnd, rippleRangesOps, applyOps } from '../../2_GUI/shared/ops.mjs';
import { behindOn, matteKey } from '../../2_GUI/shared/behind.mjs';
import { COLORS, api, planMedia, SFX_ROLES } from './fx.mjs';
import { BLACK, findSound } from './lib.mjs';
export { planMedia };

const r4 = n => Math.round(n * 10000) / 10000;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

// 가운데 띠: 16:9 카메라 기준 양옆을 각 10% 자른 높이 (1080 × 1.25 ÷ 16 × 9 = 759px, 화면 세로 0.302~0.698)
export const BAND = { height: 759, y: 0.5 };
// 띠 안 배치: 소재 높이를 띠 높이에 맞춘 것(zoom 1)에서 zoom 배로 당기고, 원본 (u, v) 지점을 띠 가운데로.
// 띠 안에 빈 곳이 생기지 않게 가장자리에 붙인다. zoom > 1 이면 띠 밖으로 넘친 부분은 bandBroll 의 검정 판이 가린다.
// free = 가장자리에 붙이지 않고 (u, v) 를 정확히 띠 가운데로 — 소재 자체에 검정 여백이 있어 빈 곳이 생겨도 괜찮을 때
export function bandTransform(media, canvas, { band = BAND, u = 0.5, v = 0.5, zoom = 1, free = false } = {}) {
  const k = Math.min(canvas.width / media.width, canvas.height / media.height);
  const s = (band.height / (media.height * k)) * zoom;
  const cw = media.width * k * s, ch = media.height * k * s;
  const mx = Math.max(0, (cw - canvas.width) / 2 / canvas.width), my = Math.max(0, (ch - band.height) / 2 / canvas.height);
  const x = 0.5 - (u - 0.5) * cw / canvas.width, y = band.y - (v - 0.5) * ch / canvas.height;
  if (free) return { x: r4(x), y: r4(y), scale: r4(s) };
  return { x: r4(clamp(x, 0.5 - mx, 0.5 + mx)), y: r4(clamp(y, band.y - my, band.y + my)), scale: r4(s) };
}
// 띠 위·아래 경계 (화면 세로 비율) — 제목·자막을 띠 밖 검정 칸에 놓을 때 쓴다
export const bandEdges = (canvas, band = BAND) => ({ top: band.y - band.height / 2 / canvas.height, bottom: band.y + band.height / 2 / canvas.height });


// 이 배율로 놓으면 띠보다 높게 그려지는가 (= 위 제목 칸·아래 자막 칸으로 넘쳐서 bandMask 가 필요한가)
export const overBand = (media, canvas, scale, band = BAND) => media.height * Math.min(canvas.width / media.width, canvas.height / media.height) * scale > band.height + 1;
// ── 띠 안 B롤 ── 화면 녹화 일부를 띠 안에 확대해 끼운다. 편집기엔 자르기가 없어서
// 띠 밖으로 넘친 부분은 위·아래 검정 판(어둡게 판 트랙, 불투명)으로 가린다 → 제목·자막 칸은 그대로 검정.
//   pieces = [[원본 시작, 원본 끝], …] 를 이어 붙인다(점프컷). 첫 조각만 B롤 등장(pop), 나머지는 그대로 이어짐.
//   반환 at(원본 초) = 그 순간의 타임라인 초 (효과음 위치 잡기용)
export async function bandBroll(P, id, mediaId, start, pieces, { u = 0.5, v = 0.5, zoom = 1 } = {}) {
  const media = P.p.media.find(m => m.id === mediaId), canvas = P.p.canvas;
  const tf = bandTransform(media, canvas, { u, v, zoom });
  const map = [];
  let t = start;
  pieces.forEach(([a, b], i) => { P.clip(`${id}_${i}`, mediaId, t, a, b, { tf, look: i ? null : 'broll' }); map.push([a, b, t]); t += b - a; });
  if (overBand(media, canvas, tf.scale)) await bandMask(P, id, start, t);
  return { end: t, at: src => { const m = map.find(([a, b]) => src >= a && src <= b); return m ? m[2] + (src - m[0]) : NaN; } };
}

// ── 띠 밖 가리기 ── 띠 안에서 확대한 화면(B롤·메인 컷)이 위 제목 칸·아래 자막 칸으로 넘치면 그동안 검정 판으로 덮는다.
// 편집기엔 자르기가 없어서 이 판이 자르기 역할 — bandBroll(B롤)·쇼츠 컷 대본의 확대 구간 공용
export async function bandMask(P, id, start, end) {
  const black = await planMedia(P, BLACK), { top, bottom } = bandEdges(P.p.canvas);
  const h = 1080 * (P.p.canvas.width / 1920) / P.p.canvas.height; // 검정 판(16:9)을 폭 맞춤으로 놓은 높이(화면 비율)
  const sc = Math.max(1, Math.max(top, 1 - bottom) / h + 0.01);
  P.image(`${id}_mtop`, black, start, end, null, { x: 0.5, y: top - (h * sc) / 2, scale: sc }, {}, 't_fxdim');
  P.image(`${id}_mbot`, black, start, end, null, { x: 0.5, y: bottom + (h * sc) / 2, scale: sc }, {}, 't_fxdim');
}

// 띠보다 크게 당긴 메인 컷을 전부 찾아 가린다 — 컷마다 따로 적으면 빠뜨리니 메인 트랙을 훑는다
export async function maskMainZoom(P) {
  for (const c of P.main) {
    const media = P.p.media.find(m => m.id === c.mediaId);
    if (media && overBand(media, P.p.canvas, c.transform?.scale ?? 1)) await bandMask(P, `fx_zoom_${c.id}`, c.start, clipEnd(c));
  }
}

// ── 쇼츠 고정 요소 ── 위 검정 칸 제목 + 원본 롱폼으로 가는 CTA 를 한 함수가 같이 만든다.
// 롱폼 CTA 는 빠지면 안 된다(사용자: "롱폼 쇼츠화할 때에는 원본 롱폼으로 가는 CTA도 만들어줘야 해") → 제목과 묶어 따로 빼먹을 수 없게.
// 링크 자체는 유튜브 업로드 때 '관련 동영상'에 원본 롱폼을 걸어야 생긴다(쇼츠 화면 아래 알약 링크) → 배지의 👇 가 그 링크를 가리킨다.
// 자리: 띠 아래쪽 안, 자막 바로 위 — 유튜브 쇼츠 하단 UI(제목·채널·관련 동영상, 화면 아래 약 20%)에 가리지 않는다.
export const LONGFORM_CTA = '👇 풀영상 보러 가기';
export async function shortsChrome(P, { title, ctaAt, ctaText = LONGFORM_CTA, ctaY } = {}) {
  if (!title?.length) throw new Error('쇼츠 제목(title: [첫 줄, 둘째 줄])이 필요합니다');
  if (!Number.isFinite(ctaAt)) throw new Error('원본 롱폼 CTA 시각(ctaAt)이 필요합니다 — 롱폼 쇼츠화엔 롱폼으로 가는 CTA 가 반드시 들어간다');
  const end = Math.max(...P.main.map(clipEnd));
  const { top, bottom } = bandEdges(P.p.canvas);
  // 제목 자리: 완성본에서 띠 쪽으로 내린 위치(아래 줄 0.204, 띠 위 끝 0.302), 윗줄은 글자 크기(108)에 맞춘 줄 간격
  const ys = title.length === 1 ? [top - 0.12] : [top - 0.163, top - 0.098];
  title.forEach((t, i) => P.text(`fx_title${i + 1}`, t, 0, end, 'shortsTitleClean', { x: 0.5, y: ys[i], ...(i === 1 ? { color: COLORS.leaf } : {}) }));
  P.text('fx_longform_cta', ctaText, ctaAt, end, 'pinClean', { x: 0.5, y: ctaY ?? bottom - 0.052 });
  // 소리 안전장치: 이미 마스터된 롱폼 소리라 음량은 다시 맞추지 않지만(0dB), 배속·재인코딩으로 최고점이 -0.7dBTP 까지 넘쳤다
  //   → 리미터만 켠다(shared/voice.mjs CEILING). 사용자가 최종 음량을 맞춰 둔 프로젝트는 건드리지 않는다
  if (P.p.audio?.gain == null) P.ops.push({ op: 'setAudio', gain: 0 });
  const pop = findSound(SFX_ROLES.soft.names);
  if (pop) await P.sfx('fx_s_longform_cta', await planMedia(P, pop), ctaAt, { lufs: -37 });
}

// ── 강조 줄이기 ── 롱폼의 강조 연출(글씨·어둡게 판·로고/알약 이미지)은 몇 분에 걸쳐 흩어져 있지만, 하이라이트만 이어 붙이면
// 거의 매 장면 강조가 떠서 눈이 피로하다. → 쇼츠 소재에는 강조를 기본으로 빼고 keep 에 적은 것만 남긴다.
//   keep: 연출 클립 id (끝에 * 를 붙이면 접두어). 짝은 id 규칙(tools/fx.mjs)으로 같이 따라간다:
//     어둡게 판 `<id>_dim` 은 글씨를 따라가고, 효과음 `fx_s_X` 는 짝(`fx_X…`)이 빠지면 같이 빠진다.
//   남는 것: B롤(t_fxb)·모션그래픽(t_mg)·전환 효과음 등 '내용'은 강조가 아니라 그대로.
const EMPHASIS_TRACK = /^t_(fx|fxdim|fxi)\d+$/;
export function emphasisHides(project, keep = []) {
  const hit = id => keep.some(k => (k.endsWith('*') ? id.startsWith(k.slice(0, -1)) : id === k));
  const hidden = new Set();
  for (const t of project.tracks) if (EMPHASIS_TRACK.test(t.id)) for (const c of t.clips) if (!hit(c.id) && !hit(c.id.replace(/_dim$/, ''))) hidden.add(c.id);
  const all = project.tracks.flatMap(t => t.clips);
  const gone = all.filter(c => hidden.has(c.id));
  for (const t of project.tracks) if (t.kind === 'audio') for (const c of t.clips) {
    const m = /^fx_s_(.+)$/.exec(c.id);
    if (!m || hit(c.id) || m[1].startsWith('tr')) continue; // 전환음(fx_s_tr*)은 강조가 아니다
    // 짝 = id 가 fx_X 로 시작하는 연출 (fx_s_toast ↔ fx_toast_login, fx_s_r0 ↔ fx_r0e·fx_r0p),
    //   또는 id 가 X 인 클립 (fx_s_preview_1 ↔ 메인 트랙 preview_1 — 장면 효과음은 화면을 따라 남는다.
    //   이게 없어서 이전 쇼츠에서 미리보기 첫 컷 팝이 0.1초 뒤 one thing 박스의 짝으로 잘못 묶여 빠졌고, 그 자리가 0.6초 무음이 됐다)
    const mates = all.filter(x => x.id !== c.id && (x.id.startsWith(`fx_${m[1]}`) || x.id === m[1]));
    // 짝 id 가 없으면(fx_s_m10a ↔ fx_m10_gh 처럼 이름이 어긋난 것) 소리 직후 0.6초 안에 시작하는 빠진 연출을 짝으로 본다
    const gonePair = mates.length ? mates.some(x => hidden.has(x.id)) : gone.some(x => x.start >= c.start - 0.1 && x.start <= c.start + 0.6);
    if (gonePair) hidden.add(c.id);
  }
  return [...hidden];
}

// ── 롱폼 완성 화면 굽기 ── 서버 내보내기(startExport)와 같은 순서: 소리 → 영상 구간(120초) → 이어 붙이기 → 합치기
const BASE = `http://127.0.0.1:${process.env.EDITOR_PORT || 4870}`;
function ff(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args); let err = '';
    p.stderr.on('data', d => (err = (err + d).slice(-4000)));
    p.on('close', c => (c === 0 ? resolve() : reject(new Error(`ffmpeg 실패(${c}): ${err.slice(-800)}`))));
  });
}
// ranges = [[시작, 끝], ...] 를 주면 그 구간만 남겨 이어 붙인 화면을 굽는다(내보내기와 같은 렌더러, 소리도 한 번에 뽑아 어긋나지 않는다).
// 돌려주는 snap 은 잘라 낸 뒤의 롱폼 — 자막 시각을 그대로 옮겨 쓸 수 있다.
export async function bake({ from, out, hide = ['t_captions'], keep = null, ranges = null }) {
  const q = s => `${s}?project=${encodeURIComponent(from)}`;
  const { project } = await (await fetch(BASE + q('/api/project'))).json();
  const info = await (await fetch(BASE + q('/api/info'))).json();
  let snap = structuredClone(project); // 롱폼은 읽기만 한다 — 숨김은 복제본에만
  for (const id of hide) { const t = snap.tracks.find(x => x.id === id); if (!t) throw new Error(`트랙 없음: ${id}`); t.hidden = true; }
  // keep 을 주면 강조 연출은 그것만 남긴다 (null = 롱폼 연출 전부 유지)
  const gone = keep ? new Set(emphasisHides(snap, keep)) : new Set();
  for (const t of snap.tracks) t.clips = t.clips.filter(c => !gone.has(c.id));
  if (keep) console.error(`[bake] 강조 남김 ${keep.join(', ')} · 뺀 연출 ${gone.size}개`);
  if (ranges) {
    // 잘라 내면 인물 마스크 열쇠가 달라진다. 하이라이트에선 사람 뒤 효과를 끄고, 사람 뒤 배경 영상은 뺀다
    for (const t of snap.tracks) t.clips = t.clips.filter(c => !(c.behind && c.type !== 'text')).map(c => (c.behind ? { ...c, behind: false } : c));
    const total0 = projectDuration(snap), keepR = [...ranges].sort((a, b) => a[0] - b[0]), cut = [];
    let at = 0;
    for (const [a, b] of keepR) { if (a > at) cut.push([at, a]); at = Math.max(at, b); }
    if (at < total0) cut.push([at, total0]);
    snap = applyOps(snap, rippleRangesOps(snap, cut)).project;
  }
  const dir = info.projectDir, cache = path.join(dir, 'cache');
  // 서버 mediaFile 과 같은 규칙: HDR 원본은 SDR 편집용 사본으로 (미리보기·내보내기와 같은 색)
  const resolveMedia = m => { const sdr = path.join(cache, `${m.id}.sdr.mov`); return m.hdr && fs.existsSync(sdr) ? sdr : path.isAbsolute(m.path) ? m.path : path.join(dir, m.path); };
  // 인물 뒤로(사람 뒤 글씨·가상 배경) 마스크 — 서버 내보내기와 같은 파일(cache/matte_<열쇠>.mp4). 이걸 안 넘기면 사람 뒤로 가야 할
  // 글씨·배경이 사람을 덮는다. 없으면 서버에 만들라고 요청한다
  const mattePath = k => path.join(cache, `matte_${k}.mp4`);
  for (const c of snap.tracks.flatMap(t => t.clips).filter(behindOn)) {
    const k = matteKey(snap, c);
    if (fs.existsSync(mattePath(k))) continue;
    const r = await fetch(BASE + q(`/cache/matte_${k}.mp4`));
    if (!r.ok) throw new Error(`인물 마스크를 만들지 못함: ${c.id} (${r.status})`);
    await r.arrayBuffer();
  }
  await ensureVoices(snap, cache, resolveMedia); // 울림 제거 소리 (서버 내보내기와 같은 파일)
  const opts = { resolveMedia, textPngPath: k => path.join(cache, 'text', `${k}.png`), mattePath, voicePath: (id, v) => voiceFile(cache, id, v) };
  const total = projectDuration(snap), fps = snap.canvas.fps, N = Math.round(120 * fps);
  const chunks = [];
  for (let k = 0; (k * N) / fps < total - 1e-6; k++) chunks.push([(k * N) / fps, Math.min(total, ((k + 1) * N) / fps)]);
  const tmp = path.join(path.dirname(out), `.bake_${process.pid}`);
  const parts = chunks.map((_, i) => `${tmp}.part${i}.mp4`), tA = `${tmp}.audio.m4a`, tV = `${tmp}.video.mp4`, list = `${tmp}.txt`;
  const videos = chunks.map(([a, b], i) => buildRenderArgs(snap, { ...opts, from: a, to: b, output: parts[i], streams: 'video' }));
  const missing = videos.reduce((n, v) => n + v.missing.length, 0);
  if (missing) throw new Error(`텍스트 렌더 캐시 ${missing}개 없음 — ${from} 편집기 화면을 열어 두면 생성됩니다`);
  try {
    console.error(`[bake] ${from} ${total.toFixed(1)}초 · 숨김 ${hide.join(',')} → ${out}`);
    const audio = buildRenderArgs(snap, { ...opts, output: tA, streams: 'audio' });
    await ff(audio.args.filter(a => a !== '-progress' && a !== 'pipe:1'));
    for (let i = 0; i < videos.length; i++) { console.error(`[bake] 영상 ${i + 1}/${videos.length}`); await ff(videos[i].args.filter(a => a !== '-progress' && a !== 'pipe:1')); }
    fs.writeFileSync(list, parts.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
    await ff(['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tV]);
    await ff(['-y', '-hide_banner', '-loglevel', 'error', '-i', tV, '-i', tA, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart', out]);
  } finally { for (const f of [tA, tV, list, ...parts]) fs.rmSync(f, { force: true }); }
  return { out, snap };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
  if (argv[0] !== 'bake' || !opt('from') || !opt('out')) { console.error('사용: node tools/shorts.mjs bake --from <롱폼 프로젝트> --out <파일.mp4> [--hide t_captions,…] [--keep fx_t_ab12cd,fx_cta*,…]'); process.exit(1); }
  const out = path.resolve(opt('out'));
  fs.mkdirSync(path.dirname(out), { recursive: true });
  bake({ from: opt('from'), out, hide: (opt('hide') || 't_captions').split(','), keep: opt('keep') ? opt('keep').split(',') : null }).then(r => console.log(`✓ ${r.out}`), e => { console.error('오류:', e.message); process.exit(1); });
}
