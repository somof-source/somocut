// 오른쪽 패널: [세부정보/속성] [AI 에이전트]
import { store, subscribe, h, setUI, selectedClips, dispatch, api, emit } from './store.js';
import { findMedia, projectDuration, textStyle, clipSpeed } from '/shared/ops.mjs';
import { PRESETS } from '/shared/color.mjs';
import { TRANSITION_EFFECTS } from '/shared/transitions.mjs';
import { GAIN_RANGE, MASTER_TARGET, LEVEL_TARGET, masterOn, VOICE_PRESETS, voicePresetOps } from '/shared/voice.mjs';
import { PITCH_MAX } from '/shared/dereverb.mjs';
import { control, group, applyPatch, targetsFor } from './controls.js';
import { colorControls } from './library.js';
import { FONTS, FONT_LABELS, BOX_STYLES } from './text.js';
import { renderAgent } from './agent.js';

const tabsEl = document.getElementById('rightTabs');
const contentEl = document.getElementById('rightContent');

export const RATIOS = [
  { label: '16:9', w: 1920, h: 1080 },
  { label: '9:16', w: 1080, h: 1920 },
  { label: '1:1', w: 1080, h: 1080 },
  { label: '4:5', w: 1080, h: 1350 },
  { label: '4:3', w: 1440, h: 1080 },
  { label: '21:9', w: 2560, h: 1080 },
];
// 해상도가 달라도(1280×720 = 16:9) 비율이 같으면 같은 이름으로 보여준다
export const ratioLabel = cv => RATIOS.find(r => Math.abs(r.w / r.h - cv.width / cv.height) < 0.005)?.label || '사용자 지정';

function renderTabs() {
  const pending = store.requests.filter(r => r.status === 'pending' || r.status === 'working').length;
  const sel = selectedClips();
  const propsLabel = sel.length ? '속성' : '세부정보';
  tabsEl.replaceChildren(
    h('button', { class: store.ui.rightTab === 'props' ? 'active' : '', onclick: () => setUI({ rightTab: 'props' }) }, propsLabel),
    h('button', { class: store.ui.rightTab === 'agent' ? 'active' : '', onclick: () => setUI({ rightTab: 'agent' }) }, '🤖 AI 에이전트', pending ? h('span', { class: 'count' }, pending) : null),
  );
}

function render() {
  if (!store.project) return;
  renderTabs();
  const scroll = contentEl.scrollTop;
  // 다시 그려도 입력 중이던 칸의 포커스·커서를 유지한다
  const ae = document.activeElement;
  const focused = contentEl.contains(ae) && ae.id ? ae.id : null;
  const caret = focused && ae.selectionStart != null ? [ae.selectionStart, ae.selectionEnd] : null;
  if (store.ui.rightTab === 'agent') contentEl.replaceChildren(renderAgent());
  else contentEl.replaceChildren(...renderProps().filter(Boolean));
  contentEl.scrollTop = scroll;
  const el = focused && document.getElementById(focused);
  if (el) { el.focus(); if (caret) el.setSelectionRange(...caret); }
}

function renderProps() {
  const sel = selectedClips();
  if (!sel.length) return renderDetails();
  const clip = sel[0].clip;
  const multi = sel.length > 1 ? h('div', { class: 'notice', style: { margin: '10px 12px 0' } }, `${sel.length}개 선택됨 — 바꾸는 값은 같은 종류 클립 모두에 적용됩니다`) : null;
  const kind = clip.type === 'image' ? 'video' : clip.type;
  const tabs = INSPECTOR_TABS[kind];
  const cur = tabs.find(t => t.id === store.ui.inspectorTab[kind]) || tabs[0];
  return [
    h('div', { class: 'subtabs' }, tabs.map(t => h('button', { class: t === cur ? 'active' : '', onclick: () => setUI({ inspectorTab: { ...store.ui.inspectorTab, [kind]: t.id } }) }, t.label))),
    multi,
    h('div', { class: 'inspector' }, ...cur.render(clip)),
  ];
}

