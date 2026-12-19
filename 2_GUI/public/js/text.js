// 텍스트 그리기 — 미리보기와 내보내기용 PNG가 이 한 함수로 그려진다 (WYSIWYG).
import { textStyle } from '/shared/ops.mjs';
import { BUNDLED_FONTS } from '/shared/fonts.mjs';

export const fontWeight = s => s.weight || (s.bold ? 700 : 400);
// 글꼴 등록 — 표는 shared/fonts.mjs 한 곳. 사용자가 '내 영상/내 글꼴'에 넣은 글꼴은 서버가 읽어 알려 준다 (메뉴 목록, 메뉴 이름, 파일 등록이 모두 여기서 만들어진다).
const userFonts = await fetch('/api/fonts').then(r => r.json()).then(d => d.fonts || []).catch(() => []);
export const FONT_REGISTRY = [
  ...BUNDLED_FONTS.filter(f => f.faces),
  ...userFonts.filter(u => !BUNDLED_FONTS.some(f => f.family === u.family)),
  ...BUNDLED_FONTS.filter(f => !f.faces),
];
const faceUrl = (f, file) => (f.user ? `/userfonts/${file.split('/').map(encodeURIComponent).join('/')}` : `/fonts/${encodeURIComponent(file)}`);
for (const f of FONT_REGISTRY) {
  // 이름에 따옴표를 붙이지 않는다. Chrome 은 받은 글자 그대로 이름으로 삼아, 따옴표가 있으면 어떤 글씨와도 짝이 안 맞는다
  for (const [weight, file, style] of f.faces || []) document.fonts.add(new FontFace(f.family, `url(${faceUrl(f, file)})`, { weight: String(weight), style: style || 'normal', display: 'block' }));
}
export const FONTS = FONT_REGISTRY.map(f => f.family);

// 텍스트 박스 스타일 — '박스로 만들기' 버튼·배경 탭·새 텍스트 템플릿이 모두 이 정의를 쓴다 (같은 이름이면 같은 모양)
// swatch: 버튼 미리보기 색
export const BOX_STYLES = [
  { id: 'white', label: '흰 박스', swatch: { background: '#ffffff', color: '#111111' },
    style: { color: '#111111', shadow: true, shadowColor: '#000000', shadowOpacity: 0.3, shadowBlur: 24, shadowX: 0, shadowY: 8, bg: { enabled: true, color: '#ffffff', opacity: 1, padding: 34, radius: 26, mode: 'box' } } },
  { id: 'black', label: '검정 박스', swatch: { background: '#1c1c1e', color: '#ffffff' },
    style: { color: '#ffffff', shadow: true, shadowColor: '#000000', shadowOpacity: 0.35, shadowBlur: 18, shadowX: 0, shadowY: 6, bg: { enabled: true, color: '#1c1c1e', opacity: 1, padding: 26, radius: 22, mode: 'box' } } },
  { id: 'red', label: '빨강 박스', swatch: { background: '#c8401f', color: '#ffffff' },
    style: { color: '#ffffff', shadow: false, bg: { enabled: true, color: '#c8401f', opacity: 1, padding: 30, radius: 26, mode: 'box' } } },
  { id: 'none', label: '박스 없음', swatch: { background: 'transparent', color: '#ccc' },
    style: { bg: { enabled: false } } },
];
export const boxStyle = id => BOX_STYLES.find(b => b.id === id).style;
export const FONT_LABELS = Object.fromEntries(FONT_REGISTRY.filter(f => f.label).map(f => [f.family, f.label]));

