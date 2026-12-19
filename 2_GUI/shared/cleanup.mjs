// 얼룩 지우기 — 영상 클립의 원본 프레임에서 지정한 사각형을 가장자리 픽셀로 메운다 (벽의 테이프 자국·점 등).
// clip.cleanup = [{ x, y, w, h }]  원본 프레임 비율(0~1). 원본 단계에서 지우므로 확대·이동·전환과 함께 움직인다.
// 수식은 ffmpeg delogo(libavfilter/vf_delogo.c)와 같다: 사각형 가장자리 줄은 그대로 두고, 안쪽 픽셀을
//   (왼·오른 가장자리 값 × 가로 거리 가중) + (위·아래 가장자리 값 × 세로 거리 가중) 으로 메운다 (가장자리 값 = 이웃 3픽셀 합).
//   가로로 긴 사각형이면 위·아래 벽 색이, 세로로 긴 사각형이면 좌우 벽 색이 주로 쓰인다.
// → 가장자리 1px 이 깨끗한 벽이어야 그 색으로 메워진다. 얼룩 덩어리마다 작은 사각형이 넓은 사각형 하나보다 깨끗하다.
// 미리보기(fillCleanup, RGB 캔버스)와 내보내기(ffCleanup → delogo, YUV)가 이 파일만 쓴다.

// 비율 → 원본 픽셀 사각형. 프레임 안쪽으로 자르고, 3×3 보다 작은 것은 버린다
export function cleanupRects(clip, W, H) {
  const out = [];
  for (const r of clip.cleanup || []) {
    let x = Math.round(r.x * W), y = Math.round(r.y * H), x2 = Math.round((r.x + r.w) * W), y2 = Math.round((r.y + r.h) * H);
    x = Math.max(0, x); y = Math.max(0, y); x2 = Math.min(W, x2); y2 = Math.min(H, y2);
    if (x2 - x >= 3 && y2 - y >= 3) out.push({ x, y, w: x2 - x, h: y2 - y });
  }
  return out;
}

// 내보내기: 원본 해상도(W×H) YUV 프레임에 거는 delogo 필터들
export const ffCleanup = (clip, W, H) => cleanupRects(clip, W, H).map(r => `delogo=x=${r.x}:y=${r.y}:w=${r.w}:h=${r.h}`);

// 미리보기: ctx(원본 해상도 W×H 로 그려진 프레임)를 같은 수식으로 메운다
export function fillCleanup(ctx, clip, W, H) {
  for (const r of cleanupRects(clip, W, H)) {
    const img = ctx.getImageData(r.x, r.y, r.w, r.h), d = img.data, s = new Uint8ClampedArray(d), w = r.w;
    const x2 = r.w - 1, y2 = r.h - 1; // 가장자리: 0 열/행 과 x2 열/y2 행
    const p = (x, y, c) => s[(y * w + x) * 4 + c];
    for (let y = 1; y < y2; y++) {
      for (let x = 1; x < x2; x++) {
        const wl = (x2 - x) * y * (y2 - y), wr = x * y * (y2 - y), wt = x * (x2 - x) * (y2 - y), wb = x * (x2 - x) * y;
        const wsum = (wl + wr + wt + wb) * 3;
        for (let c = 0; c < 3; c++) {
          const L = p(0, y - 1, c) + p(0, y, c) + p(0, y + 1, c), R = p(x2, y - 1, c) + p(x2, y, c) + p(x2, y + 1, c);
          const T = p(x - 1, 0, c) + p(x, 0, c) + p(x + 1, 0, c), B = p(x - 1, y2, c) + p(x, y2, c) + p(x + 1, y2, c);
          d[(y * w + x) * 4 + c] = (L * wl + R * wr + T * wt + B * wb + wsum / 2) / wsum;
        }
      }
    }
    ctx.putImageData(img, r.x, r.y);
  }
}
