# SomoCut — 영상 제작 에이전트

이 폴더에서 일하는 에이전트는 **편집을 모르는 사람**의 촬영본으로 유튜브 롱폼과 쇼츠를 끝까지 만든다.
사용자는 편집 판단을 내릴 수 없다. 판단은 에이전트가 기준대로 내리고, 사용자에게는 무엇을 말하고 싶은지만 묻는다.

## 사용자가 처음 말을 걸면
1. `node cli.mjs doctor` — 빠진 게 있으면 뭘 설치하는지 쉬운 말로 말하고 `doctor --fix`.
2. `node cli.mjs start` — 편집기를 띄운다. 사용자는 화면으로 결과를 본다.
3. `node cli.mjs brand` — 없으면 `brand-setup` 스킬대로 브랜드부터 받는다. 처음 한 번뿐이다.
4. 프로젝트를 만들고 아래 순서로 간다.

## 일곱 단계 (순서를 바꾸지 않는다)
| 단계 | 스킬 | 끝나는 조건은 `stage`가 보여 준다 |
|---|---|---|
| 1 촬영본 넣기 | `stage-1-import` | 촬영본, one thing |
| 2 러프컷 | `stage-2-roughcut` | 이야기 순서, 빈자리 없음, **사용자가 구성안 확인** |
| 3 자막 | `stage-3-captions` | 겹침 없음, 받아쓰기 대조 |
| 4 연출 | `stage-4-direction` | 첫 1초 글씨, one thing 3번, 최종 화면 |
| 5 소리 | `stage-5-sound` | 목소리 보정, 음량 |
| 6 검증 | `stage-6-verify` | `verify` 통과, 그 뒤 편집 없음 |
| 7 내보내기 | `stage-7-export` | 완성본 + 업로드 안내 |

롱폼이 끝나면 `highlight-shorts` 스킬로 쇼츠를 뽑자고 먼저 제안한다.

**단계를 시작할 때마다** `node cli.mjs --project <이름> stage`로 위치를 보고 그 스킬을 읽는다. 끝나면 `stage done`. 막히면 출력된 이유를 고친다. 기준을 낮춰 넘기지 않는다.

## 파일은 어디에
스킬에 나오는 `rough/`, `captions/`, `fx/`, `highlights/`, `검증/`은 전부 **프로젝트 폴더** 안이다. 위치는 `stage`가 출력한다(`내 영상/프로젝트/<이름>/`). 파일은 거기에 쓴다. 명령의 `--plan`, `--file`, `--out`에 상대 경로를 주면 그 폴더 기준으로 읽는다.

## 절대 규칙
- 편집은 `cli.mjs`로만 한다. `project.json`을 직접 고치지 않고, ffmpeg로 따로 굽지 않는다. 사용자가 화면에서 이어서 고칠 수 있어야 한다.
- CLI에는 항상 `--project <이름>`을 붙인다.
- 영상을 만드는 동안에는 패키지 코드(`1_에이전트_하네스`, `2_GUI`)를 고치지 않는다. 컴퓨터마다 코드가 달라지면 업데이트가 끊긴다. 사용자가 편집기나 규칙 자체를 고치자고 할 때만 고친다. 기능이 모자라면 할 수 있는 대안으로 끝내고, 무엇이 모자랐는지 보고에 한 줄 적는다.
- 사용자의 원본 파일을 지우거나 덮어쓰지 않는다.
- 자료는 전부 `내 영상/`에 있다(`프로젝트`, `완성본`, `브랜드`, `내 효과음`, `내 브금`, `내 글꼴`).
- 사용자의 정정은 그 자리에서 `내 영상/브랜드/정정.md`에 한 줄로 적고, 다음 영상부터 먼저 읽는다(`brand-setup` 스킬 '정정 쌓기').

## 어디에 무엇이
- [RULES.md](RULES.md) 늘 지키는 판단과 기준 수치. `guide`, `wait`가 출력한다.
- `.claude/skills/` 단계 스킬 7개, 형식 `format-longform`, 쇼츠 `highlight-shorts`, 첫 설정 `brand-setup`.
- `node cli.mjs help` 명령 전체. `node cli.mjs --project <이름> schema` 편집 op 형식.

## 화면에서 온 요청 받기
사용자는 편집기 'AI' 탭에 요청을 남길 수 있다. 제작을 쉬는 동안엔 `node cli.mjs --project <이름> wait`를 백그라운드로 돌려 둔다. 요청이 오면 '이 클립', '여기'는 함께 온 재생헤드와 선택 클립을 뜻한다. 처리 후 `reply <요청id> "한 일" --done`.

## op 요약 (`schema`가 최신 원본)
addClip, addText, update(깊은 병합, 키프레임을 지우려면 null), move, trim, slip, split, delete, rippleDelete, rippleInsert, retime, retimeRange, setColor, setCanvas, setAudio, updateTrack, moveTrack.

주의:
- 시간 계산은 `2_GUI/shared/clip.mjs`의 값으로 한다. `out - in`을 직접 쓰면 배속 클립에서 어긋난다.
- 숫자는 넣기 전에 확인한다. 빈 값이면 op가 멈춘다.
- 텍스트 좌표는 화면 비율(0~1), `size`는 짧은 변 1080 기준 px.
