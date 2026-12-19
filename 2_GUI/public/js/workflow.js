// 제작 순서 표시줄 — 일곱 단계 중 지금 어디인지, 다음으로 가려면 무엇이 남았는지. 판정은 서버·에이전트와 같은 shared/workflow.mjs.
import { store, h, subscribe } from './store.js';
import { STAGES, stageIndex, stageChecks } from '/shared/workflow.mjs';

const root = document.getElementById('stepper');
let openId = null;

function renderHint() {
  const stage = document.getElementById('stage');
  let el = document.getElementById('stageHint');
  const empty = store.project && !store.project.media.length && !store.project.tracks.some(t => t.clips.length);
  if (!empty) return el?.remove();
  if (!el) {
    el = h('div', { id: 'stageHint', class: 'stage-hint' },
      h('div', { class: 'hint-title' }, '촬영본을 여기로 끌어다 놓으세요'),
      h('div', { class: 'hint-sub' }, '그다음 Claude Code에 "이 영상 만들어 줘"라고 말하면 처음부터 끝까지 만들어 드립니다.'));
    stage.append(el);
  }
}

function render() {
  renderHint();
  const p = store.project, wf = store.workflow;
  if (!p || !wf) return root.replaceChildren();
  const cur = Math.max(0, stageIndex(wf.stage));
  const chip = (s, i) => {
    const state = i < cur ? 'done' : i === cur ? 'current' : 'todo';
    return h('button', { class: `step ${state} ${openId === s.id ? 'open' : ''}`, title: s.help, onclick: e => { e.stopPropagation(); openId = openId === s.id ? null : s.id; render(); } },
      h('span', { class: 'step-n' }, i < cur ? '✓' : String(s.n)), h('span', { class: 'step-label' }, s.label));
  };
  const items = [];
  STAGES.forEach((s, i) => { if (i) items.push(h('span', { class: `step-line ${i <= cur ? 'done' : ''}` })); items.push(chip(s, i)); });
  const left = stageChecks(wf.stage, p, wf).filter(c => c.must && !c.ok).length;
  const pop = openId ? (() => {
    const s = STAGES.find(x => x.id === openId), checks = stageChecks(s.id, p, wf);
    return h('div', { class: 'step-pop', onclick: e => e.stopPropagation() },
      h('div', { class: 'pop-title' }, `${s.n}. ${s.label}`), h('div', { class: 'pop-help' }, s.help),
      checks.map(c => h('div', { class: `pop-check ${c.ok ? 'ok' : c.must ? 'no' : 'warn'}` }, h('span', {}, c.ok ? '✓' : c.must ? '○' : '△'), h('span', {}, c.text))));
  })() : null;
  root.replaceChildren(h('div', { class: 'steps' }, items), h('div', { class: 'step-status' }, cur === STAGES.length - 1 && !left ? '완성본이 나왔습니다' : left ? `${STAGES[cur].label}: 확인 ${left}개 남음` : `${STAGES[cur].label}: 다음 단계로 갈 수 있음`), ...(pop ? [pop] : []));
}
document.addEventListener('click', () => { if (openId) { openId = null; render(); } });
subscribe(kind => { if (kind === 'project' || kind === 'workflow') render(); });
