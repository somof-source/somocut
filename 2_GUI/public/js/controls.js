// 속성 컨트롤 팩토리 — 모든 속성 UI가 이 통로를 거친다.
// 입력 중: override(미리보기만) → 확정 시: update op 로 선택된 같은 종류 클립 전체에 적용.
import { store, h, getPath, patchFor, override, clearOverride, dispatch, effective, selectedClips, setPlayhead } from './store.js';
import { clipDuration } from '/shared/ops.mjs';
import { KF_PROPS, KF_EPS, hasKf, kfList, kfValue, setKeyframe, removeKeyframe } from '/shared/keyframes.mjs';

// 키프레임: 속성에 점이 하나라도 있으면 슬라이더는 '재생헤드 위치의 점'을 바꾼다 (없으면 클립 고정값)
const localT = c => Math.round((store.playhead - c.start) * 1000) / 1000;
const inClip = c => { const L = store.playhead - c.start; return L >= -1e-6 && L <= clipDuration(c) + 1e-6; };
const canKf = (c, prop) => (KF_PROPS[c.type] || []).includes(prop);
const kfSet = (c, prop, list) => ({ keyframes: { ...(c.keyframes || {}), [prop]: list } });

// 대상: 현재 선택 중 type 이 같은 클립들 (같은 맥락에서는 전부 적용 — 일부만 바뀌는 상태를 만들지 않는다)
export function targetsFor(clip) {
  const kind = c => (c.type === 'image' ? 'video' : c.type);
  const same = selectedClips().map(f => f.clip).filter(c => kind(c) === kind(clip));
  return same.length ? same : [clip];
}

function bind(clip, path, def, kf) {
  const targets = targetsFor(clip);
  const ids = targets.map(c => c.id);
  if (kf && hasKf(effective(clip), path)) {
    const kt = targets.filter(c => inClip(c) && canKf(c, path)), kids = kt.map(c => c.id);
    const patch = (c, v) => kfSet(c, path, setKeyframe(kfList(c, path), localT(c), v));
    return {
      value: kfValue(effective(clip), path, store.playhead - clip.start),
      preview: v => kt.forEach(c => override(c.id, patch(effective(c), v))),
      commit: v => dispatch(kt.map(c => ({ op: 'update', id: c.id, set: patch(c, v) }))).finally(() => clearOverride(kids)),
    };
  }
  return {
    value: getPath(effective(clip), path, def),
    preview: v => ids.forEach(id => override(id, patchFor(path, v))),
    commit: v => dispatch([{ op: 'update', ids, set: patchFor(path, v) }]).finally(() => clearOverride(ids)),
  };
}

// ◀ ◆ ▶ — 이전 점으로 / 이 시각에 점 넣기·빼기 / 다음 점으로
function kfButtons(clip, prop, current) {
  const c = effective(clip), ks = kfList(c, prop), L = store.playhead - c.start;
  const here = ks.find(k => Math.abs(k.t - L) <= KF_EPS), ok = inClip(c);
  const targets = targetsFor(clip).filter(x => inClip(x) && canKf(x, prop));
  const toggle = () => dispatch(targets.map(x => {
    const list = kfList(x, prop), Lx = localT(x);
    const has = list.some(k => Math.abs(k.t - Lx) <= KF_EPS);
    return { op: 'update', id: x.id, set: kfSet(x, prop, has ? removeKeyframe(list, Lx) : setKeyframe(list, Lx, kfValue(x, prop, Lx) ?? current)) };
  }));
  const prev = [...ks].reverse().find(k => k.t < L - KF_EPS), next = ks.find(k => k.t > L + KF_EPS);
  return h('div', { class: 'kf' },
    h('button', { class: 'kf-nav', title: '이전 키프레임', disabled: !prev, onclick: () => setPlayhead(c.start + prev.t) }, '◀'),
    h('button', { class: `kf-dot ${here ? 'on' : ks.length ? 'has' : ''}`, disabled: !ok, title: !ok ? '재생헤드를 이 클립 위에 두세요' : here ? '이 시각의 키프레임 지우기' : '이 시각에 키프레임 넣기', onclick: toggle }, '◆'),
    h('button', { class: 'kf-nav', title: '다음 키프레임', disabled: !next, onclick: () => setPlayhead(c.start + next.t) }, '▶'));
}

export function control(clip, spec) {
  const kf = spec.kf && canKf(clip, spec.path) ? spec.path : null;
  const b = bind(clip, spec.path, spec.def, kf);
  const row = (input) => h('div', { class: `row ${kf ? 'has-kf' : ''}` }, h('label', {}, spec.label), input, kf ? kfButtons(clip, kf, b.value) : null);
  switch (spec.kind) {
    case 'slider': {
      const scale = spec.scale || 1; // 표시값 = 실제값 × scale
      const range = h('input', { type: 'range', min: spec.min, max: spec.max, step: spec.step || 1, value: b.value * scale });
      const num = h('input', { type: 'number', min: spec.min, max: spec.max, step: spec.step || 1, value: round(b.value * scale) });
      const val = () => Number(range.value) / scale;
      range.oninput = () => { num.value = round(Number(range.value)); b.preview(val()); };
      range.onchange = () => b.commit(val());
      range.ondblclick = () => { range.value = (spec.reset ?? 0) * scale; num.value = range.value; b.commit(spec.reset ?? 0); };
      num.onchange = () => { range.value = num.value; b.commit(val()); };
      return row(h('div', { class: 'slider' }, range, num));
    }
    case 'color': {
      const input = h('input', { type: 'color', value: b.value });
      input.oninput = () => b.preview(input.value);
      input.onchange = () => b.commit(input.value);
      return row(h('div', { class: 'inline' }, input, h('span', { class: 'muted' }, b.value)));
    }
    case 'toggle': {
      const t = h('button', { class: `toggle ${b.value ? 'on' : ''}`, onclick: () => b.commit(!b.value) });
      return row(t);
    }
    case 'select': {
      const s = h('select', { class: 'input' }, spec.options.map(o => h('option', { value: o.value ?? o, selected: (o.value ?? o) === b.value }, o.label ?? o)));
      s.onchange = () => b.commit(s.value);
      return row(s);
    }
    case 'seg': {
      return row(h('div', { class: 'seg' }, spec.options.map(o => h('button', { class: o.value === b.value ? 'active' : '', onclick: () => b.commit(o.value) }, o.label))));
    }
    case 'textarea': {
      const ta = h('textarea', { rows: 3, id: spec.id }, b.value);
      ta.oninput = () => b.preview(ta.value);
      ta.onchange = () => b.commit(ta.value);
      ta.onkeydown = e => e.stopPropagation();
      return h('div', { class: 'row', style: { gridTemplateColumns: '1fr' } }, ta);
    }
    default: throw new Error('unknown control ' + spec.kind);
  }
}
const round = v => Math.round(v * 100) / 100;

export function group(title, ...children) {
  return h('div', { class: 'group' }, h('div', { class: 'group-title' }, ...[].concat(title)), ...children);
}

// 여러 속성을 한 번에 바꾸는 버튼 (배경 프리셋 등)도 같은 대상 규칙을 쓴다
export function applyPatch(clip, set) {
  const ids = targetsFor(clip).map(c => c.id);
  return dispatch([{ op: 'update', ids, set }]);
}
