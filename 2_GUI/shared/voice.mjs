// 소리 다듬기 — 내보내기(ffmpeg 필터)와 미리보기(Web Audio 노드)가 이 파일의 수치만 쓴다.
//   목소리 보정 (track.voice): 그 트랙 소리를 합친 뒤 저음 웅웅거림 정리 → 탁한 대역 살짝 빼기 → 또렷한 대역 살짝 올리기
//                             → 압축(큰 소리만 3:1 로 눌러 말소리 크기를 고르게). 음색은 거의 그대로, 들쭉날쭉함만 줄인다.
//   최종 음량 (project.audio.gain): 전체를 gain dB 만큼 올리고 리미터로 순간 최대를 CEILING 아래로 묶는다.
//   자동 맞춤 (서버 POST /api/audio/loudness): ① 목소리 소스(원본 파일)마다 통합 음량을 LEVEL_TARGET 에 맞추고(클립 볼륨)
//                                             ② 완성본 통합 음량이 MASTER_TARGET 이 되게 gain 을 잰다.
// 효과음 기준(순간 최대 -33 LUFS ≈ 대사보다 8LU 작게)은 보정 전 대사 약 -25 LUFS 에 맞춰져 있다.
// LEVEL_TARGET -21 로 맞춘 목소리가 압축을 거치면 약 -25 가 되고, 최종 음량이 대사·효과음을 같은 만큼 올려 비율이 유지된다.
export const VOICE = {
  highpass: 80,                                            // Hz
  eq: [{ f: 250, q: 1, g: -2 }, { f: 3500, q: 1, g: 2.5 }], // 탁함 -2dB, 또렷함 +2.5dB
  comp: { threshold: -22, knee: 12, ratio: 3, attack: 0.005, release: 0.15 }, // dB(무릎 = 문턱을 가운데 둔 폭), 초
};
export const LEVEL_TARGET = -21;  // 보정 전 목소리 소스 통합 음량 (LUFS)
export const MASTER_TARGET = -14; // 완성본 통합 음량 (LUFS, 유튜브 기준)
export const CEILING = -2.8;      // 리미터 상한 (dBFS) — 샘플 사이 최고점(트루 피크)·AAC 인코딩으로 1.3dB 쯤 넘친다(-2 → -0.7dBTP 실측). 유튜브 권장 -1dBTP 안에 들게
export const GAIN_RANGE = [-24, 30];
export const masterOn = p => p.audio?.gain != null; // 한 번도 맞추지 않은 프로젝트는 예전과 똑같이 낸다

// 목소리 프리셋 — 촬영 환경별로 한 번에 거는 묶음 (클립 값 + 트랙 🎙). UI '소리 › 목소리 프리셋'과 CLI voicepreset 이 같은 함수를 쓴다.
// 적용 뒤에는 반드시 자동 맞춤(소스별 크기·완성본 음량)을 한다 — 울림을 빼면 소리가 4~6dB 작아진다. 두 통로 모두 이어서 돌린다.
export const VOICE_PRESETS = {
  classroom: { label: '강의실 (울림 제거)', hint: '멀리서 찍어 울리는 강의·행사 소리. 울림과 소음을 걷어 내고 목소리를 앞으로.', clip: { dereverb: 0.9 }, voice: true },
  clean: { label: '기본 (보정만)', hint: '가까운 마이크로 찍은 소리. 울림 제거 없이 목소리 보정만.', clip: { dereverb: 0 }, voice: true },
};
// 말소리가 있는 영상 트랙(소리 있는 영상 클립이 하나라도 있는 트랙)의 클립 전부에 건다 — 일부 컷만 울림이 남지 않게
export function voicePresetOps(p, key) {
  const s = VOICE_PRESETS[key];
  if (!s) throw new Error(`목소리 프리셋 없음: ${key} (${Object.keys(VOICE_PRESETS).join(', ')})`);
  const talks = c => c.type === 'video' && !c.muted && p.media.find(m => m.id === c.mediaId)?.hasAudio;
  const ops = [];
  for (const t of p.tracks) {
    const ids = t.kind === 'video' && !t.muted ? t.clips.filter(talks).map(c => c.id) : [];
    if (!ids.length) continue;
    ops.push({ op: 'updateTrack', id: t.id, set: { voice: s.voice } }, { op: 'update', ids, set: s.clip });
  }
  return ops;
}

