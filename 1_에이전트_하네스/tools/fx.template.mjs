// 연출 대본 — 이 영상의 연출을 한 곳에 쌓는다. 실행: node cli.mjs --project <이름> fx [--dry | --add | --reset]
// 시각은 초를 직접 쓰지 말고 자막 문장으로 찾는다(At, End, word). 자막이 움직여도 연출이 따라간다.
// 무엇을 언제 쓰나: stage-4-direction 스킬. 효과음은 파일이 있을 때만 들어가고, 없으면 건너뛴다.
export default async function (S) {
  const { At, End, word, say, pills, term, toast, oneThing, cta, endCard, transition, autoCamera, mainEnd, card, timer, behind, logo, broll, motion } = S;

  // ── 후킹 (첫 30초에 강조 13~17개): 첫 프레임부터 큰 글씨
  // await say('clean', '[주제어]', 0.02, At('두 번째 문장'), { dim: 0.5, pos: { size: 200 } });
  // await say('clean', '시청자가 겪는 문제?', At('…'), End('…'));
  // await say('clean', '[답]입니다', At('…'), End('…'), { sfx: 'ding' });
  // await transition(At('답 다음 문장'), 'suck');

  // ── one thing ① (첫 결과 직후) ② (중간) ③ (끝) — 같은 모양 세 번
  // await oneThing(1, At('…'), End('…'));

  // ── 중간 (분당 4~5개): 답, 숫자, 얻는 것만
  // await say('clean', '[3일] 만에 완성', At('…'), End('…'));
  // await term('재고 회전', '창고에 쌓인 물건이 팔려 나가는 속도', At('…'), End('…'));
  // await pills([{ text: '🧾 견적', at: At('…'), color: 'blue' }, { text: '🚚 배송', at: At('…'), color: 'purple' }], End('…'));

  // ── 카메라: 말하는 컷의 거리 바꾸기 + 답·결론 펀치인
  // autoCamera({ punch: [At('결론 문장')] });

  // ── 엔딩: 끝 CTA + 최종 화면 5초
  // const END = mainEnd();
  // await cta(At('마지막 인사'), END);
  // await endCard();
}