function hexToRgba(hex, a = 1) {
  let h = String(hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// 표시(style.mark = { color?, underline? }): 글자 안 [ ] 로 감싼 부분만 다른 색·밑줄 (one thing 박스의 '고정댓글' 같은 핵심어).
// 표시가 있는 글씨에서만 괄호를 읽는다 — 기본 스타일에 넣지 않아 다른 글씨의 캐시 키·모양은 그대로다.
const markSpans = (s, line) => {
  if (!s.mark) return [{ t: line, m: false }];
  const out = [];
  for (const part of line.split(/(\[[^\]]*\])/)) if (part) out.push(part.startsWith('[') && part.endsWith(']') ? { t: part.slice(1, -1), m: true } : { t: part, m: false });
  return out.length ? out : [{ t: '', m: false }];
};

export function layoutText(ctx, clip, W, H) {
  const s = textStyle(clip);
  const k = Math.min(W, H) / 1080; // 짧은 변 1080 기준 — 가로·세로 캔버스에서 같은 크기로 보이게
  const fontPx = s.size * k;
  ctx.font = `${s.italic ? 'italic ' : ''}${fontWeight(s)} ${fontPx}px "${s.font}", "Pretendard", "Apple SD Gothic Neo", sans-serif`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(s.letterSpacing || 0) * k}px`;
  const spans = String(clip.text ?? '').split('\n').map(l => markSpans(s, l));
  const raw = spans.map(sp => sp.map(x => x.t).join(''));
  const lineH = fontPx * s.lineHeight;
  const widths = raw.map(t => ctx.measureText(t || ' ').width);
  const blockW = Math.max(1, ...widths);
  const blockH = raw.length * lineH;
  const ay = s.y * H;
  const top = s.valign === 'top' ? ay : s.valign === 'bottom' ? ay - blockH : ay - blockH / 2;
  const cx = s.x * W, cy = top + blockH / 2;
  const lines = raw.map((text, i) => {
    const w = widths[i];
    const x = s.align === 'left' ? cx - blockW / 2 : s.align === 'right' ? cx + blockW / 2 - w : cx - w / 2;
    return { text, spans: spans[i], x, y: top + i * lineH, w, h: lineH };
  });
  const pad = s.bg.enabled ? s.bg.padding * k : 0;
  const stroke = (s.strokeWidth || 0) * k;
  const bd = s.bg.enabled && s.bg.borderWidth > 0 ? (s.bg.borderWidth * k) / 2 : 0; // 배경 테두리 바깥 절반까지 클릭·선택 영역에 넣는다
  const box = { x: cx - blockW / 2 - pad - stroke - bd, y: top - pad * 0.6 - stroke - bd, w: blockW + pad * 2 + stroke * 2 + bd * 2, h: blockH + pad * 1.2 + stroke * 2 + bd * 2 };
  return { s, k, fontPx, lineH, lines, box, blockW, blockH, cx, cy };
}

export function drawText(ctx, clip, W, H, alpha = 1) {
  const L = layoutText(ctx, clip, W, H);
  const { s, k, lines } = L;
  ctx.save();
  ctx.globalAlpha = alpha;
  // 회전(도, +시계 방향): 글자 블록 중심 기준. 내보내기도 이 PNG 를 쓰므로 미리보기와 같다.
  // 기본 스타일에 넣지 않는다 — 넣으면 모든 텍스트의 캐시 키가 바뀌어 전부 다시 래스터화된다
  if (s.rotate) { ctx.translate(L.cx, L.cy); ctx.rotate((s.rotate * Math.PI) / 180); ctx.translate(-L.cx, -L.cy); }
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  if (s.bg.enabled && s.bg.opacity > 0) {
    ctx.fillStyle = hexToRgba(s.bg.color, s.bg.opacity);
    const pad = s.bg.padding * k, r = s.bg.radius * k;
    const rects = s.bg.mode === 'box'
      ? [{ x: L.cx - L.blockW / 2 - pad, y: lines[0].y - pad * 0.6, w: L.blockW + pad * 2, h: L.blockH + pad * 1.2 }]
      : lines.filter(l => l.text.trim()).map(l => ({ x: l.x - pad, y: l.y - pad * 0.3, w: l.w + pad * 2, h: l.h + pad * 0.6 }));
    ctx.beginPath();
    for (const b of rects) ctx.roundRect(b.x, b.y, b.w, b.h, Math.min(r, b.h / 2));
    ctx.fill();
    // 배경 테두리 (bg.borderWidth·borderColor) — 기본 스타일에 넣지 않는다(넣으면 모든 텍스트 캐시 키가 바뀐다). 흰 박스를 밝은 화면과 구분할 때
    if (s.bg.borderWidth > 0) { ctx.lineWidth = s.bg.borderWidth * k; ctx.strokeStyle = s.bg.borderColor || '#000000'; ctx.stroke(); }
  }
  if (s.shadow) {
    ctx.shadowColor = hexToRgba(s.shadowColor, s.shadowOpacity);
    ctx.shadowBlur = s.shadowBlur * k;
    ctx.shadowOffsetX = s.shadowX * k;
    ctx.shadowOffsetY = s.shadowY * k;
  }
  for (const l of lines) {
    const y = l.y + l.h / 2;
    // 조각마다 x 위치 (표시 없는 글씨는 한 조각 = 예전과 같은 그리기)
    let x = l.x;
    const segs = l.spans.map(sp => { const w = sp.t ? ctx.measureText(sp.t).width : 0, seg = { ...sp, x, w }; x += w; return seg; });
    // 밑줄: 글자 아래 굵기 0.07em, 기준선에서 0.42em 아래 (글자 테두리가 있으면 밑줄에도 같은 테두리)
    const ul = seg => ({ x: seg.x, y: y + L.fontPx * 0.42, w: seg.w, h: Math.max(2, L.fontPx * 0.07) });
    const underlined = segs.filter(g => g.m && s.mark?.underline && g.w > 0);
    if (s.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = s.strokeWidth * 2 * k;
      ctx.strokeStyle = s.strokeColor;
      for (const g of segs) if (g.t) ctx.strokeText(g.t, g.x, y);
      for (const g of underlined) { const r = ul(g); ctx.strokeRect(r.x, r.y, r.w, r.h); }
      if (s.shadow) ctx.shadowColor = 'transparent';
    }
    for (const g of segs) {
      if (!g.t) continue;
      ctx.fillStyle = g.m ? s.mark.color || s.color : s.color;
      ctx.fillText(g.t, g.x, y);
    }
    for (const g of underlined) { const r = ul(g); ctx.fillStyle = s.mark.color || s.color; ctx.fillRect(r.x, r.y, r.w, r.h); }
  }
  ctx.restore();
  return L.box;
}