function renderDetails() {
  const p = store.project;
  const cv = p.canvas;
  const rows = [
    ['이름', p.name], ['저장 위치', store.info?.projectDir || '—'], ['비율', ratioLabel(cv) + (cv.auto === false ? '' : ' (첫 영상 자동)')], ['해상도', `${cv.width} × ${cv.height}`],
    ['프레임 레이트', `${cv.fps.toFixed(2)}fps`], ['배경색', cv.background], ['길이', `${projectDuration(p).toFixed(2)}초`],
    ['미디어', `${p.media.length}개 · 원래 위치 유지 ${p.media.filter(m => m.inPlace).length}개`],
  ];
  return [
    h('div', { class: 'details' }, rows.flatMap(([k, v]) => [h('div', { class: 'k' }, k), h('div', { class: 'v' }, v)])),
    h('div', { class: 'details-foot' },
      h('button', { class: 'btn', onclick: () => api('POST', '/api/reveal', { path: 'project' }) }, 'Finder에서 열기'),
      h('span', { style: { width: '8px' } }),
      h('button', { class: 'btn', onclick: () => dispatch([{ op: 'matchCanvas' }]) }, '첫 영상에 맞추기'),
      h('span', { style: { width: '8px' } }),
      h('button', { class: 'btn', onclick: openCanvasModal }, '수정')),
    retimeBox(),
    audioBox(),
  ];
}

