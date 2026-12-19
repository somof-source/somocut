// 쇼츠 띠 자막 모양 — 이 값 한 곳을 autocaption(--style bandclean)과 highlights 가 같이 쓴다. autocaption 을 불러오면 명령이 실행되므로 값만 따로 둔다.
// 테두리·튀는 등장 없음. 자막 글자에 [ ] 로 감싼 핵심어만 강조색
import { bandEdges } from './shorts.mjs';
import { loadBrand } from './lib.mjs';
const BRAND = loadBrand();
export const CAPTION_STYLES_BAND = {
  style: { font: BRAND.fontTitle, fontRole: 'title', size: 62, weight: 700, bold: true, color: '#ffffff', align: 'center', x: 0.5, y: Math.round((bandEdges({ width: 1080, height: 1920 }).bottom + 0.022) * 1000) / 1000, valign: 'top',
    lineHeight: 1.28, letterSpacing: -1.8, strokeWidth: 0, shadow: false, mark: { color: BRAND.accent }, bg: { enabled: false } },
};
