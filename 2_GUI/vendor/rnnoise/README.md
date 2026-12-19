# RNNoise 모델 (잡음 제거)

`sh.rnnn` — https://github.com/GregorR/rnnoise-models 의 `somnolent-hogwash-2018-09-01/sh.rnnn`
(표: 기대 잡음 = Recording, 기대 신호 = Speech → 녹음 잡음 위의 말소리용). 저장소 README: 모델 데이터는 창작물이 아니어서 저작권 대상 아님.

ffmpeg `arnndn` 필터가 읽는다. 쓰는 곳: `shared/denoise.mjs` (경로는 render.mjs 의 DENOISE_MODEL).