const lin = db => 10 ** (db / 20);
const r4 = n => (Math.round(n * 1e4) / 1e4).toString();

export function ffVoiceChain() {
  const { highpass, eq, comp: c } = VOICE;
  return [
    `highpass=f=${highpass}`,
    ...eq.map(e => `equalizer=f=${e.f}:t=q:w=${e.q}:g=${e.g}`),
    `acompressor=threshold=${r4(lin(c.threshold))}:ratio=${c.ratio}:attack=${c.attack * 1000}:release=${c.release * 1000}:knee=${r4(lin(c.knee))}:detection=peak`,
  ].join(',');
}
export const ffMasterChain = audio => `volume=${r4(audio.gain)}dB,alimiter=limit=${r4(lin(CEILING))}:attack=5:release=50:level=disabled:latency=1`;

// ── 미리보기 ──
// Web Audio 압축기는 스스로 보정 이득(makeup)을 붙인다 → 문턱보다 한참 작은 소리를 통과시켜 그 이득을 재고 되돌린다.
// ffmpeg 무릎은 문턱을 가운데 둔 폭, Web Audio 무릎은 문턱 위쪽 폭이라 문턱을 무릎 절반만큼 내려 맞춘다.
const compressor = (ac, o) => new DynamicsCompressorNode(ac, o);
const voiceComp = () => { const c = VOICE.comp; return { threshold: c.threshold - c.knee / 2, knee: c.knee, ratio: c.ratio, attack: c.attack, release: c.release }; };
const limiterOpts = () => ({ threshold: CEILING, knee: 0, ratio: 20, attack: 0.001, release: 0.05 });
const makeups = new Map();
function makeup(opts) {
  const key = JSON.stringify(opts);
  if (!makeups.has(key)) {
    const sr = 48000, oc = new OfflineAudioContext(1, sr / 2, sr);
    const osc = new OscillatorNode(oc, { frequency: 1000 }), g = new GainNode(oc, { gain: 0.003 }); // -50dBFS
    osc.connect(g).connect(compressor(oc, opts)).connect(oc.destination);
    osc.start();
    makeups.set(key, oc.startRendering().then(buf => {
      const d = buf.getChannelData(0).subarray(sr / 4);
      const rms = Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length);
      return rms > 0 ? rms / (0.003 / Math.SQRT2) : 1;
    }).catch(() => 1));
  }
  return makeups.get(key);
}
// 압축기 + 보정 이득 되돌리기. { input, output }
function compChain(ac, opts) {
  const comp = compressor(ac, opts), undo = new GainNode(ac, { gain: 1 });
  comp.connect(undo);
  makeup(opts).then(m => { undo.gain.value = 1 / m; });
  return { input: comp, output: undo, nodes: [comp, undo] };
}
export function voiceNodes(ac) {
  const { highpass, eq } = VOICE;
  const hp = new BiquadFilterNode(ac, { type: 'highpass', frequency: highpass, Q: Math.SQRT1_2 });
  const eqs = eq.map(e => new BiquadFilterNode(ac, { type: 'peaking', frequency: e.f, Q: e.q, gain: e.g }));
  const cc = compChain(ac, voiceComp());
  [hp, ...eqs].reduce((a, b) => a.connect(b)).connect(cc.input);
  return { input: hp, output: cc.output, nodes: [hp, ...eqs, ...cc.nodes] };
}
export function masterNodes(ac, audio) {
  const g = new GainNode(ac, { gain: lin(audio.gain) });
  const cc = compChain(ac, limiterOpts());
  g.connect(cc.input);
  return { input: g, output: cc.output, nodes: [g, ...cc.nodes] };
}
