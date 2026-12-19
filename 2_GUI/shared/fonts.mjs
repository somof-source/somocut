// 글꼴 표 — 화면 메뉴(public/js/text.js)와 에이전트 도구(cli fonts, brand, fx, autocaption, verify)가 모두 이 표를 본다. 글꼴은 여기 한 곳에만 추가한다.
// faces: [굵기, public/fonts/ 파일]. 굵기가 하나뿐인 글꼴은 '100 900' 으로 등록해 '굵게'에서 가짜 굵기가 생기지 않게 한다.
// faces 가 없으면 시스템 글꼴 (맥 기본 글꼴).
// 동봉 글꼴 라이선스: Paperlogy, Pretendard 모두 SIL OFL 1.1 (상업 사용 가능, 글꼴 파일만 따로 판매 금지). public/fonts/LICENSE.txt
// 사용자가 '내 영상/내 글꼴'에 넣은 글꼴은 userfonts.mjs 가 읽어 이 표 뒤에 붙인다.
export const BUNDLED_FONTS = [
  { family: 'Paperlogy', faces: [[400, 'Paperlogy-4Regular.ttf'], [600, 'Paperlogy-6SemiBold.ttf'], [700, 'Paperlogy-7Bold.ttf'], [800, 'Paperlogy-8ExtraBold.ttf'], [900, 'Paperlogy-9Black.ttf']] },
  { family: 'Pretendard', faces: [[400, 'Pretendard-Regular.otf'], [500, 'Pretendard-Medium.otf'], [600, 'Pretendard-SemiBold.otf'], [700, 'Pretendard-Bold.otf'], [800, 'Pretendard-ExtraBold.otf'], [900, 'Pretendard-Black.otf']] },
  { family: 'Apple SD Gothic Neo' }, { family: 'AppleMyungjo' },
  { family: 'Helvetica Neue' }, { family: 'Georgia' }, { family: 'Impact' }, { family: 'Menlo' },
];
// 메뉴에는 없지만 도구가 쓰는 글꼴 (이모지)
export const HIDDEN_FONTS = ['Apple Color Emoji'];
// 역할별 기본 글꼴. title = 큰 글씨(강조, 박스, 쇼츠 자막, 그래픽), body = 가로 영상 자막과 배지. brand.json 의 fontTitle, fontBody 가 있으면 그것이 이긴다.
export const DEFAULT_FONT = { title: 'Pretendard', body: 'Pretendard' };
// 그래픽 키트(tools/mg/kit.css)에 적힌 글꼴. 큰 글씨 글꼴이 이것과 다르면 html2video 가 바꿔 끼운다
export const KIT_FONT = 'Paperlogy';
