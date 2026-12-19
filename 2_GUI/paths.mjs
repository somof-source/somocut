// 패키지의 모든 경로는 여기 한 곳에서 정한다. 코드 폴더(1_, 2_)는 업데이트로 통째로 바뀌고, 사용자 자료는 전부 '내 영상'에 남는다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GUI_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PKG_DIR = path.resolve(GUI_DIR, '..');
export const WORK_DIR = process.env.SOMO_WORKSPACE ? path.resolve(process.env.SOMO_WORKSPACE) : path.join(PKG_DIR, '내 영상');
export const PROJECTS_DIR = path.join(WORK_DIR, '프로젝트');
export const EXPORT_DIR = process.env.SOMO_EXPORT_DIR ? path.resolve(process.env.SOMO_EXPORT_DIR) : path.join(WORK_DIR, '완성본');
export const BRAND_DIR = path.join(WORK_DIR, '브랜드');
export const BRAND_FILE = path.join(BRAND_DIR, 'brand.json');
export const SFX_DIR = path.join(WORK_DIR, '내 효과음');
export const BGM_DIR = path.join(WORK_DIR, '내 브금');
export const FONT_DIR = path.join(WORK_DIR, '내 글꼴');
export const BIN_DIR = path.join(WORK_DIR, '.bin');
export const MODEL_FILE = process.env.WHISPER_MODEL || path.join(WORK_DIR, '.모델', 'ggml-large-v3-turbo.bin');
for (const d of [PROJECTS_DIR, EXPORT_DIR, BRAND_DIR, SFX_DIR, BGM_DIR, FONT_DIR]) fs.mkdirSync(d, { recursive: true });
