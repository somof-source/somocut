#!/usr/bin/env node
// 촬영본 읽기 — 사람이 촬영본을 돌려 보며 하던 일을 대신한다.
// 소재마다 ① 얼굴이 나오는지(카메라/화면 구분) ② 받아쓰기 ③ 같은 말을 다시 찍은 곳 ④ NG 를 찾아 rough/대사.md 로 적는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { api, run, swiftTool, opt, tc, HERE, nfc, loadBrand, floorAndSpeech } from './lib.mjs';

const argv = process.argv.slice(2), NAME = opt(argv, 'project');
if (!NAME) throw new Error('--project 필요');
const { project } = await api(NAME, 'GET', '/api/project');
const { projectDir } = await api(NAME, 'GET', '/api/info');
const farMic = !!(await api(NAME, 'GET', '/api/workflow')).workflow.brief?.farMic; // 강의실처럼 마이크가 먼 촬영본
const dir = path.join(projectDir, 'rough'); fs.mkdirSync(dir, { recursive: true });
const HALLUCINATION = /(한글자막|자막 제공|자막 by|시청해 ?주셔서|구독과 좋아요|MBC|KBS|^감사합니다\.?$)/;
const TERMS = new Set([loadBrand().name, ...String(loadBrand().terms || '').split(/[,\s]+/)].filter(Boolean));
// NG 후보. 강한 말은 언제나, 일상어(다시, 처음부터 등)는 짧은 조각일 때만. "고객이 다시 찾아옵니다"를 NG 로 잡지 않게
const NG_STRONG = /다시 (할|갈|하겠|찍|시작)|한 ?번 더|잠시만요|잠깐만요|죄송합니다|아니 ?아니|NG|엔지|까먹|어디까지 했/;
const NG_WEAK = /다시|잠깐|처음부터|틀렸|뭐였|뭐라고|^컷$/;
const isNg = t => NG_STRONG.test(t) || (t.replace(/\s/g, '').length <= 12 && NG_WEAK.test(t));
const bigrams = s => { const t = s.replace(/[\s.,!?~]/g, ''); const b = new Set(); for (let i = 0; i < t.length - 1; i++) b.add(t.slice(i, i + 2)); return b; };
const sim = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / Math.min(a.size, b.size); };
const abs = m => (path.isAbsolute(m.path) ? m.path : path.join(projectDir, m.path));

async function roleOf(m) {
  const faces = await swiftTool('faces');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'somo-face-'));
  let hit = 0, n = 0;
  try {
    for (const k of [0.15, 0.4, 0.65, 0.9]) {
      const f = path.join(tmp, `${k}.png`);
      await run('ffmpeg', ['-y', '-v', 'error', '-ss', String(m.duration * k), '-i', abs(m), '-frames:v', '1', '-vf', 'scale=640:-2', f]);
      if (!fs.existsSync(f)) continue;
      n++;
      const { out } = await run(faces, ['detect', f]);
      const j = JSON.parse(out.toString().trim().split('\n')[0] || '{}');
      // 화면 녹화 구석의 얼굴 캠은 카메라가 아니다. 얼굴이 화면 가운데 쪽에 있어야 카메라로 본다
      if ((j.faces || []).some(x => { const cx = x.x + x.w / 2; return x.w > 0.04 && cx > 0.2 && cx < 0.78; })) hit++;
    }
  } catch (e) { console.error(`  (얼굴 확인 건너뜀: ${e.message.slice(0, 80)})`); }
  fs.rmSync(tmp, { recursive: true, force: true });
  return { role: hit >= Math.max(1, n / 2) ? 'camera' : 'screen', hit, n };
}

