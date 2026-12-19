// 칸 크기 조절 — 세 구분선(좌|재생기, 재생기|우, 작업영역|타임라인)이 모두 이 makeSplitter 하나를 거친다.
// 크기는 #app 의 CSS 변수로 적용하고, 브라우저에 저장해 새로고침 후에도 유지한다.
const app = document.getElementById('app');
const ws = document.querySelector('.workspace');
const KEY = 'somocut.layout.v1';
const MIN = { left: 260, right: 260, preview: 240, top: 220, timeline: 120 };
const TOPBAR = 40, SPLIT = 6;

let sizes = {};
try { sizes = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(sizes)); } catch {} };

// 각 구분선의 규칙: 포인터 위치 → 크기(px), 허용 범위
const RULES = {
  left: {
    axis: 'x', cssVar: '--left-w',
    size: e => e.clientX - ws.getBoundingClientRect().left,
    max: () => ws.clientWidth - currentPx('right') - MIN.preview - SPLIT * 2, min: () => MIN.left,
  },
  right: {
    axis: 'x', cssVar: '--right-w',
    size: e => ws.getBoundingClientRect().right - e.clientX,
    max: () => ws.clientWidth - currentPx('left') - MIN.preview - SPLIT * 2, min: () => MIN.right,
  },
  top: {
    axis: 'y', cssVar: '--top-h',
    size: e => e.clientY - app.getBoundingClientRect().top - TOPBAR,
    max: () => app.clientHeight - TOPBAR - SPLIT - MIN.timeline - 6, min: () => MIN.top,
  },
};
const panelOf = { left: '.left-panel', right: '.right-panel' };
function currentPx(name) {
  if (name === 'top') return ws.getBoundingClientRect().height;
  return document.querySelector(panelOf[name]).getBoundingClientRect().width;
}
function apply(name, px) {
  const r = RULES[name];
  const v = Math.round(Math.max(r.min(), Math.min(r.max(), px)));
  app.style.setProperty(r.cssVar, `${v}px`);
  sizes[name] = v;
  return v;
}

function makeSplitter(el) {
  const name = el.dataset.split, r = RULES[name];
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch {}
    el.classList.add('dragging');
    document.body.classList.add('resizing', r.axis === 'x' ? 'col' : 'row');
    const move = ev => apply(name, r.size(ev));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.classList.remove('dragging');
      document.body.classList.remove('resizing', 'col', 'row');
      save();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  });
  el.addEventListener('dblclick', () => { // 기본값으로
    app.style.removeProperty(r.cssVar);
    delete sizes[name];
    save();
  });
}

document.querySelectorAll('.splitter[data-split]').forEach(makeSplitter);
// 저장된 크기 복원 (창 크기가 바뀌었으면 허용 범위 안으로)
const restore = () => { for (const name of Object.keys(RULES)) if (sizes[name] != null) apply(name, sizes[name]); };
restore();
let t;
window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(restore, 100); });
