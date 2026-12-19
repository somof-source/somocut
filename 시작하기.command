#!/bin/zsh
# 더블클릭하면 필요한 기본 프로그램을 확인하고, 작업 폴더에서 Claude Code를 연다.
cd "$(dirname "$0")/1_에이전트_하네스"
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.claude/local:$PATH"
wait_close() { read -k1 "?아무 키나 누르면 닫힙니다."; exit 1; }
if ! command -v brew >/dev/null; then
  echo "맥에 프로그램을 설치해 주는 Homebrew가 필요합니다. 지금 설치합니다. 비밀번호를 물으면 맥 로그인 비밀번호를 입력하세요."
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || { echo "설치하지 못했습니다. https://brew.sh 를 참고하세요."; wait_close; }
  eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
fi
if ! command -v node >/dev/null; then
  echo "Node.js를 설치합니다."
  brew install node || { echo "Node.js를 설치하지 못했습니다."; wait_close; }
fi
if ! command -v claude >/dev/null; then
  echo "Claude Code가 아직 설치되지 않았습니다. 시작하기.html 의 2번을 따라 설치한 뒤 다시 실행해 주세요."
  wait_close
fi
exec claude "시작하자"
