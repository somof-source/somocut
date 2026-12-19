// 프로젝트 → ffmpeg 인자. 내보내기와 스냅샷(한 프레임) 모두 이 한 함수로 만든다.
// streams: 'video' | 'audio' | 'both'. 내보내기는 영상·소리를 따로 렌더해 합친다 —
// 입력이 수십 개인 한 그래프에서 영상·소리를 동시에 처리하면 ffmpeg 스케줄러가 서로를 기다리며 멈출 수 있기 때문.
import fs from 'node:fs';
import { clipDuration, clipEnd, clipSpeed, sourceAt, clipTransform, findMedia, projectDuration, textCacheKey, textStyle } from './shared/ops.mjs';
import { ffmpegColorFilter } from './shared/color.mjs';
import { audioChain, audioVariant } from './shared/clip.mjs';
import { fileURLToPath } from 'node:url';
import { ffCleanup } from './shared/cleanup.mjs';
import { ffSkin, skinOn, skinKey } from './shared/skin.mjs';
import { behindOn, matteKey } from './shared/behind.mjs';
import { ffKf, hasKf, kfValue } from './shared/keyframes.mjs';
import { ffVoiceChain, ffMasterChain, masterOn } from './shared/voice.mjs';
import { usesAlpha, audioFadeIn, audioFadeOut, ffScaleExpr, ffDxExpr, ffDyExpr, ffRotExpr, ffBlurEnable, ffWrapExpr, WHIP_BLUR, isBurst, ffBurstCopies } from './shared/transitions.mjs';

const f3 = n => (Math.round(n * 1000) / 1000).toString();
// 잡음 제거(shared/denoise.mjs) RNNoise 모델 — 미리보기 소리 사본(server.mjs)도 이 경로를 쓴다
export const DENOISE_MODEL = fileURLToPath(new URL('./vendor/rnnoise/sh.rnnn', import.meta.url));

