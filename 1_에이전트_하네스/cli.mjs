#!/usr/bin/env node
// 에이전트 명령 한 곳 — 편집은 사람이 화면에서 하는 것과 같은 ops 통로(POST /api/ops)로만 한다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { OP_SCHEMA, clipDuration, clipEnd, clipSpeed, projectDuration, findMedia, closeGapsOps } from '../2_GUI/shared/ops.mjs';
import { PRESETS, COLOR_SPEC } from '../2_GUI/shared/color.mjs';
import { STAGES, stageIndex, nextStage, formatSkill } from '../2_GUI/shared/workflow.mjs';
import { GUI_DIR, WORK_DIR, PROJECTS_DIR, BRAND_FILE, BRAND_DIR, FONT_DIR } from '../2_GUI/paths.mjs';
import { BUNDLED_FONTS, DEFAULT_FONT, KIT_FONT } from '../2_GUI/shared/fonts.mjs';
import { listUserFonts, allFontNames } from '../2_GUI/userfonts.mjs';
import { ensureTextCache, loadBrand, findBgm } from './tools/lib.mjs';

// 편집 규칙 — 요청을 받을 때마다 함께 출력해 모든 작업이 같은 기준을 거치게 한다.
// 브랜드 + RULES.md + 형식 스킬(프로젝트 화면 비율로 고름) + 지금 단계 스킬. 하나라도 못 읽으면 조용히 넘어가지 않고 멈춘다.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RULES = path.join(HERE, 'RULES.md');
const SKILLS_DIR = path.join(HERE, '.claude', 'skills');
const readSkill = name => fs.readFileSync(path.join(SKILLS_DIR, name, 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim();
const skillPath = name => path.relative(process.cwd(), path.join(SKILLS_DIR, name, 'SKILL.md'));
const brandBlock = () => {
  const b = loadBrand();
  if (!b.exists) return "# 브랜드: 아직 없음\n\n작업을 시작하기 전에 brand-setup 스킬대로 브랜드 정보부터 받는다.";
  return `# 브랜드: ${b.name}\n\n- 고객: ${b.customer}\n- 파는 것: ${b.offer}\n- 강조색: ${b.accent} (원래 색 ${b.color})\n- 로고: ${b.logoPath && fs.existsSync(b.logoPath) ? b.logo : '없음'}\n- one thing 글귀: ${b.ctaHead} / ${b.ctaBody}\n- 글꼴: 큰 글씨 ${b.fontTitle}, 자막 ${b.fontBody}`;
};
const readGuide = (project, stageId) => {
  const fmt = formatSkill(project), stage = STAGES[Math.max(0, stageIndex(stageId))];
  const fixes = path.join(BRAND_DIR, '정정.md');
  return [brandBlock(), ...(fs.existsSync(fixes) ? [`# 사용자의 정정 (RULES.md 와 부딪치면 이것이 이긴다)\n\n${fs.readFileSync(fixes, 'utf8').trim()}`] : []), fs.readFileSync(RULES, 'utf8'), `# 형식 스킬: ${fmt} (${project.canvas.width}x${project.canvas.height})\n\n${readSkill(fmt)}`, `# 지금 단계: ${stage.n}/7 ${stage.label} (${stage.skill})\n\n${readSkill(stage.skill)}`].join('\n\n---\n\n');
};

const BASE = `http://127.0.0.1:${process.env.EDITOR_PORT || 4870}`;
// 대상 프로젝트: --project 이름 (명령 앞·뒤 어디든) 또는 EDITOR_PROJECT. 없으면 서버 기본(마지막으로 연) 프로젝트
const rawArgs = process.argv.slice(2);
const pi = rawArgs.indexOf('--project');
const PROJECT = pi >= 0 ? rawArgs.splice(pi, 2)[1] : process.env.EDITOR_PROJECT || null;
const [cmd = 'help', ...rest] = rawArgs;
const scoped = path => (PROJECT ? `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(PROJECT)}` : path);
const flag = name => rest.includes(`--${name}`);
const optVal = name => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
const positional = rest.filter(a => !a.startsWith('--'));

async function api(method, path, body) {
  let res;
  try {
    res = await fetch(BASE + (path.startsWith('/api/projects') ? path : scoped(path)), { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new Error(`편집기가 꺼져 있습니다. 먼저 'node cli.mjs start' 를 실행하세요.`);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

const t2 = n => Number(n).toFixed(2);
function summarize(p, view, missing = []) {
  const lines = [];
  lines.push(`프로젝트 "${p.name}"  ${p.canvas.width}x${p.canvas.height} ${p.canvas.fps}fps 배경 ${p.canvas.background}  길이 ${t2(projectDuration(p))}s  v${p.version}`);
  lines.push('미디어:');
  if (!p.media.length) lines.push('  (없음)');
  for (const m of p.media) lines.push(`  ${m.id}  ${m.type.padEnd(5)} "${m.name}"  ${m.type === 'image' ? '' : t2(m.duration) + 's '}${m.width ? m.width + 'x' + m.height : ''}${m.hasAudio ? ' 오디오' : ''}${missing.includes(m.id) ? '  ⚠ 원본 파일 없음: ' + m.path : ''}`);
  lines.push('트랙 (위에 있을수록 화면 아래 레이어, 텍스트 트랙은 항상 위):');
  for (const t of p.tracks) {
    lines.push(`  [${t.id}] ${t.kind}${t.muted ? ' 음소거' : ''}${t.hidden ? ' 숨김' : ''}`);
    for (const c of t.clips) {
      let d = `    ${c.id}  ${c.type.padEnd(5)} ${t2(c.start)}→${t2(clipEnd(c))}s (${t2(clipDuration(c))}s)`;
      if (c.type === 'text') {
        const s = c.style || {};
        d += `  "${c.text.replace(/\n/g, '⏎')}"  size ${s.size} ${s.color} pos(${s.x},${s.y})${s.bg?.enabled ? ` 배경 ${s.bg.color}/${s.bg.opacity} ${s.bg.mode}` : ''}`;
      } else {
        d += `  ${findMedia(p, c.mediaId)?.name} in ${t2(c.in)}`;
        const col = Object.entries(c.color || {}).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(' ');
        if (c.filter && c.filter !== 'none') d += `  필터 ${c.filter}`;
        if (col) d += `  색{${col}}`;
        if (c.transform && (c.transform.scale !== 1 || c.transform.x !== 0.5 || c.transform.y !== 0.5)) d += `  변형 x${c.transform.x} y${c.transform.y} s${c.transform.scale}`;
        if (c.volume != null && c.volume !== 1) d += `  볼륨 ${c.volume}`;
        if (c.muted) d += '  음소거';
        if (clipSpeed(c) !== 1) d += `  배속 ${clipSpeed(c)}x`;
      }
      if (c.fadeIn || c.fadeOut) d += `  전환 시작 ${c.fadeIn ? `${c.inEffect || 'fade'} ${c.fadeIn}s` : '-'} / 끝 ${c.fadeOut ? `${c.outEffect || 'fade'} ${c.fadeOut}s` : '-'}`;
      lines.push(d);
    }
  }
  if (view) lines.push(`사용자 화면: 재생헤드 ${t2(view.playhead)}s · 선택 ${view.selection.length ? view.selection.join(', ') : '없음'}`);
  return lines.join('\n');
}

function readOps() {
  const fileIdx = rest.indexOf('--file');
  const raw = fileIdx >= 0 ? fs.readFileSync(rest[fileIdx + 1], 'utf8') : positional[0] ?? fs.readFileSync(0, 'utf8');
  const ops = JSON.parse(raw);
  return Array.isArray(ops) ? ops : [ops];
}

const HELP = `SomoCut 에이전트 명령  (서버: ${BASE})  항상 --project <이름> 을 붙인다

시작
  doctor [--fix]           설치 점검 (--fix = 없는 것 설치)
  start                    편집기 켜고 브라우저 열기
  brand [--set '<json>']   브랜드 보기·저장 (brand-setup 스킬)
  fonts [--apply]          쓸 수 있는 글꼴과 지금 글꼴 보기 (--apply = 지금 프로젝트의 글씨 전부에 적용)
  projects · new <이름>    프로젝트 목록·만들기

제작 순서 (단계마다 스킬을 읽고, 끝나면 stage done)
  stage                    지금 단계, 읽을 스킬, 남은 확인
  stage done               확인을 다 통과하면 다음 단계로. 못 넘으면 이유를 출력
  stage go <단계>          되돌아가기 (import rough captions direction sound verify export)
  brief '<json>'           {"oneThing":"..."} 등 이 영상의 기획 저장. {"farMic":true} = 강의실처럼 마이크가 먼 촬영본(받아쓰기, 대조, 울림 제거가 한꺼번에 바뀜)

1 촬영본  import <파일> [--copy] · footage (받아쓰기, 카메라/화면 구분, NG, 다시 찍은 말)
2 러프컷  rough apply --plan <plan.json> [--reset] · rough jumpcut [--min 초] [--keep 초] [--all] · closegaps
3 자막    caption pieces|apply|verify|dump|audio ... (tools/autocaption.mjs 그대로)
4 연출    look (화면 자동 보정) · facemask --media <id> --face 탈.png (얼굴 공개를 원하지 않는 사람에게 탈 씌우기) · fx [--dry|--add|--reset] (fx/fx.mjs 대본 실행, 없으면 틀을 만듦) · mg <이름> --dur 초 (그래픽 굽기)
5 소리    sound [--room] (목소리 보정, 잡음, 음량 자동. --room = 강의실처럼 울리는 소리에서 목소리만 남김) · loudness [--level] [--normalize] [--target -14]
6 검증    verify [--fast]
7 내보내기 export [--force]
쇼츠      shorts candidates --from <롱폼> · shorts make --from <롱폼> --name <쇼츠> --plan <plan.json> [--reset]

조회·편집
  state [--json] · view · schema · activity · snapshot <초>
  ops '<json 배열>' [--note "설명"] | ops --file ops.json · undo · redo
  guide                    브랜드 + 규칙 + 형식 스킬 + 지금 단계 스킬 출력

화면의 요청함
  wait [--timeout 600] · inbox · reply <요청id> "메시지" [--done | --failed]`;

// 스킬에 적힌 rough/plan.json, captions/pieces.json 같은 상대 경로는 작업 폴더가 아니라 그 프로젝트 폴더 기준이다
const PATH_OPTS = new Set(['--plan', '--file', '--out', '--pieces']);
const inProject = (args, name) => args.map((a, i) => {
  if (i > 0 && args[i - 1] === '--media' && !path.isAbsolute(a) && name) return path.join(PROJECTS_DIR, name, 'media', a);
  if (i === 0 || !PATH_OPTS.has(args[i - 1]) || path.isAbsolute(a) || !name) return a;
  const f = path.join(PROJECTS_DIR, name, a);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  return f;
});
const tool = (file, args) => new Promise((resolve, reject) => { const p = spawn(process.execPath, [path.join(HERE, 'tools', file), ...args], { stdio: 'inherit', env: process.env }); p.on('close', c => { if (c) { process.exitCode = c; } resolve(); }); p.on('error', reject); });

const commands = {
  help: () => console.log(HELP),
  async projects() {
    const { projects, default: def } = await api('GET', '/api/projects');
    for (const p of projects) console.log(`${p.name === (PROJECT || def) ? '▶' : ' '} ${p.name.padEnd(16)} ${p.duration.toFixed(1).padStart(6)}s  ${p.canvas}  미디어 ${p.media}${p.name === def ? '  (기본)' : ''}`);
  },
  async new() {
    if (!positional[0]) throw new Error('프로젝트 이름이 필요합니다');
    const r = await api('POST', '/api/projects', { name: positional[0] });
    console.log(`✓ 새 프로젝트 "${r.name}" — 편집기: ${BASE}/?project=${encodeURIComponent(r.name)}`);
  },
  async state() {
    const [{ project, missingMedia }, view] = await Promise.all([api('GET', '/api/project'), api('GET', '/api/view')]);
    console.log(flag('json') ? JSON.stringify(project, null, 2) : summarize(project, view, missingMedia));
  },
  async view() { console.log(JSON.stringify(await api('GET', '/api/view'))); },
  schema() {
    console.log('ops:');
    for (const [k, v] of Object.entries(OP_SCHEMA)) console.log(`  ${k.padEnd(12)} ${v}`);
    console.log('\n필터 프리셋:', Object.entries(PRESETS).map(([k, v]) => `${k}(${v.label})`).join(', '));
    console.log('색 파라미터:', Object.entries(COLOR_SPEC).map(([k, v]) => `${k} ${v.min}~${v.max}`).join(', '));
    console.log('텍스트 style: font, size(1080p px), color, bold, italic, align, x, y(0~1 중심), lineHeight, letterSpacing, strokeColor, strokeWidth, shadow,');
    console.log('              bg:{enabled, color, opacity(0~1), padding, radius, mode:"line"|"box"}');
    console.log('비디오 transform: {x, y (0~1 중심), scale}, opacity 0~1, volume 0~4, fadeIn/fadeOut 초');
  },
  async activity() {
    for (const a of await api('GET', '/api/activity')) console.log(`${new Date(a.time).toLocaleTimeString()}  [${a.author}] ${a.summary}`);
  },
  async ops() {
    const ni = rest.indexOf('--note');
    const r = await api('POST', '/api/ops', { ops: readOps(), author: 'agent', note: ni >= 0 ? rest[ni + 1] : undefined });
    console.log(`✓ ${r.activity.summary}  (v${r.project.version})`);
    console.log('결과:', JSON.stringify(r.results));
  },
  async undo() { console.log('✓', (await api('POST', '/api/undo', { author: 'agent' })).activity.summary); },
  async redo() { console.log('✓', (await api('POST', '/api/redo', { author: 'agent' })).activity.summary); },
  async import() {
    if (!positional[0]) throw new Error('파일 경로가 필요합니다');
    const m = await api('POST', '/api/import-path', { path: positional[0], copy: flag('copy'), author: 'agent' });
    console.log(`✓ ${m.id}  ${m.type} "${m.name}" ${m.duration ? t2(m.duration) + 's' : ''}`);
  },
  async export() {
    await ensureTextCache(PROJECT);
    const job = await api('POST', '/api/export', { author: 'agent', force: flag('force') });
    process.stdout.write(`내보내는 중 → ${job.output}
`);
    for (;;) {
      await new Promise(r => setTimeout(r, 1000));
      const j = await api('GET', '/api/export');
      if (!j.running) {
        if (j.error) throw new Error(j.error);
        console.log(`✓ 완료: ${j.output}`);
        return tool('finalcheck.mjs', ['--file', j.output, '--project', PROJECT]);
      }
      process.stdout.write(`  ${Math.round(j.progress * 100)}%
`);
    }
  },
  async closegaps() {
    const { project } = await api('GET', '/api/project');
    const ops = closeGapsOps(project);
    if (!ops.length) return console.log('당길 빈자리가 없습니다');
    const r = await api('POST', '/api/ops', { ops, author: 'agent', note: `빈자리 ${ops.length}곳 당김` });
    console.log(`✓ 빈자리 ${ops.length}곳 당김 (${ops.map(o => `${t2(o.start)}–${t2(o.end)}`).join(', ')})  길이 ${t2(projectDuration(r.project))}s`);
  },
  async loudness() {
    const ti = rest.indexOf('--target');
    const r = await api('POST', '/api/audio/loudness', { level: flag('level'), normalize: flag('normalize'), target: ti >= 0 ? Number(rest[ti + 1]) : undefined, author: 'agent' });
    const L = x => (x ? `통합 ${x.I} LUFS · LRA ${x.LRA} · 순간 최대 ${x.peak}dB` : '-');
    for (const m of r.media || []) console.log(`  소스 ${m.name.padEnd(20)} ${t2(m.seconds)}s  ${L(m)}${m.gainDb != null ? `  → ${m.gainDb > 0 ? '+' : ''}${m.gainDb}dB` : ''}`);
    console.log(`보정·최종 음량 전: ${L(r.before)}`);
    console.log(`완성본:            ${L(r.after)}   (최종 음량 ${r.gain == null ? '꺼짐' : `${r.gain > 0 ? '+' : ''}${r.gain}dB`}, 목표 ${r.target} LUFS)`);
  },
  async snapshot() {
    await ensureTextCache(PROJECT);
    const r = await api('POST', '/api/snapshot', { t: Number(positional[0] || 0) });
    console.log(r.path);
  },
  async guide() {
    const { project } = await api('GET', '/api/project'); const { workflow } = await api('GET', '/api/workflow');
    console.log(readGuide(project, workflow.stage));
  },
  // ── 시작 ──
  doctor: () => tool('doctor.mjs', rest),
  async start() {
    const up = async () => { try { return (await fetch(`${BASE}/api/projects`)).ok; } catch { return false; } };
    if (!(await up())) {
      const p = spawn(process.execPath, [path.join(GUI_DIR, 'server.mjs')], { detached: true, stdio: 'ignore', cwd: GUI_DIR, env: process.env }); p.unref();
      for (let i = 0; i < 30 && !(await up()); i++) await new Promise(r => setTimeout(r, 300));
      if (!(await up())) throw new Error('편집기를 켜지 못했습니다');
    }
    const url = `${BASE}/${PROJECT ? `?project=${encodeURIComponent(PROJECT)}` : ''}`;
    if (!flag('no-open')) spawn('open', [url], { stdio: 'ignore' });
    console.log(`✓ 편집기: ${url}\n  자료 폴더: ${WORK_DIR}`);
  },
  async brand() {
    if (optVal('set')) {
      const b = fs.existsSync(BRAND_FILE) ? JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8')) : {};
      const set = JSON.parse(optVal('set')), known = allFontNames();
      for (const k of ['fontTitle', 'fontBody']) if (set[k] && !known.has(set[k])) throw new Error(`글꼴 없음: ${set[k]}. 'node cli.mjs fonts' 에 나온 이름 그대로 적으세요`);
      fs.writeFileSync(BRAND_FILE, JSON.stringify({ ...b, ...set }, null, 1));
    }
    const b = loadBrand();
    console.log(b.exists ? JSON.stringify(b, null, 1) : `아직 없음. brand-setup 스킬대로 받으세요. 로고는 ${BRAND_DIR} 에 넣습니다.`);
  },
  // 글꼴은 큰 글씨(fontTitle)와 자막(fontBody) 두 역할. 사용자 글꼴은 '내 영상/내 글꼴'에 넣으면 읽힌다 (글꼴 가이드.md)
  async fonts() {
    const b = loadBrand(), { fonts, bad } = listUserFonts();
    console.log(`지금 글꼴: 큰 글씨 ${b.fontTitle}, 자막 ${b.fontBody}\n\n동봉: ${BUNDLED_FONTS.filter(f => f.faces).map(f => f.family).join(', ')}`);
    console.log(fonts.length ? `내 글꼴:\n${fonts.map(f => `  ${f.family}${f.label ? ` (${f.label})` : ''}  굵기 ${f.faces.map(x => x[0]).join(', ')}`).join('\n')}` : `내 글꼴: 없음 (${FONT_DIR} 에 ttf, otf 를 넣으면 나옵니다)`);
    if (bad.length) console.log(`못 읽은 파일: ${bad.join(', ')} (zip 은 풀어서, ttf 나 otf 로 넣어야 합니다)`);
    console.log(`\n바꾸기: node cli.mjs brand --set '{"fontTitle":"이름","fontBody":"이름"}' → fonts --apply --project <이름>`);
    if (!flag('apply')) return;
    if (!PROJECT) throw new Error('--apply 에는 --project <이름> 이 필요합니다');
    // 역할이 적힌 글씨는 전부 따라온다. 역할이 안 적힌 글씨는 기본 글꼴일 때만 역할을 알 수 있다. 메뉴나 코드 글꼴(Menlo, 이모지)은 그대로 둔다
    const { project } = await api('GET', '/api/project'), fontOf = { title: b.fontTitle, body: b.fontBody }, ids = { title: [], body: [] };
    for (const c of project.tracks.flatMap(x => x.clips).filter(x => x.type === 'text')) {
      const role = c.style?.fontRole || (c.style?.font === KIT_FONT ? 'title' : c.style?.font === DEFAULT_FONT.body ? 'body' : null);
      if (role && c.style?.font !== fontOf[role]) ids[role].push(c.id);
    }
    const ops = Object.keys(ids).filter(r => ids[r].length).map(r => ({ op: 'update', ids: ids[r], set: { style: { font: fontOf[r], fontRole: r } } }));
    if (!ops.length) return console.log('바꿀 글씨가 없습니다. 앞으로 만드는 글씨에 이 글꼴이 쓰입니다.');
    await api('POST', '/api/ops', { ops, author: 'agent', note: `글꼴 → 큰 글씨 ${b.fontTitle}, 자막 ${b.fontBody}` });
    console.log(`✓ 큰 글씨 ${ids.title.length}개 → ${b.fontTitle}, 자막과 배지 ${ids.body.length}개 → ${b.fontBody}. 그래픽을 구웠으면 mg 를 다시 돌리세요.`);
  },
  // ── 제작 순서 ──
  async stage() {
    const print = v => {
      const s = STAGES[stageIndex(v.workflow.stage)];
      console.log(`지금 단계: ${s.n}/7 ${s.label} — ${s.help}\n읽을 스킬: ${skillPath(s.skill)}\n프로젝트 폴더: ${path.join(PROJECTS_DIR, PROJECT)}`);
      for (const c of v.checks) console.log(`  ${c.ok ? '✓' : c.must ? '✗' : '△'} ${c.text}`);
    };
    const sub = positional[0];
    if (sub === 'done') {
      const before = (await api('GET', '/api/workflow')).workflow.stage;
      const v = await api('POST', '/api/workflow', { done: true });
      if (v.blocked) { console.log(`✗ ${STAGES[stageIndex(before)].label} 단계를 끝낼 수 없습니다:`); for (const b of v.blocked) console.log(`  ✗ ${b}`); process.exitCode = 1; return; }
      if (v.workflow.stage === before) return console.log(`✓ 마지막 단계입니다.`);
      console.log(`✓ ${STAGES[stageIndex(before)].label} 끝.`); return print(v);
    }
    if (sub === 'go') return print(await api('POST', '/api/workflow', { go: positional[1] }));
    print(await api('GET', '/api/workflow'));
  },
  async brief() {
    const v = await api('POST', '/api/workflow', { brief: JSON.parse(positional[0]) });
    console.log(JSON.stringify(v.workflow.brief, null, 1));
  },
  // ── 도구 ──
  footage: () => tool('footage.mjs', ['--project', PROJECT]),
  rough: () => tool('rough.mjs', [...inProject(rest, PROJECT), '--project', PROJECT]),
  // 마이크가 먼 촬영본(brief 의 farMic)이면 받아쓰기 방식을 자동으로 바꾼다. 명령마다 --far 를 기억해 붙이지 않게
  async caption() {
    const far = ['pieces', 'verify'].includes(rest[0]) && !flag('far') && (await api('GET', '/api/workflow')).workflow.brief?.farMic;
    return tool('autocaption.mjs', [...inProject(rest, PROJECT), ...(far ? ['--far'] : []), '--project', PROJECT]);
  },
  look: () => tool('look.mjs', ['--project', PROJECT]),
  facemask: () => tool('facemask.mjs', [...rest, '--project', PROJECT]),
  sound: () => tool('sound.mjs', [...rest, '--project', PROJECT]),
  verify: () => tool('verify.mjs', [...rest, '--project', PROJECT]),
  shorts: () => tool('highlights.mjs', inProject(rest, optVal('from'))),
  // 모션그래픽: fx/mg_이름.html → fx/mg_이름.mp4
  mg() {
    const dir = path.join(PROJECTS_DIR, PROJECT, 'fx'), n = positional[0];
    if (!n) throw new Error('사용: mg <이름> --dur 초 [--cues JSON]');
    const size = optVal('size') || '1920x1080';
    return tool('html2video.mjs', [path.join(dir, `mg_${n}.html`), path.join(dir, `mg_${n}.mp4`), '--dur', optVal('dur') || '5', '--size', size, ...(optVal('cues') ? ['--cues', optVal('cues')] : [])]);
  },
  async fx() {
    const dir = path.join(PROJECTS_DIR, PROJECT, 'fx'), file = path.join(dir, 'fx.mjs');
    if (!fs.existsSync(file)) { fs.mkdirSync(dir, { recursive: true }); fs.copyFileSync(path.join(HERE, 'tools', 'fx.template.mjs'), file); return console.log(`✓ 연출 대본 틀을 만들었습니다: ${file}\n  대본을 채운 뒤 다시 fx 를 실행하세요.`); }
    const { openScript, cliOptions } = await import('./tools/fx.mjs');
    const S = await openScript(PROJECT, cliOptions(['', '', ...rest]));
    const mod = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
    await mod.default(S);
    const r = await S.apply('연출 대본 (fx/fx.mjs)');
    console.log(`✓ 연출 적용 ops ${r.count}개${r.skipped?.length ? `, 사용자가 고친 것 ${r.skipped.length}개는 그대로` : ''}${r.untimed?.length ? `, 대사를 못 찾아 건너뜀: ${r.untimed.join(', ')}` : ''}`);
    if (r.ops) console.log(JSON.stringify(r.ops, null, 1));
  },
  async wait() {
    const i = rest.indexOf('--timeout');
    const timeout = i >= 0 ? Number(rest[i + 1]) : 600;
    const r = await api('GET', `/api/agent/wait?timeout=${timeout}`);
    if (!r.requests.length) return console.log('(대기 시간 초과 — 새 요청 없음)');
    for (const q of r.requests) await api('POST', '/api/agent/claim', { id: q.id });
    const { project, missingMedia } = await api('GET', '/api/project');
    for (const q of r.requests) {
      console.log(`■ 요청 ${q.id}: ${q.text}`);
      console.log(`  맥락: 재생헤드 ${t2(q.context.playhead)}s · 선택 ${q.context.selection?.join(', ') || '없음'}`);
    }
    console.log('\n' + summarize(project, r.view, missingMedia));
    const { workflow } = await api('GET', '/api/workflow');
    console.log(`\n──── 브랜드 · 규칙 · 형식 · 지금 단계 ────\n${readGuide(project, workflow.stage).trim()}`);
    console.log(`\n완료 후: node cli.mjs --project ${project.name} reply <요청id> "한 일 요약" --done`);
  },
  async inbox() {
    for (const q of await api('GET', '/api/agent/requests')) {
      console.log(`${q.id}  [${q.status}]  ${q.text}`);
      for (const m of q.messages) console.log(`    ↳ ${m.text}`);
    }
  },
  async reply() {
    const [id, ...words] = positional;
    if (!id) throw new Error('요청 id 가 필요합니다');
    const status = flag('done') ? 'done' : flag('failed') ? 'failed' : undefined;
    const r = await api('POST', '/api/agent/reply', { id, text: words.join(' '), status });
    console.log(`✓ ${r.id} → ${r.status}`);
  },
};

const fn = commands[cmd];
const NO_PROJECT = ['help', 'projects', 'new', 'doctor', 'start', 'brand', 'shorts', 'fonts'];
if (fn && !NO_PROJECT.includes(cmd) && !PROJECT) { console.error(`✗ --project <이름> 을 붙이세요. 지금 있는 프로젝트: node cli.mjs projects`); process.exit(1); }
if (fn && !NO_PROJECT.includes(cmd)) {
  const info = await api('GET', '/api/info').catch(e => { console.error('✗', e.message); process.exit(1); });
  console.error(`[프로젝트: ${info.project}]`);
}
if (!fn) { console.error(`알 수 없는 명령: ${cmd}\n`); console.log(HELP); process.exit(1); }
Promise.resolve(fn()).catch(e => { console.error('✗', e.message); process.exit(1); });