const sheets = [], roles = {}, lines = ['# 촬영본 대사', '', '시각은 그 파일 안의 초. ⚠ = NG 후보, ↺ = 앞에서 한 말을 다시 찍었을 가능성. 둘 다 후보다. 앞뒤를 읽고 판단한다.', ''];
let total = 0, ng = 0, again = 0;
for (const m of project.media.filter(x => x.type === 'video')) {
  const { role, hit, n } = await roleOf(m);
  roles[nfc(m.name)] = role;
  console.error(`▶ ${m.name} (${Math.round(m.duration)}초) ${role === 'camera' ? '카메라' : '화면 녹화'} [얼굴 ${hit}/${n}] 받아쓰는 중…`);
  // 프레임 시트: 글자만으론 장면을 모른다. 왼쪽 위부터 일정 간격 48칸
  const every = Math.max(5, Math.ceil(m.duration / 48)), sheet = path.join(dir, `시트_${nfc(m.name)}.png`);
  await run('ffmpeg', ['-y', '-v', 'error', '-i', abs(m), '-vf', `fps=1/${every},scale=320:-2,tile=8x6:padding=3`, '-frames:v', '1', '-update', '1', sheet]).catch(() => {});
  sheets.push(sheet);
  lines.push(`## ${m.name}  (${role === 'camera' ? '카메라' : '화면 녹화'}, ${Math.round(m.duration)}초, 해상도 ${m.width}×${m.height})`, '', `장면: 시트_${nfc(m.name)}.png (왼쪽 위부터 ${every}초 간격)`);
  if (!m.hasAudio) { lines.push('소리: 없음. 말이 없으니 시트를 보고 쓸 장면을 고른다.', ''); console.error('  소리 없음, 받아쓰기 건너뜀'); continue; }
  const { floor, speech } = await floorAndSpeech(abs(m));
  lines.push(`소리: 잡음 ${floor.toFixed(0)}dB, 말소리 ${speech.toFixed(0)}dB, 차이 ${(speech - floor).toFixed(0)}dB${speech - floor < 12 ? ' (소리가 약함. 사용자에게 다음 촬영 때 마이크를 권한다)' : ''}`, '');
  const out = path.join(dir, `pieces_${m.id}.json`);
  await new Promise((res, rej) => { const p = spawn(process.execPath, [path.join(HERE, 'autocaption.mjs'), 'pieces', '--media', abs(m), '--out', out, '--project', NAME, ...(farMic ? ['--far'] : [])], { stdio: ['ignore', 'ignore', 'inherit'] }); p.on('close', c => (c ? rej(new Error(`받아쓰기 실패: ${m.name}`)) : res())); });
  const { pieces } = JSON.parse(fs.readFileSync(out, 'utf8'));
  const seen = [];
  pieces.forEach((p, i) => {
    const text = (p.text || '').trim(); const [a, b] = p.span || [p.start, p.end];
    if (!text || HALLUCINATION.test(text) || (b - a < 0.4 && TERMS.has(text.replace(/[.,!?\s]/g, '')))) return; // 무음에서 지어낸 말, 힌트 낱말 메아리
    const gram = bigrams(text); let mark = '';
    if (isNg(text)) { mark += '⚠'; ng++; }
    if (gram.size >= 5) {
      const prev = seen.find(s => a - s.a < 300 && sim(gram, s.gram) >= 0.7);
      if (prev) { mark += `↺${tc(prev.a)}`; again++; }
      seen.push({ a, gram });
    }
    total += b - a;
    lines.push(`[${a.toFixed(2)}–${b.toFixed(2)}] ${mark ? mark + ' ' : ''}${text}`);
  });
  lines.push('');
}
fs.writeFileSync(path.join(dir, '대사.md'), lines.join('\n'));
await api(NAME, 'POST', '/api/workflow', { brief: { mediaRoles: roles } });
console.log(`✓ ${path.join(dir, '대사.md')}`);
console.log(`  장면 시트 ${sheets.length}장을 rough/ 에 만들었습니다. 눈으로 보세요.`);
console.log(`  말 ${Math.round(total)}초 · NG 표시 ${ng}곳 · 다시 찍은 말 ${again}곳 · ${Object.entries(roles).map(([k, v]) => `${k}=${v === 'camera' ? '카메라' : '화면'}`).join(', ')}`);