// voice/master = false: 목소리 보정·최종 음량을 빼고 낸다 (음량 측정용 — 보정 전 소리를 재야 할 때)
// mattePath = 인물 뒤로 글씨(shared/behind.mjs)의 마스크 파일 경로 (열쇠 → 경로). 없으면 그 글씨는 보통 글씨처럼 그린다
// voicePath = 울림 제거 소리 파일 경로 (소재 id, 세기 → 경로, ./dereverb.mjs). 켜져 있는데 파일이 없으면 멈춘다
export function buildRenderArgs(p, { from = 0, to, resolveMedia, textPngPath, mattePath, voicePath, output, snapshot = false, streams = 'both', voice = true, master = true }) {
  const wantVideo = streams !== 'audio', wantAudio = streams !== 'video' && !snapshot;
  const total = projectDuration(p);
  if (to == null) to = total;
  if (!snapshot && total <= 0) throw new Error('타임라인이 비어 있습니다');
  const span = Math.max(1 / p.canvas.fps, to - from);
  const { width: W, height: H, fps, background } = p.canvas;
  const f6 = n => (Math.round(n * 1e6) / 1e6).toString();
  // 가장 가까운 프레임 칸. 먼저 1e-4 프레임 단위로 털어 낸다 — 같은 경계가 앞 클립에선 19.2499999…(10.4999 프레임 → 10),
  // 뒤 클립에선 19.2500000…1(10.5000 → 11)로 계산되면 반올림이 갈려 그 사이 1프레임이 검정으로 빈다
  const grid = x => Math.round(Math.round(x * fps * 1e4) / 1e4) / fps;
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  const filters = [];
  const audioLabels = [];
  const missing = [];
  let inputIndex = 0;
  // 글씨·이미지 입력(한 장 반복)은 디코딩 스레드 1개 — ffmpeg 는 입력마다 코어 수만큼 스레드를 만들어,
  // 자막이 수백 개인 긴 영상에서 프로세스 스레드 한도(4096)를 넘어 'Resource temporarily unavailable' 로 실패했다
  const addInput = (...a) => { args.push(...a); return inputIndex++; };

  if (wantVideo) filters.push(`color=c=${background.replace('#', '0x')}:s=${W}x${H}:r=${fps}:d=${f3(span)},format=yuv420p[base]`);
  let cur = 'base', n = 0;

  const fadeChain = (clip, offset, len, alpha) => {
    const out = [], dur = clipDuration(clip);
    const pre = alpha ? 'fade' : 'afade', a = alpha ? ':alpha=1' : '';
    // 화면 투명도는 페이드·줌아웃·슉올라오기만 쓴다 (휩팬·줌인은 움직임만). 소리는 카메라 무빙(move)만 빼고 페이드 (audioFadeIn/Out).
    const inOk = alpha ? usesAlpha(clip.inEffect) : audioFadeIn(clip) > 0, outOk = alpha ? usesAlpha(clip.outEffect) : audioFadeOut(clip) > 0;
    // 페이드 시각은 '클립 기준 시각'으로 쓴다. 클립 중간(offset)부터 렌더할 때(스냅샷·구간 렌더)도 알파가 정확하도록
    // 페이드를 거는 동안만 프레임 시각을 offset 만큼 밀어 둔다 (ffmpeg fade 는 음수 시작을 받지 않음)
    if (inOk && clip.fadeIn > 0 && offset < clip.fadeIn) out.push(`${pre}=t=in:st=0:d=${f3(clip.fadeIn)}${a}`);
    if (outOk && clip.fadeOut > 0 && dur - clip.fadeOut < offset + len) out.push(`${pre}=t=out:st=${f3(dur - clip.fadeOut)}:d=${f3(clip.fadeOut)}${a}`);
    if (!out.length || offset <= 1e-6) return out;
    const sp = alpha ? 'setpts' : 'asetpts';
    return [`${sp}=PTS+${f3(offset)}/TB`, ...out, `${sp}=PTS-${f3(offset)}/TB`];
  };

  // 휩팬·줌: 크기(scale, eval=frame)·가로 블러·위치 식. 공식은 shared/transitions.mjs (미리보기와 동일)
  // anchor: [ax, ay] 를 주면 그 점을 기준으로 크기 변화 (텍스트 = 글자 중심). 없으면 레이어 중심 (cx, cy)
  // 키프레임(shared/keyframes.mjs) → 크기 배율·위치 변화·각도 식. 영상·이미지는 기본 크기가 w·h 에 이미 들어 있어 배율 = 값/기본값,
  // 텍스트는 글자 PNG 가 기본 스타일로 그려져 있어 배율 = 값 그대로, 위치는 기본 위치와의 차이만큼 옮긴다
  const kfMotion = (clip, Lloc, Lglob) => {
    const T = clip.type === 'text', P = T ? { x: 'style.x', y: 'style.y', s: 'scale' } : { x: 'transform.x', y: 'transform.y', s: 'transform.scale' };
    const base = T ? { ...textStyle(clip), s: clip.scale ?? 1 } : { ...clipTransform(clip), s: clipTransform(clip).scale };
    const sK = ffKf(clip, P.s, Lloc), xK = ffKf(clip, P.x, Lglob), yK = ffKf(clip, P.y, Lglob), rK = T ? null : ffKf(clip, 'rotation', Lloc);
    return {
      S: sK ? (T ? `(${sK})` : `((${sK})/${f6(base.s)})`) : T && base.s !== 1 ? f6(base.s) : null,
      DX: xK ? `((${xK})-${f6(base.x)})` : null,
      DY: yK ? `((${yK})-${f6(base.y)})` : null,
      R: rK ? `((${rK})*PI/180)` : !T && clip.rotation ? f6((clip.rotation * Math.PI) / 180) : null,
    };
  };
  const join = (op, ...xs) => (xs.filter(Boolean).length ? xs.filter(Boolean).map(x => `(${x})`).join(op) : null);
  const motion = (clip, offset, place, bw, bh, cx, cy, anchor) => {
    // 크기 식의 t 는 이 레이어 첫 프레임(프레임 칸에 맞춘 grid(place))부터 잰다. 위치 식은 실제 시각이라, 반올림 차이를 더해 같은 시각으로 맞춘다
    // (안 맞추면 구간 안에서 시작하는 클립만 크기가 위치보다 최대 반 프레임 늦어, 함께 움직여야 할 두 클립이 벌어진다. 스냅샷은 place=0 이라 드러나지 않음)
    const Lloc = `max(t+${f3(offset + grid(place) - place)},0)`, Lglob = `(t-${f3(place)}+${f3(offset)})`, K = kfMotion(clip, Lloc, Lglob);
    const S = join('*', ffScaleExpr(clip, Lloc), K.S), DX = join('+', ffDxExpr(clip, Lglob), K.DX), DY = join('+', ffDyExpr(clip, Lglob), K.DY);
    const R = join('+', ffRotExpr(clip, Lloc), K.R), B = ffBlurEnable(clip, Lloc), WX = ffWrapExpr(clip, Lloc);
    const chain = [];
    // 휩팬(영상·그림): 프레임을 옆으로 두 장 이어 붙이고(오른쪽 = 감싸기 복사) 폭만큼 잘라 낸다 → 밀려 나간 쪽이 반대편에서 들어온다.
    //   왼쪽으로 W·dx 만큼 밀기 = 자르는 시작점 mod(-dx·W, 폭). 4·폭을 더해 음수 나머지를 피한다
    if (WX) chain.push(`pad=w=iw*2:h=ih:x=0:y=0:color=0x00000000`, `fillborders=right=${bw}:mode=wrap`,
      `crop=w=${bw}:h=${bh}:x='mod(4*${bw}-(${WX})*${W},${bw})':y=0`);
    // 순서 주의: 회전 → (블러) → 크기 변화. 프레임마다 크기가 바뀌는 scale(eval=frame) 뒤에 rotate 를 두면
    // rotate 가 첫 프레임 크기만 기억해 그림이 깨진다. 크기 변화는 맨 끝(overlay 직전)에 둔다.
    // 회전(영상·이미지만): 잘리지 않게 대각선 크기의 투명 캔버스에서 중심 기준으로 돌린다 → 위치 식은 w/2·h/2 기준 그대로
    // 빈 곳은 반드시 '투명색'으로 칠한다 (c=none 은 칠하지 않음 = 이전 프레임이 남아 회전 잔상이 쌓인다)
    if (R) chain.push(`rotate=a='${R}':c=0x00000000:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`);
    if (B) chain.push(`gblur=sigma=${f3((WHIP_BLUR * H) / 1080)}:sigmaV=0:enable='${B}'`);
    if (S) chain.push(`scale=w='max(2,trunc(iw*${S}/2)*2)':h='max(2,trunc(ih*${S}/2)*2)':eval=frame`);
    const dx = DX ? `+(${DX})*W` : '', dy = DY ? `+(${DY})*H` : '';
    const pos = !(S || DX || DY || R) ? null
      : anchor ? `x='${f3(anchor[0])}-${f6(anchor[0] / bw)}*w${dx}':y='${f3(anchor[1])}-${f6(anchor[1] / bh)}*h${dy}':eval=frame`
      : `x='${cx}-w/2${dx}':y='${cy}-h/2${dy}':eval=frame`;
    return { chain, pos };
  };

  // 불투명도: 고정값은 colorchannelmixer 의 aa(알파 배율). 키프레임이면 프레임마다 값을 계산해 값이 바뀌는 프레임에서만
  // sendcmd 로 aa 를 바꾼다 (시각 = 이 입력의 첫 프레임 기준, 반 프레임 앞에 보내 그 프레임부터 적용).
  // 예전에는 geq(픽셀마다 식 계산)로 했는데, 화면 전체 크기 글씨·어둡게 판이 몇 초씩 깔리는 이전 영상에서 8초 렌더가 10분을 넘었다.
  let opN = 0;
  const opacityChain = (clip, offset, len) => {
    if (hasKf(clip, 'opacity')) {
      const name = `colorchannelmixer@op${opN++}`;
      const at = k => Math.round(Math.max(0, Math.min(1, kfValue(clip, 'opacity', offset + k / fps))) * 1000) / 1000;
      const cmds = [];
      let last = at(0);
      for (let k = 1, N = Math.ceil(len * fps) + 2; k <= N; k++) {
        const v = at(k);
        if (v !== last) { cmds.push(`${f6(Math.max(0, (k - 0.5) / fps))} ${name} aa ${v}`); last = v; }
      }
      return [...(cmds.length ? [`sendcmd=c='${cmds.join(';')}'`] : []), `${name}=aa=${at(0)}`];
    }
    return (clip.opacity ?? 1) < 1 ? [`colorchannelmixer=aa=${f3(clip.opacity)}`] : [];
  };

  // 원본 입력: 타임라인 구간 [offset, offset+len] 에 해당하는 원본 구간만 읽는다
  const sourceInput = (clip, offset, len, file) => addInput('-ss', f3(sourceAt(clip, offset)), '-t', f3(len * clipSpeed(clip)), '-i', file);

  // [cur] 위에 [v n] 을 얹어 [b n] 을 만든다. 인물 뒤로(shared/behind.mjs) 클립이면 얹은 뒤, 같은 [cur] 에서 사람만(마스크) 오려
  // 다시 위에 덮는다 — 글씨(사람 뒤 글씨)·영상/그림(사람 뒤 배경) 공용. 마스크 파일이 없으면 보통처럼 얹는다
  const overlayBehindable = (n, clip, pos, enable, placeF, endF, offset, len) => {
    const matte = behindOn(clip) && mattePath ? mattePath(matteKey(p, clip)) : null;
    if (!(matte && fs.existsSync(matte))) { filters.push(`[${cur}][v${n}]overlay=${pos}:eof_action=pass:${enable}[b${n}]`); return; }
    const mi = addInput('-threads', '1', '-ss', f3(offset), '-t', f3(len), '-i', matte); // 마스크는 클립 시작 시각부터
    filters.push(`[${cur}]split[bh${n}a][bh${n}b]`);
    filters.push(`[bh${n}a][v${n}]overlay=${pos}:eof_action=pass:${enable}[bh${n}t]`);
    filters.push(`[bh${n}b]trim=start=${f6(placeF)}:end=${f6(endF)},setpts=PTS-STARTPTS,format=yuva420p[bh${n}w]`);
    filters.push(`[${mi}:v]fps=${fps},scale=${W}:${H},format=gray,setpts=PTS-STARTPTS[bh${n}m]`);
    filters.push(`[bh${n}w][bh${n}m]alphamerge,setpts=PTS+${f6(placeF)}/TB[bh${n}p]`);
    filters.push(`[bh${n}t][bh${n}p]overlay=eof_action=pass:${enable}[b${n}]`);
  };
  const audioFrom = (idx, clip, offset, len, place, track) => {
    const vol = clip.volume ?? 1, vK = ffKf(clip, 'volume', `(t+${f3(offset)})`); // 볼륨 키프레임 → 프레임마다 식
    if (clip.muted || (vol <= 0 && !vK)) return;
    const av = audioVariant(clip);
    if (av.rv > 0) { // 울림 제거: 원본 소리 대신 미리 만든 파일의 같은 구간을 읽는다
      const f = voicePath?.(clip.mediaId, av.rv);
      if (!f || !fs.existsSync(f)) throw new Error(`울림 제거 소리 파일 없음: ${clip.id} (렌더 전에 ensureVoices 필요)`);
      idx = sourceInput(clip, offset, len, f);
    }
    const chain = ['asetpts=PTS-STARTPTS', ...audioChain(av, DENOISE_MODEL), vK ? `volume=eval=frame:volume='${vK}'` : `volume=${f3(vol)}`, ...fadeChain(clip, offset, len, false), `adelay=${Math.round(place * 1000)}:all=1`];
    const label = `a${n}`;
    filters.push(`[${idx}:a]${chain.join(',')}[${label}]`);
    audioLabels.push({ label, track });
  };
  // 무음 채우기(apad)는 길이를 정해 준다 — 길이 없이 두면 끝없이 무음을 만들어, 출력이 끝난 뒤에도 ffmpeg 가 100% CPU 로 멈추지 않았다
  // 소리 합치기: 목소리 보정 트랙은 그 트랙 소리를 먼저 합쳐 보정 체인을 거친 뒤, 전체를 합쳐 최종 음량을 건다 (shared/voice.mjs)
  const mixAudio = () => {
    const ins = [], byTrack = new Map();
    for (const a of audioLabels) { if (!byTrack.has(a.track)) byTrack.set(a.track, []); byTrack.get(a.track).push(a.label); }
    for (const [track, labels] of byTrack) {
      if (!(voice && track.voice)) { ins.push(...labels); continue; }
      const L = `vb${ins.length}`;
      filters.push(`${labels.map(l => `[${l}]`).join('')}amix=inputs=${labels.length}:duration=longest:normalize=0,${ffVoiceChain()}[${L}]`);
      ins.push(L);
    }
    const tail = master && masterOn(p) ? `,${ffMasterChain(p.audio)}` : '';
    // 맨 앞에 전체 길이 무음을 깐다. 타임라인이 소리 없는 소재로 시작하면 소리가 늦게 시작하는데, 그 앞 공백이 파일에 안 남아
    // 소리를 읽는 쪽(받아쓰기, 쉼 찾기, 음량)이 그만큼 앞당겨진 시각으로 계산했다
    filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(span)}[asil]`);
    filters.push(`[asil]${ins.map(l => `[${l}]`).join('')}amix=inputs=${ins.length + 1}:duration=longest:normalize=0,apad=whole_dur=${f3(span)},atrim=0:${f3(span)}${tail}[aout]`);
  };

  for (const track of p.tracks) {
    const visual = track.kind !== 'audio';
    if (visual && track.hidden) continue;
    for (const clip of track.clips) {
      const s = clip.start, e = clipEnd(clip);
      // 같은 트랙의 다음 클립과 1프레임 미만 틈(손으로 자를 때 생기는 몇 ms)이면 화면은 다음 클립 시작까지 이어 그린다 —
      // 틈이 프레임 칸에 걸리면 어느 클립도 그리지 않는 검정 1프레임이 생긴다. 소리는 정확한 길이 그대로.
      const nextStart = track.clips.reduce((m, c) => (c !== clip && c.start >= e - 1e-6 && c.start < m ? c.start : m), Infinity);
      const eVis = nextStart - e < 1 / fps ? nextStart : e;
      const a = Math.max(s, from), b = Math.min(e, to);
      if (b - a <= 1e-4) continue;
      // 구간으로 나눠 렌더할 때(내보내기 120초씩) 이음매에 반 프레임도 안 걸친 자투리는 그리지 않는다. 아래 '최소 1프레임' 규칙이
      // 자투리까지 1프레임으로 늘려, 이음매 옆에서 바뀌는 자막이 앞뒤 겹쳐 찍혔다. 진짜로 1프레임보다 짧은 클립은 그대로 1프레임 그린다
      const cut = s < from - 1e-6 || eVis > to + 1e-6;
      if (!wantAudio && cut && grid(Math.min(eVis, to) - from) <= grid(a - from)) continue;
      const offset = a - s, place = a - from, len = b - a;
      n++;
      // 화면 레이어는 프레임 칸(1/fps)에 맞춘다: [시작, 다음 클립 시작) 반열림 구간 → 이웃 컷 사이에 빈 프레임(검정 깜빡임)도 겹침도 없다.
      // 소리는 정확한 시각(place)을 그대로 쓴다.
      const placeF = grid(place), endF = Math.max(placeF + 1 / fps, grid(Math.min(eVis, to) - from));
      // 경계는 반 프레임 앞으로: 프레임 시각(k/fps)이 경계와 정확히 겹치면 반올림 방향에 따라 양쪽 클립 모두에서 빠져 검정 1프레임이 생긴다
      const half = 0.5 / fps;
      const enable = `enable='gte(t,${f6(placeF - half)})*lt(t,${f6(endF - half)})'`;
      // 클립 마지막 프레임을 2프레임 복제 — 원본 길이가 프레임 칸보다 살짝 짧아도 끝까지 그림이 있게
      const hold = `tpad=stop_mode=clone:stop_duration=${f6(2 / fps)}`;

      if (clip.type === 'text') {
        if (!wantVideo) continue;
        const key = textCacheKey(clip, p.canvas);
        const png = textPngPath(key);
        if (!fs.existsSync(png)) { missing.push({ id: clip.id, key, text: clip.text }); continue; }
        const idx = addInput('-threads', '1', '-loop', '1', '-framerate', String(fps), '-t', f3(len), '-i', png);
        const ts = textStyle(clip);
        const mo = motion(clip, offset, place, W, H, W / 2, H / 2, [ts.x * W, ts.y * H]);
        const chain = ['format=rgba', hold, ...opacityChain(clip, offset, len), ...fadeChain(clip, offset, len, true), ...mo.chain, `setpts=PTS-STARTPTS+${f6(placeF)}/TB`];
        filters.push(`[${idx}:v]${chain.join(',')}[v${n}]`);
        overlayBehindable(n, clip, mo.pos || '0:0', enable, placeF, endF, offset, len);
        cur = `b${n}`;
        continue;
      }

      const m = findMedia(p, clip.mediaId);
      if (!m) throw new Error(`미디어 없음: ${clip.mediaId}`);
      const file = resolveMedia(m);
      if (!fs.existsSync(file)) throw new Error(`원본 파일 없음: ${file}`);

      if (clip.type === 'audio' || !wantVideo) {
        if (!wantAudio || track.muted || clip.type === 'image' || !m.hasAudio || (visual && track.hidden && clip.type !== 'audio')) continue;
        const idx = sourceInput(clip, offset, len, file);
        audioFrom(idx, clip, offset, len, place, track);
        continue;
      }

      const idx = clip.type === 'image'
        ? addInput('-threads', '1', '-loop', '1', '-framerate', String(fps), '-t', f3(len), '-i', file)
        : sourceInput(clip, offset, len, file);

      const tf = clipTransform(clip);
      const k = Math.min(W / m.width, H / m.height) * tf.scale;
      const w = Math.max(2, Math.round((m.width * k) / 2) * 2), h = Math.max(2, Math.round((m.height * k) / 2) * 2);
      const x = Math.round(W * tf.x - w / 2), y = Math.round(H * tf.y - h / 2);
      const sp = clipSpeed(clip);
      // 얼룩 지우기(shared/cleanup.mjs): 원본 해상도에서 delogo — 디코딩 파일(SDR 사본 등) 크기가 달라도 소재 크기로 맞춘 뒤 지운다
      const clean = clip.type === 'video' && clip.cleanup?.length ? [`scale=${m.width}:${m.height}`, ...ffCleanup(clip, m.width, m.height)] : [];
      const pre = [Math.abs(sp - 1) > 1e-6 ? `setpts=(PTS-STARTPTS)/${sp}` : 'setpts=PTS-STARTPTS', `fps=${fps}`, hold, ...clean, `scale=${w}:${h}:flags=bicubic`];
      // 피부 보정(shared/skin.mjs): 화면 크기로 줄인 뒤·색보정 전에 건다 — 갈라졌다 합쳐지는 필터라 여기서 체인을 끊고 라벨로 잇는다
      let src = `${idx}:v`, chain = [...pre, 'format=rgba'];
      if (skinOn(clip)) {
        filters.push(`[${src}]${pre.join(',')}[sk${n}i]`, ...ffSkin(`sk${n}i`, `sk${n}x`, skinKey(clip), w, h, `sk${n}`));
        src = `sk${n}x`; chain = ['format=rgba'];
      }
      const color = ffmpegColorFilter(clip.color);
      if (color) chain.push(color);
      chain.push(...opacityChain(clip, offset, len));
      if (clip.radius > 0) { // 모서리 둥글기: 둥근 사각형 밖은 투명 (가장자리 1px 안티앨리어싱) — 미리보기의 roundRect 와 같은 모양
        const R = Math.round(Math.min(w, h) * clip.radius), ex = w - 1 - R, ey = h - 1 - R;
        chain.push(`geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*clip(${R}+0.5-hypot(max(0,max(${R}-X,X-${ex})),max(0,max(${R}-Y,Y-${ey}))),0,1)'`);
      }
      if (isBurst(clip)) { // 흩뿌리기: 같은 프레임을 복제해 복제본마다 크기·회전·위치 식을 따로 건다 (공식은 shared/transitions.mjs)
        const copies = ffBurstCopies(clip, `(t+${f3(offset)})`, `(t-${f3(place)}+${f3(offset)})`, W / H);
        const cx = Math.round(W * tf.x), cy = Math.round(H * tf.y);
        chain.push(...fadeChain(clip, offset, len, true), `split=${copies.length}${copies.map((_, i) => `[v${n}s${i}]`).join('')}`);
        filters.push(`[${src}]${chain.join(',')}`);
        copies.forEach((P, i) => {
          filters.push(`[v${n}s${i}]rotate=a='${P.R}':c=0x00000000:ow='hypot(iw,ih)':oh='hypot(iw,ih)',scale=w='max(2,trunc(iw*${P.S}/2)*2)':h='max(2,trunc(ih*${P.S}/2)*2)':eval=frame,setpts=PTS+${f6(placeF)}/TB[v${n}c${i}]`);
          filters.push(`[${cur}][v${n}c${i}]overlay=x='${cx}-w/2+${P.DX}*W':y='${cy}-h/2+${P.DY}*H':eval=frame:eof_action=pass:${enable}[b${n}c${i}]`);
          cur = `b${n}c${i}`;
        });
        continue;
      }
      if (clip.backdrop > 0) { // 뒤 흐리게(미리보기 backdropBlur 와 같은 세기): 지금까지 합성한 화면을 흐린 사본을 이 클립의 페이드로 덮는다
        const win = `between(t,${f6(placeF - half)},${f6(endF - half)})`, t0 = placeF - offset, fades = [];
        // 페이드 시작이 렌더 구간보다 앞이면(구간 렌더·스냅샷이 페이드 도중에서 시작) 음수가 된다 — ffmpeg fade 는 음수 시작을 받지 않아
        // 렌더가 멈췄다(3번 엔딩 CTA 의 뒤 흐리게). 그동안만 프레임 시각을 밀어 둔다 (fadeChain 과 같은 방법)
        const st = [];
        if (clip.fadeIn > 0 && offset < clip.fadeIn) st.push(['in', t0, clip.fadeIn]);
        if (clip.fadeOut > 0) st.push(['out', t0 + clipDuration(clip) - clip.fadeOut, clip.fadeOut]);
        const sh = Math.max(0, ...st.map(x => -x[1]));
        for (const [k, a, d] of st) fades.push(`fade=t=${k}:st=${f3(a + sh)}:d=${f3(d)}:alpha=1`);
        if (sh > 0 && fades.length) { fades.unshift(`setpts=PTS+${f3(sh)}/TB`); fades.push(`setpts=PTS-${f3(sh)}/TB`); }
        filters.push(`[${cur}]split[k${n}a][k${n}b]`);
        filters.push(`[k${n}b]gblur=sigma=${f3((clip.backdrop * H) / 1080)}:enable='${win}',format=rgba${fades.map(x => ',' + x).join('')}[k${n}c]`);
        filters.push(`[k${n}a][k${n}c]overlay=eof_action=pass:enable='${win}'[k${n}d]`);
        cur = `k${n}d`;
      }
      // 뒤 채우기(clip.fill): 이 클립이 화면을 다 못 덮을 때(화면 녹화 1668px 등) 그 아래가 비치지 않게, 보이는 동안 뒤에 단색 화면을 깐다
      if (clip.fill) {
        filters.push(`color=c=${clip.fill.replace('#', '0x')}:s=${W}x${H}:r=${fps}:d=${f3(len)},format=rgba${fadeChain(clip, offset, len, true).map(f => ',' + f).join('')},setpts=PTS-STARTPTS+${f6(placeF)}/TB[fl${n}]`);
        filters.push(`[${cur}][fl${n}]overlay=eof_action=pass:${enable}[fb${n}]`);
        cur = `fb${n}`;
      }
      const mo = motion(clip, offset, place, w, h, Math.round(W * tf.x), Math.round(H * tf.y));
      chain.push(...fadeChain(clip, offset, len, true), ...mo.chain, `setpts=PTS+${f6(placeF)}/TB`);
      filters.push(`[${src}]${chain.join(',')}[v${n}]`);
      overlayBehindable(n, clip, mo.pos || `x=${x}:y=${y}`, enable, placeF, endF, offset, len);
      cur = `b${n}`;

      if (wantAudio && clip.type === 'video' && m.hasAudio && !track.muted) audioFrom(idx, clip, offset, len, place, track);
    }
  }

  if (wantVideo) filters.push(`[${cur}]format=yuv420p[vout]`);
  if (streams === 'audio') {
    if (audioLabels.length) mixAudio();
    else filters.push(`anullsrc=r=48000:cl=stereo,atrim=0:${f3(span)}[aout]`);
    args.push('-filter_complex', filters.join(';'), '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-t', f3(span), output);
  } else if (streams === 'video' && !snapshot) {
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-an',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p', '-t', f3(span),
      '-progress', 'pipe:1', '-nostats', output);
  } else if (snapshot) {
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-frames:v', '1', output);
  } else {
    let aout;
    if (audioLabels.length) {
      mixAudio();
      aout = '[aout]';
    } else {
      const idx = addInput('-f', 'lavfi', '-t', f3(span), '-i', 'anullsrc=r=48000:cl=stereo');
      aout = `${idx}:a`;
    }
    args.push('-filter_complex', filters.join(';'), '-map', '[vout]', '-map', aout,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-t', f3(span), '-movflags', '+faststart',
      '-progress', 'pipe:1', '-nostats', output);
  }
  return { args, missing, duration: span };
}
