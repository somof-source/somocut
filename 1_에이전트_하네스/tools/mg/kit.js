// 모션그래픽 공용 도구 — 시간 t(초)를 받아 장면을 그리는 결정적 애니메이션.
// 페이지는 MG.scene(t => {...}) 만 등록하면 된다. html2video 가 프레임마다 window.renderAt(t) 를 부른다.
// 큐(말 타이밍): 주소 #해시의 JSON → MG.cue('n10') 처럼 읽는다. 브라우저로 직접 열면 MG.play() 로 실시간 미리보기.
(function () {
  const clamp01 = x => Math.max(0, Math.min(1, x));
  const ease = {
    out: t => 1 - Math.pow(1 - t, 3),
    inOut: t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    back: t => { const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); },
    in: t => t * t * t,
  };
  let cues = {};
  try { cues = JSON.parse(decodeURIComponent(location.hash.slice(1) || '{}')); } catch {}
  const MG = {
    ease, clamp01,
    // start 부터 dur 동안 0→1 (이징 적용)
    p: (t, start, dur = 0.5, e = 'out') => ease[e](clamp01((t - start) / dur)),
    lerp: (a, b, k) => a + (b - a) * k,
    cue: (name, fallback) => (cues[name] ?? fallback),
    // 결정적 의사난수 (프레임마다 같은 값)
    rand: seed => { const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); },
    el: (tag, cls, parent, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; (parent || document.getElementById('stage')).append(e); return e; },
    css: (e, o) => { for (const k in o) e.style[k] = o[k]; return e; },
    scene(fn) {
      window.renderAt = t => { fn(t); return true; };
      document.fonts.ready.then(() => fn(0));
    },
    play(dur = 8) { const t0 = performance.now(); const tick = () => { const t = ((performance.now() - t0) / 1000) % dur; window.renderAt(t); requestAnimationFrame(tick); }; tick(); },
  };
  window.MG = MG;
})();