// 소리: 목소리 보정(트랙 🎙) + 최종 음량. 자동 맞춤은 서버가 소리만 렌더해 재고 클립 볼륨·최종 음량을 op 로 바꾼다 (CLI loudness 와 같은 통로)
let loudness = { busy: false, text: '' };
function audioBox() {
  const p = store.project, on = masterOn(p), voiceTracks = p.tracks.filter(t => t.voice);
  const fmt = v => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}dB`;
  const val = h('span', { class: 'muted' }, on ? fmt(p.audio.gain) : '꺼짐');
  const gain = h('input', { type: 'range', min: GAIN_RANGE[0], max: GAIN_RANGE[1], step: 0.5, value: on ? p.audio.gain : 0 });
  gain.oninput = () => { val.textContent = fmt(gain.value); };
  gain.onchange = () => dispatch([{ op: 'setAudio', gain: Number(gain.value) }]);
  const auto = async () => {
    loudness = { busy: true, text: '소리만 렌더해서 재는 중… (1~3분)' }; render();
    try {
      const r = await api('POST', '/api/audio/loudness', { level: store.project.tracks.some(t => t.voice), normalize: true });
      loudness = { busy: false, text: `완성본 ${r.after.I} LUFS · 순간 최대 ${r.after.peak}dB${r.media?.length ? ` · 소스별 ${r.media.map(m => `${m.name} ${m.gainDb > 0 ? '+' : ''}${m.gainDb}dB`).join(', ')}` : ''}` };
    } catch (e) { loudness = { busy: false, text: `실패: ${e.message}` }; }
    render();
  };
  const preset = h('select', { class: 'input' }, Object.entries(VOICE_PRESETS).map(([k, v]) => h('option', { value: k, title: v.hint }, v.label)));
  const applyPreset = async () => { await dispatch(voicePresetOps(store.project, preset.value)); await auto(); };
  return h('div', { class: 'group' }, h('div', { class: 'group-title' }, '소리'),
    h('div', { class: 'row' }, h('label', {}, '목소리 프리셋'), h('div', { class: 'inline' }, preset, h('button', { class: 'btn', disabled: loudness.busy, onclick: applyPreset }, '전체 적용'))),
    h('div', { class: 'row' }, h('label', {}, '최종 음량'), h('div', { class: 'inline' }, gain, val,
      on ? h('button', { class: 'btn', onclick: () => dispatch([{ op: 'setAudio', gain: null }]) }, '끄기') : null)),
    h('div', { class: 'row' }, h('label', {}, '목소리 보정'), h('span', {}, voiceTracks.length ? voiceTracks.map(t => (t.id === 'main' ? '메인' : t.name)).join(', ') : '없음 — 트랙 이름 옆 🎙 로 켭니다')),
    h('div', { class: 'row' }, h('label', {}, ''), h('button', { class: 'btn', disabled: loudness.busy, onclick: auto }, `자동 맞춤 (완성본 ${MASTER_TARGET} LUFS)`)),
    loudness.text ? h('div', { class: 'muted' }, loudness.text) : null,
    h('div', { class: 'muted' }, `자동 맞춤: 목소리 보정 트랙의 소스(원본 파일)마다 크기를 ${LEVEL_TARGET} LUFS로 맞추고(클립 볼륨), 완성본 전체를 유튜브 기준 ${MASTER_TARGET} LUFS로 올립니다. 리미터가 순간 최대를 묶습니다.`));
}

// 전체 배속: 영상·오디오는 빨라지고, 자막·이미지·전환은 같은 비율로 당겨져 싱크가 유지된다 (retime op)
function retimeBox() {
  // 전체 배속은 항상 원본 기준: 1 = 원본 속도, 1.2 = 원본의 1.2배. 지금 값이 입력칸에 보인다.
  const cur = store.project.globalSpeed || 1;
  const input = h('input', { type: 'number', value: cur, min: 0.25, max: 4, step: 0.05, style: { width: '70px' } });
  const d = projectDuration(store.project);
  const hint = h('span', { class: 'muted' });
  const upd = () => { const v = Number(input.value); hint.textContent = v > 0 ? `${d.toFixed(1)}초 → ${(d * cur / v).toFixed(1)}초` : ''; };
  input.oninput = upd; upd();
  return h('div', { class: 'group' }, h('div', { class: 'group-title' }, `전체 배속 (원본 대비 · 지금 ×${cur})`),
    h('div', { class: 'row' }, h('label', {}, '원본의'), h('div', { class: 'inline' }, input, '배',
      h('button', { class: 'btn', onclick: () => dispatch([{ op: 'retime', speed: Number(input.value) }]) }, '적용'),
      h('button', { class: 'btn', onclick: () => dispatch([{ op: 'retime', speed: 1 }]) }, '원본 속도로'))),
    h('div', { class: 'muted' }, hint, ' · 영상과 자막·이미지·전환을 같은 비율로 맞춰 싱크를 유지합니다. 효과음은 제 속도로 위치만 옮깁니다.'));
}

export function openCanvasModal() {
  const cv = store.project.canvas;
  const root = document.getElementById('modalRoot');
  const w = h('input', { type: 'number', value: cv.width, step: 2 });
  const hh = h('input', { type: 'number', value: cv.height, step: 2 });
  const fps = h('select', { class: 'input' }, [24, 25, 30, 50, 60].map(f => h('option', { value: f, selected: f === cv.fps }, `${f} fps`)));
  const bg = h('input', { type: 'color', value: cv.background });
  const close = () => root.replaceChildren();
  root.replaceChildren(h('div', { class: 'modal-back', onclick: e => e.target === e.currentTarget && close() },
    h('div', { class: 'modal' },
      h('h3', {}, '프로젝트 설정'),
      h('div', { class: 'row' }, h('label', {}, '비율'), h('div', { class: 'swatches' }, RATIOS.map(r => h('button', { class: 'chip', onclick: () => { w.value = r.w; hh.value = r.h; } }, r.label)))),
      h('div', { class: 'row' }, h('label', {}, '해상도'), h('div', { class: 'inline' }, w, '×', hh)),
      h('div', { class: 'row' }, h('label', {}, '프레임 레이트'), fps),
      h('div', { class: 'row' }, h('label', {}, '배경색'), bg),
      h('div', { class: 'foot' },
        h('button', { class: 'btn', onclick: close }, '취소'),
        h('button', { class: 'btn primary', onclick: () => dispatch([{ op: 'setCanvas', width: Number(w.value), height: Number(hh.value), fps: Number(fps.value), background: bg.value }]).then(close) }, '적용')))));
}

// ---------- 클립 종류별 속성 탭 ----------
const EFFECT_OPTIONS = Object.entries(TRANSITION_EFFECTS).map(([value, e]) => ({ value, label: e.label }));
const fadeGroup = clip => group('전환 (시작 · 끝)',
  control(clip, { kind: 'select', label: '시작 효과', path: 'inEffect', def: 'fade', options: EFFECT_OPTIONS }),
  control(clip, { kind: 'slider', label: '시작 길이', path: 'fadeIn', def: 0, min: 0, max: 3, step: 0.1 }),
  control(clip, { kind: 'select', label: '끝 효과', path: 'outEffect', def: 'fade', options: EFFECT_OPTIONS }),
  control(clip, { kind: 'slider', label: '끝 길이', path: 'fadeOut', def: 0, min: 0, max: 3, step: 0.1 }),
  h('div', { class: 'muted' }, '길이가 0이면 전환 없음. 소리는 효과 종류와 상관없이 같은 길이로 페이드됩니다.'),
  clip.inEffect === 'move' && clip.type !== 'text' ? moveFromControls(clip) : null,
  clip.inEffect === 'burst' && clip.type !== 'text' ? h('div', {},
    h('div', { class: 'group-title' }, '흩뿌리기'),
    control(clip, { kind: 'slider', label: '개수', path: 'burst.count', def: 9, min: 1, max: 30, reset: 9 }),
    control(clip, { kind: 'slider', label: '퍼지는 거리', path: 'burst.radius', def: 0.2, min: 0, max: 60, scale: 100, reset: 0.2 }),
    control(clip, { kind: 'slider', label: '배치 모양', path: 'burst.seed', def: 1, min: 1, max: 50, reset: 1 }),
    h('div', { class: 'muted' }, '클립 위치(중심)에서 복제본이 사방으로 날아갑니다. 시작 길이 = 날아가는 시간. 사라지게 하려면 끝 효과를 페이드로.')) : null);

// 이동(move) 시작 위치: 클립이 '시작 길이' 동안 여기서 현재 위치로 옮겨 온다
const moveFromControls = clip => h('div', {},
  h('div', { class: 'group-title' }, '이동 시작 위치'),
  control(clip, { kind: 'slider', label: '가로 (X)', path: 'transformFrom.x', def: clip.transform?.x ?? 0.5, min: -50, max: 150, scale: 100 }),
  control(clip, { kind: 'slider', label: '세로 (Y)', path: 'transformFrom.y', def: clip.transform?.y ?? 0.5, min: -50, max: 150, scale: 100 }),
  control(clip, { kind: 'slider', label: '크기', path: 'transformFrom.scale', def: clip.transform?.scale ?? 1, min: 5, max: 400, scale: 100 }),
  h('button', { class: 'btn', onclick: () => applyPatch(clip, { transformFrom: { ...clip.transform } }) }, '현재 위치를 시작 위치로'),
  h('div', { class: 'muted' }, '시작 위치를 정한 뒤 클립을 끝 위치로 옮기면, 재생할 때 시작→끝으로 움직입니다.'));

// 배속: 선택한 같은 종류 클립 모두에 적용 (이미지가 섞여 있으면 이미지는 배속이 없으므로 안내만)
// 같은 소재에서 나온 클립(줌·컷으로 나눈 조각 등)에 이 클립의 값을 그대로 — 일부 조각만 처리된 상태를 만들지 않는다.
// 원본 소재 단위로 거는 보정(얼룩 지우기·피부 보정 …)은 전부 이 버튼을 쓴다
const sameSourceBtn = (clip, key) => h('button', {
  class: 'btn',
  onclick: () => dispatch([{ op: 'update', ids: store.project.tracks.flatMap(t => t.clips).filter(c => c.mediaId === clip.mediaId).map(c => c.id), set: { [key]: clip[key] } }]),
}, '같은 소재 클립 모두에 적용');

// 소리 (영상 클립의 소리·오디오 클립 공용): 볼륨·음소거·잡음 제거(shared/denoise.mjs)
const audioGroup = clip => group('오디오',
  control(clip, { kind: 'slider', label: '볼륨', path: 'volume', def: 1, min: 0, max: 400, scale: 100, reset: 1, kf: true }),
  control(clip, { kind: 'toggle', label: '음소거', path: 'muted', def: false }),
  control(clip, { kind: 'slider', label: '잡음 제거', path: 'denoise', def: 0, min: 0, max: 100, scale: 100, reset: 0 }),
  clip.denoise > 0 ? sameSourceBtn(clip, 'denoise') : null,
  control(clip, { kind: 'slider', label: '울림 제거', path: 'dereverb', def: 0, min: 0, max: 100, scale: 100, reset: 0 }),
  clip.dereverb > 0 ? sameSourceBtn(clip, 'dereverb') : null,
  control(clip, { kind: 'slider', label: '음정 (반음)', path: 'pitch', def: 0, min: -PITCH_MAX, max: PITCH_MAX, step: 0.5, reset: 0 }),
  clip.pitch ? sameSourceBtn(clip, 'pitch') : null,
  h('div', { class: 'muted' }, '잡음 제거: 바람·팬·웅웅거림을 줄이고 말소리는 둡니다. 90%가 자연스럽습니다(원본 10%를 남겨 말끝이 안 끊김). 처음 재생할 때 처리한 소리를 만드느라 잠깐 걸립니다. 울림 제거: 강의실처럼 울리는 소리에서 목소리만 남깁니다(90% 권장, 잡음도 같이 빠짐). 음정: 말 빠르기는 그대로 두고 목소리 높이만 바꿉니다.'));

// 피부 보정 (shared/skin.mjs): 피부색 부분만 밝기 잔결을 매끈하게
const skinGroup = clip => group('피부 보정',
  control(clip, { kind: 'slider', label: '세기', path: 'skin', def: 0, min: 0, max: 100, scale: 100, reset: 0 }),
  clip.skin > 0 ? sameSourceBtn(clip, 'skin') : null,
  control(clip, { kind: 'slider', label: '톤 밝게', path: 'skinTone', def: 0, min: 0, max: 100, scale: 100, reset: 0 }),
  clip.skinTone > 0 ? sameSourceBtn(clip, 'skinTone') : null,
  h('div', { class: 'muted' }, '피부색 부분(얼굴·목·손)만 잡티·모공 결을 지웁니다. 톤 밝게는 같은 부분만 환하게 하고 배경색은 그대로 둡니다. 둘 다 50% 안팎이 자연스럽습니다. 내보내기 시간이 이 클립 길이만큼 조금 늘어납니다.'));

// 얼룩 지우기 (shared/cleanup.mjs): 원본 화면 비율(%) 칸 → 칸 가장자리 색으로 안쪽을 메운다. 확대·이동해도 같이 움직인다
const cleanupGroup = clip => {
  const rects = clip.cleanup || [];
  const set = list => applyPatch(clip, { cleanup: list });
  const pct = v => Math.round(v * 1000) / 10;
  const field = (i, k) => {
    const inp = h('input', { type: 'number', step: 0.1, min: 0, max: 100, value: pct(rects[i][k]), style: { width: '58px' } });
    inp.onchange = () => set(rects.map((r, j) => (j === i ? { ...r, [k]: Number(inp.value) / 100 } : r)));
    return inp;
  };
  return group(`얼룩 지우기${rects.length ? ` (${rects.length}칸)` : ''}`,
    ...rects.map((r, i) => h('div', { class: 'row' }, h('label', {}, `칸 ${i + 1}`),
      h('div', { class: 'inline', style: { flexWrap: 'wrap', gap: '4px' } }, 'x', field(i, 'x'), 'y', field(i, 'y'), 'w', field(i, 'w'), 'h', field(i, 'h'),
        h('button', { class: 'btn small danger', onclick: () => set(rects.filter((_, j) => j !== i)) }, '✕')))),
    h('div', { class: 'inline', style: { flexWrap: 'wrap' } },
      h('button', { class: 'btn', onclick: () => set([...rects, { x: 0.45, y: 0.45, w: 0.1, h: 0.05 }]) }, '+ 칸 추가'),
      rects.length ? sameSourceBtn(clip, 'cleanup') : null),
    h('div', { class: 'muted' }, '원본 화면 기준 %(x·y = 왼쪽 위). 칸 가장자리 1px의 색으로 안쪽을 메우므로 가장자리는 깨끗한 벽이어야 합니다. 얼룩 덩어리마다 작은 칸이 넓은 칸 하나보다 깨끗합니다.'));
};

const speedGroup = clip => group('속도',
  targetsFor(clip).every(c => c.type === 'video' || c.type === 'audio')
    ? control(clip, { kind: 'slider', label: '배속', path: 'speed', def: 1, min: 0.25, max: 4, step: 0.05, reset: 1 })
    : h('div', { class: 'muted' }, '이미지가 함께 선택되어 있어 배속을 바꿀 수 없습니다. 영상만 선택하세요.'),
  h('div', { class: 'muted' }, '시작점은 그대로, 길이가 배속만큼 바뀝니다. 소리는 음정을 유지합니다. 영상 전체를 자막과 함께 빠르게 하려면 선택 해제 후 ‘전체 배속’을 쓰세요.'));

// 박스로 만들기: 선택한 텍스트 전부에 한 번에 적용 (글자색·박스·그림자를 같이 바꾼다). 세부 조절은 '배경' 탭
const boxGroup = clip => group('박스로 만들기',
  h('div', { class: 'swatches' }, BOX_STYLES.map(b => h('button', { class: 'swatch', style: b.swatch, onclick: () => applyPatch(clip, { style: b.style }) }, b.label))),
  h('div', { class: 'muted' }, '여백·모서리·색은 ‘배경’ 탭에서 조절합니다.'));

const BG_PRESETS = [
  { label: '없음', set: { bg: { enabled: false } }, style: { background: 'transparent', color: '#ccc' } },
  { label: '검정 반투명', set: { color: '#ffffff', bg: { enabled: true, color: '#000000', opacity: 0.65 } }, style: { background: '#000000a6', color: '#fff' } },
  { label: '흰색', set: { color: '#111111', bg: { enabled: true, color: '#ffffff', opacity: 1 } }, style: { background: '#fff', color: '#111' } },
  { label: '노랑', set: { color: '#111111', bg: { enabled: true, color: '#ffd23f', opacity: 1 } }, style: { background: '#ffd23f', color: '#111' } },
  { label: '빨강', set: { color: '#ffffff', bg: { enabled: true, color: '#e3263b', opacity: 1 } }, style: { background: '#e3263b', color: '#fff' } },
  { label: '민트', set: { color: '#062b2c', bg: { enabled: true, color: '#1fd1d6', opacity: 1 } }, style: { background: '#1fd1d6', color: '#062b2c' } },
];

const INSPECTOR_TABS = {
  text: [
    { id: 'text', label: '텍스트', render: clip => [
      group('내용', control(clip, { kind: 'textarea', path: 'text', def: '', id: 'textContent' })),
      group('글꼴',
        control(clip, { kind: 'select', label: '글꼴', path: 'style.font', def: 'Pretendard', options: FONTS.map(f => ({ value: f, label: FONT_LABELS[f] || f })) }),
        control(clip, { kind: 'slider', label: '크기', path: 'style.size', def: 72, min: 8, max: 300 }),
        control(clip, { kind: 'color', label: '색상', path: 'style.color', def: '#ffffff' }),
        control(clip, { kind: 'toggle', label: '굵게', path: 'style.bold', def: true }),
        control(clip, { kind: 'select', label: '굵기', path: 'style.weight', def: null, options: [{ value: '', label: '기본(굵게 설정 따름)' }, ...[400, 500, 600, 700, 800, 900].map(w => ({ value: w, label: String(w) }))] }),
        control(clip, { kind: 'toggle', label: '기울임', path: 'style.italic', def: false }),
        control(clip, { kind: 'seg', label: '정렬', path: 'style.align', def: 'center', options: [{ value: 'left', label: '왼쪽' }, { value: 'center', label: '가운데' }, { value: 'right', label: '오른쪽' }] }),
        control(clip, { kind: 'slider', label: '자간', path: 'style.letterSpacing', def: 0, min: -10, max: 40 }),
        control(clip, { kind: 'slider', label: '줄 간격', path: 'style.lineHeight', def: 1.25, min: 0.8, max: 2.5, step: 0.05, reset: 1.25 }),
        control(clip, { kind: 'slider', label: '회전', path: 'style.rotate', def: 0, min: -45, max: 45 })),
      group('인물 뒤로',
        control(clip, { kind: 'toggle', label: '사람 뒤에 두기', path: 'behind', def: false }),
        h('div', { class: 'muted' }, '글씨를 사람과 배경 벽 사이로 보냅니다(사람이 글씨 앞에 섬). 맥 인물 인식으로 사람만 오려 덮으며, 처음 켜면 마스크를 만드느라 몇 초 걸립니다.')),
      boxGroup(clip),
      group('테두리 · 그림자',
        control(clip, { kind: 'slider', label: '테두리', path: 'style.strokeWidth', def: 0, min: 0, max: 20 }),
        control(clip, { kind: 'color', label: '테두리 색', path: 'style.strokeColor', def: '#000000' }),
        control(clip, { kind: 'toggle', label: '그림자', path: 'style.shadow', def: false }),
        ...(textStyle(clip).shadow ? [
          control(clip, { kind: 'color', label: '그림자 색', path: 'style.shadowColor', def: '#000000' }),
          control(clip, { kind: 'slider', label: '진하기', path: 'style.shadowOpacity', def: 0.65, min: 0, max: 100, scale: 100, reset: 0.65 }),
          control(clip, { kind: 'slider', label: '번짐', path: 'style.shadowBlur', def: 12, min: 0, max: 60, reset: 12 }),
          control(clip, { kind: 'slider', label: '거리 X', path: 'style.shadowX', def: 0, min: -30, max: 30, reset: 0 }),
          control(clip, { kind: 'slider', label: '거리 Y', path: 'style.shadowY', def: 4, min: -30, max: 30, reset: 4 }),
        ] : [])),
      group('위치',
        control(clip, { kind: 'slider', label: '가로 (X)', path: 'style.x', def: 0.5, min: 0, max: 100, scale: 100, reset: 0.5, kf: true }),
        control(clip, { kind: 'slider', label: '세로 (Y)', path: 'style.y', def: 0.82, min: 0, max: 100, scale: 100, reset: 0.5, kf: true }),
        control(clip, { kind: 'slider', label: '배율', path: 'scale', def: 1, min: 5, max: 400, scale: 100, reset: 1, kf: true }),
        control(clip, { kind: 'slider', label: '불투명도', path: 'opacity', def: 1, min: 0, max: 100, scale: 100, reset: 1, kf: true }),
        control(clip, { kind: 'seg', label: 'Y 기준', path: 'style.valign', def: 'middle', options: [{ value: 'top', label: '윗변' }, { value: 'middle', label: '가운데' }, { value: 'bottom', label: '아랫변' }] }),
        h('div', { class: 'muted' }, '‘윗변’이면 줄 수가 달라도 첫 줄 위치가 고정됩니다 (얼굴 밑 자막에 적합).')),
    ] },
    { id: 'bg', label: '배경', render: clip => {
      const s = textStyle(clip);
      return [
        boxGroup(clip),
        group('빠른 배경 (줄마다)', h('div', { class: 'swatches' }, BG_PRESETS.map(b => h('button', { class: 'swatch', style: b.style, onclick: () => applyPatch(clip, { style: b.set }) }, b.label)))),
        group('텍스트 배경',
          control(clip, { kind: 'toggle', label: '배경 사용', path: 'style.bg.enabled', def: false }),
          control(clip, { kind: 'seg', label: '모양', path: 'style.bg.mode', def: 'line', options: [{ value: 'line', label: '줄마다' }, { value: 'box', label: '하나의 박스' }] }),
          control(clip, { kind: 'color', label: '배경 색', path: 'style.bg.color', def: '#000000' }),
          control(clip, { kind: 'slider', label: '불투명도', path: 'style.bg.opacity', def: 0.7, min: 0, max: 100, scale: 100, reset: 0.7 }),
          control(clip, { kind: 'slider', label: '여백', path: 'style.bg.padding', def: 20, min: 0, max: 80 }),
          control(clip, { kind: 'slider', label: '모서리', path: 'style.bg.radius', def: 12, min: 0, max: 60 }),
          control(clip, { kind: 'slider', label: '테두리', path: 'style.bg.borderWidth', def: 0, min: 0, max: 12, step: 0.5 }),
          control(clip, { kind: 'color', label: '테두리 색', path: 'style.bg.borderColor', def: '#000000' }),
          s.bg.enabled ? null : h('div', { class: 'muted' }, '‘배경 사용’을 켜거나 빠른 배경을 누르면 글자 뒤에 배경이 깔립니다.')),
      ];
    } },
    { id: 'anim', label: '애니메이션', render: clip => [fadeGroup(clip)] },
  ],
  video: [
    { id: 'basic', label: '기본', render: clip => {
      const m = findMedia(store.project, clip.mediaId);
      return [
        group('변형',
          control(clip, { kind: 'slider', label: '크기', path: 'transform.scale', def: 1, min: 5, max: 400, scale: 100, reset: 1, kf: true }),
          control(clip, { kind: 'slider', label: '가로 (X)', path: 'transform.x', def: 0.5, min: -50, max: 150, scale: 100, reset: 0.5, kf: true }),
          control(clip, { kind: 'slider', label: '세로 (Y)', path: 'transform.y', def: 0.5, min: -50, max: 150, scale: 100, reset: 0.5, kf: true }),
          control(clip, { kind: 'slider', label: '각도', path: 'rotation', def: 0, min: -180, max: 180, reset: 0, kf: true }),
          control(clip, { kind: 'slider', label: '불투명도', path: 'opacity', def: 1, min: 0, max: 100, scale: 100, reset: 1, kf: true }),
          h('div', { class: 'muted' }, '◆ = 재생헤드 위치에 키프레임. 키프레임이 있는 항목은 슬라이더를 움직이면 그 시각의 점이 바뀝니다.')),
        group('뒤 흐리게',
          control(clip, { kind: 'slider', label: '흐림', path: 'backdrop', def: 0, min: 0, max: 60, reset: 0 }),
          h('div', { class: 'muted' }, '이 클립이 보이는 동안 아래 화면 전체를 흐립니다. 검정 반투명 이미지에 걸면 큰 글씨만 또렷이 보이게 할 수 있습니다.')),
        group('모서리',
          control(clip, { kind: 'slider', label: '둥글기', path: 'radius', def: 0, min: 0, max: 50, scale: 100, reset: 0 }),
          h('div', { class: 'muted' }, '짧은 변 대비 %. 22% 정도면 앱 아이콘 모양, 50%면 원.')),
        group('회전',
          control(clip, { kind: 'slider', label: '바퀴/초', path: 'spin', def: 0, min: -3, max: 3, step: 0.1, reset: 0 }),
          h('div', { class: 'muted' }, '0이면 멈춤. 1이면 1초에 한 바퀴(시계 방향), 음수면 반대로. 로고가 빙글빙글 도는 연출에 씁니다.')),
        clip.type === 'video' ? speedGroup(clip) : null,
        clip.type === 'video' ? cleanupGroup(clip) : null,
        clip.type === 'video' ? skinGroup(clip) : null,
        group('뒤 채우기',
          h('div', { class: 'inline', style: { flexWrap: 'wrap', gap: '6px' } },
            ...[['#ffffff', '흰색'], ['#000000', '검정'], [null, '없음']].map(([v, label]) =>
              h('button', { class: 'btn' + ((clip.fill || null) === v ? ' primary' : ''), onclick: () => applyPatch(clip, { fill: v }) }, label))),
          h('div', { class: 'muted' }, '이 클립이 화면을 다 못 덮을 때(화면 녹화 양옆 등) 보이는 동안 뒤에 단색을 깔아 아래 영상이 비치지 않게 합니다.')),
        group('인물 뒤로',
          control(clip, { kind: 'toggle', label: '사람 뒤 배경으로', path: 'behind', def: false }),
          h('div', { class: 'muted' }, '이 영상·그림을 아래 화면의 사람 뒤에 깝니다(사람만 앞에 남는 가상 배경). 맥 인물 인식으로 사람을 오려 덮으며, 처음 켜면 마스크를 만드느라 몇 초 걸립니다.')),
        clip.type === 'video' && m?.hasAudio ? audioGroup(clip) : null,
        group('정보', h('div', { class: 'muted', style: { lineHeight: 1.7 } },
          `${m?.name} · ${m?.width}×${m?.height}${m?.fps ? ` · ${m.fps}fps` : ''}`, h('br'),
          clip.type === 'video' ? `원본 구간 ${clip.in.toFixed(2)}s → ${clip.out.toFixed(2)}s${clipSpeed(clip) !== 1 ? ` · ${clipSpeed(clip)}배속` : ''}` : '이미지')),
      ];
    } },
    { id: 'color', label: '조정', render: clip => colorControls(clip) },
    { id: 'filter', label: '필터', render: clip => [group('필터',
      control(clip, { kind: 'select', label: '프리셋', path: 'filter', def: 'none', options: [...Object.entries(PRESETS).map(([value, p]) => ({ value, label: p.label })), { value: 'custom', label: '사용자 보정' }] }),
      h('div', { class: 'muted' }, '프리셋을 고르면 ‘조정’ 값이 그 프리셋으로 바뀝니다. 썸네일로 고르려면 왼쪽 ‘필터’ 탭을 쓰세요.'))] },
    { id: 'anim', label: '애니메이션', render: clip => [fadeGroup(clip)] },
  ],
  audio: [
    { id: 'basic', label: '기본', render: clip => [
      audioGroup(clip),
      speedGroup(clip),
      fadeGroup(clip),
    ] },
  ],
};

let timeQueued = false;
subscribe(kind => {
  if (kind === 'focus-text') {
    if (store.ui.rightTab !== 'props') setUI({ rightTab: 'props' });
    setUI({ inspectorTab: { ...store.ui.inspectorTab, text: 'text' } });
    setTimeout(() => { const ta = document.getElementById('textContent'); ta?.focus(); ta?.select(); }, 30);
    return;
  }
  // 재생헤드가 움직이면 키프레임 값·◆ 상태가 바뀐다 (재생 중에는 그리지 않음)
  if (kind === 'time' && !store.playing && !timeQueued && selectedClips().length && !document.activeElement?.matches?.('input, textarea, select')) {
    timeQueued = true; requestAnimationFrame(() => { timeQueued = false; render(); });
  }
  if (['project', 'selection', 'ui', 'agent', 'activity'].includes(kind)) {
    // 텍스트 입력 중 서버 갱신으로 커서가 날아가지 않게: 입력 중이면 다시 그리지 않는다
    if (kind === 'project' && document.activeElement?.tagName === 'TEXTAREA' && contentEl.contains(document.activeElement)) return;
    render();
  }
});
