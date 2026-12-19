// 로컬 편집기 서버 — 의존성 없음. `node server.mjs [--project main] [--port 4870]`
// 역할: 정적 파일 · 미디어(Range) · 프로젝트 상태(ops 적용/저장/되돌리기) · SSE 동기화 · AI 요청함 · 내보내기
// 여러 프로젝트를 동시에 연다: 프로젝트마다 독립된 작업공간(상태·되돌리기·요청함·동기화·내보내기)을 둔다.
// 모든 프로젝트 범위 요청은 ?project=<이름> (또는 x-project 헤더)로 대상을 밝힌다 — 다른 프로젝트를 건드릴 수 없게.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { applyOps, describeOps, emptyProject, genId, projectDuration, findMedia, clipEnd } from './shared/ops.mjs';
import { buildRenderArgs, DENOISE_MODEL } from './render.mjs';
import { behindOn, matteKey, matteWindow, baseProject } from './shared/behind.mjs';
import { LEVEL_TARGET, MASTER_TARGET, masterOn } from './shared/voice.mjs';
import { audioChain, parseAudioAsset, SPEED_MIN, SPEED_MAX } from './shared/clip.mjs';
import { adoptAgentEdit } from './shared/fxmanifest.mjs';
import { PITCH_MAX } from './shared/dereverb.mjs';
import { ensureVoice, ensureVoices, voiceFile } from './dereverb.mjs';
import { STAGES, stageIndex, nextStage, stageChecks, canExport, emptyWorkflow, isVertical } from './shared/workflow.mjs';
import { PROJECTS_DIR, EXPORT_DIR, WORK_DIR, FONT_DIR } from './paths.mjs';
import { listUserFonts, fontsSignature } from './userfonts.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const PORT = Number(arg('port', process.env.EDITOR_PORT || 4870));
const LAST_FILE = path.join(PROJECTS_DIR, '.last-project');

function atomicWrite(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// 프로젝트 이름 = 폴더 이름. 경로 탈출·숨김 폴더 금지
function validName(n) {
  n = String(n ?? '').normalize('NFC').trim();
  if (!n || n.length > 60 || /[\/\\:*?"<>|]/.test(n) || n.startsWith('.')) throw new Error(`쓸 수 없는 프로젝트 이름: "${n}"`);
  return n;
}
const projectExists = n => fs.existsSync(path.join(PROJECTS_DIR, n, 'project.json'));
function listProjects() {
  return fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && projectExists(d.name))
    .map(d => {
      const file = path.join(PROJECTS_DIR, d.name, 'project.json');
      const p = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { name: d.name.normalize('NFC'), duration: projectDuration(p), media: p.media.length, canvas: `${p.canvas.width}x${p.canvas.height}`, updatedAt: fs.statSync(file).mtimeMs, open: workspaces.has(d.name.normalize('NFC')) };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
// 주소에 프로젝트가 없을 때 쓸 기본값: --project → 마지막으로 연 프로젝트 → main
function defaultProject() {
  const cli = arg('project');
  if (cli) return validName(cli);
  try { const last = fs.readFileSync(LAST_FILE, 'utf8').trim(); if (last && projectExists(last)) return last; } catch {}
  return 'main';
}
const rememberLast = name => { try { fs.writeFileSync(LAST_FILE, name); } catch {} };

// 화면 코드 버전: public/·shared/ 파일이 바뀐 채로 서버가 다시 켜지면, 열린 편집기 탭이 스스로 새로고침한다
const BUILD = (() => {
  const parts = [];
  for (const dir of ['public', 'public/js', 'public/css', 'shared']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir))) {
      const st = fs.statSync(path.join(ROOT, dir, f));
      if (st.isFile()) parts.push(`${dir}/${f}:${st.size}:${st.mtimeMs}`);
    }
  }
  let h = 0; for (const ch of parts.sort().join('|')) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
})();

// ---------- 미디어 공용 도구 ----------
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp']);
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.opus']);
const run = (cmd, a) => new Promise((resolve, reject) => execFile(cmd, a, { maxBuffer: 64 << 20 }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
// 프로세스 여러 개를 파이프로 잇는다 (앞 stdout → 뒤 stdin). 하나라도 실패하면 실패
function pipeChain(steps) {
  return new Promise((resolve, reject) => {
    const procs = steps.map(([cmd, a]) => spawn(cmd, a, { stdio: ['pipe', 'pipe', 'pipe'] }));
    let err = '', left = procs.length, failed = false;
    procs.forEach((pr, i) => {
      if (procs[i + 1]) { pr.stdout.pipe(procs[i + 1].stdin); procs[i + 1].stdin.on('error', () => {}); } else pr.stdout.resume();
      pr.stderr.on('data', d => { err = (err + d).slice(-4000); });
      pr.on('close', code => {
        if (code !== 0 && !failed) { failed = true; procs.forEach(q => q.kill('SIGKILL')); reject(new Error(`${steps[i][0]} 실패: ${err.slice(-800)}`)); }
        if (--left === 0 && !failed) resolve();
      });
    });
    procs[0].stdin.end();
  });
}
// 옮겨진 원본 찾기: '내 영상' 아래에서 이름이 같은 파일을 모은다 (이름 → [{file, size}]). 캐시·내보내기 폴더는 보지 않는다
const MEDIA_SEARCH_ROOT = WORK_DIR;
const SEARCH_SKIP = new Set(['node_modules', 'cache', 'exports', 'snapshots', 'vendor']);
async function findFilesByName(names) {
  const found = new Map();
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (!SEARCH_SKIP.has(e.name)) await walk(full); continue; }
      const name = e.name.normalize('NFC');
      if (!names.has(name)) continue;
      const st = await fsp.stat(full).catch(() => null);
      if (st) found.set(name, [...(found.get(name) || []), { file: full, size: st.size }]);
    }
  }
  await walk(MEDIA_SEARCH_ROOT);
  return found;
}
// 인물 마스크 도구(tools/matte.swift) — 처음 쓸 때·소스가 바뀌었을 때 컴파일
const MATTE_SRC = path.join(ROOT, 'tools', 'matte.swift'), MATTE_BIN = path.join(ROOT, 'tools', '.bin', 'matte');
let matteBinJob = null;
function matteBin() {
  const fresh = fs.existsSync(MATTE_BIN) && fs.statSync(MATTE_BIN).mtimeMs >= fs.statSync(MATTE_SRC).mtimeMs;
  if (fresh) return Promise.resolve(MATTE_BIN);
  return (matteBinJob ||= (async () => { fs.mkdirSync(path.dirname(MATTE_BIN), { recursive: true }); await run('swiftc', ['-O', MATTE_SRC, '-o', MATTE_BIN]); return MATTE_BIN; })().finally(() => { matteBinJob = null; }));
}
const behindClips = p => p.tracks.flatMap(t => t.clips).filter(behindOn);
const PROBE_VERSION = 4; // 예전 방식으로 읽은 미디어(회전·HDR 무시)는 프로젝트를 열 때 다시 읽는다

async function probe(file) {
  const out = JSON.parse(await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]));
  const v = out.streams.find(s => s.codec_type === 'video');
  const a = out.streams.find(s => s.codec_type === 'audio');
  const ext = path.extname(file).toLowerCase();
  const type = IMAGE_EXT.has(ext) ? 'image' : AUDIO_EXT.has(ext) || !v ? 'audio' : 'video';
  const [fn, fd] = (v?.avg_frame_rate || '0/1').split('/').map(Number);
  // 휴대폰 세로 영상은 가로로 저장되고 회전 정보(displaymatrix)만 붙는다 → 화면에 보이는 크기로 바꿔 기록
  const rotation = Number(v?.side_data_list?.find(s => s.rotation != null)?.rotation ?? v?.tags?.rotate ?? 0);
  const quarter = Math.abs(Math.round(rotation / 90)) % 2 === 1;
  return {
    type,
    duration: type === 'image' ? 0 : Number(out.format.duration || v?.duration || a?.duration || 0),
    width: (quarter ? v?.height : v?.width) || 0, height: (quarter ? v?.width : v?.height) || 0,
    rotation, probeVersion: PROBE_VERSION,
    fps: fd ? Math.round((fn / fd) * 100) / 100 : 0,
    hasAudio: !!a && type !== 'image',
    hdr: type === 'video' && ['arib-std-b67', 'smpte2084'].includes(v?.color_transfer), // 이미지는 변환 대상 아님
  };
}

function uniquePath(dir, name) {
  const base = path.basename(name).replace(/[\/\\:*?"<>|]/g, '_') || 'file';
  let p = path.join(dir, base), i = 1;
  const ext = path.extname(base), stem = base.slice(0, base.length - ext.length);
  while (fs.existsSync(p)) p = path.join(dir, `${stem} (${i++})${ext}`);
  return p;
}

// ffmpeg 실행 + 진행률 + 멈춤 감시(진행이 STALL_MS 동안 없으면 중단하고 오류로 알림 — 조용히 멈춰 있지 않게)
const STALL_MS = 90000;
const CHUNK_SEC = 120; // 내보내기 영상 구간 길이 (startExport)
// 서버가 꺼질 때 돌던 렌더도 같이 끈다 — 안 끄면 부모 잃은 ffmpeg 가 남아 CPU·파일을 붙잡는다(재시작 뒤 24분째 멈춘 렌더가 발견됨)
const children = new Set();
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => { for (const c of children) try { c.kill('SIGKILL'); } catch {} process.exit(0); });
function runFfmpeg(args, duration, onProgress) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args);
    children.add(proc); proc.on('close', () => children.delete(proc));
    let errBuf = '', last = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - last > STALL_MS) { proc.kill('SIGKILL'); reject(new Error(`ffmpeg 가 ${STALL_MS / 1000}초 동안 진행하지 않아 중단했습니다`)); }
    }, 5000);
    proc.stdout.on('data', d => {
      last = Date.now();
      const mm = /out_time_us=(\d+)/.exec(d.toString());
      if (mm && onProgress) onProgress(Math.min(1, Number(mm[1]) / 1e6 / duration));
    });
    proc.stderr.on('data', d => { last = Date.now(); errBuf += d; });
    proc.on('close', code => { clearInterval(watchdog); code === 0 ? resolve() : reject(new Error(errBuf.slice(-1500) || `ffmpeg 종료 코드 ${code}`)); });
  });
}

// 음량 측정 (ebur128). segs = [[시작, 끝], ...] 이면 그 구간만 이어 붙여 잰다. → { I(통합 LUFS), LRA, peak(dBFS) }
function measureLoudness(file, segs) {
  const fl = segs?.length
    ? `[0:a]asplit=${segs.length}${segs.map((_, i) => `[s${i}]`).join('')};${segs.map(([a, b], i) => `[s${i}]atrim=${a.toFixed(3)}:${b.toFixed(3)},asetpts=PTS-STARTPTS[t${i}]`).join(';')};${segs.map((_, i) => `[t${i}]`).join('')}concat=n=${segs.length}:v=0:a=1,ebur128=peak=true[o]`
    : '[0:a]ebur128=peak=true[o]';
  return new Promise((resolve, reject) => execFile('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-filter_complex', fl, '-map', '[o]', '-f', 'null', '-'], { maxBuffer: 64 << 20 }, (e, out, err) => {
    if (e) return reject(new Error(String(err).slice(-800)));
    const sum = String(err).slice(String(err).lastIndexOf('Summary:'));
    const g = re => { const m = re.exec(sum); return m ? Number(m[1]) : NaN; };
    resolve({ I: g(/I:\s+(-?[\d.]+|-inf) LUFS/), LRA: g(/LRA:\s+([\d.]+) LU/), peak: g(/Peak:\s+(-?[\d.]+|-inf) dBFS/) });
  }));
}

// ---------- HTTP 공용 도구 ----------
const MIME = { '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.opus': 'audio/ogg' };

function json(res, code, data) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function body(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : {};
}
function serveFile(req, res, file, cache = 'no-cache') {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
    if (range) {
      const start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
      const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1, 'cache-control': cache });
      fs.createReadStream(file, { start, end }).pipe(res);
    } else {
      res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'accept-ranges': 'bytes', 'cache-control': cache });
      fs.createReadStream(file).pipe(res);
    }
  });
}

// =====================================================================
// 프로젝트 작업공간 — 프로젝트 하나의 모든 상태와 기능. 프로젝트끼리는 아무것도 공유하지 않는다.
// =====================================================================
function createWorkspace(NAME) {
  const PDIR = path.join(PROJECTS_DIR, NAME);
  const DIRS = { media: path.join(PDIR, 'media'), cache: path.join(PDIR, 'cache'), text: path.join(PDIR, 'cache', 'text'), exports: path.join(PDIR, 'exports'), snaps: path.join(PDIR, 'snapshots') };
  for (const d of [PDIR, ...Object.values(DIRS)]) fs.mkdirSync(d, { recursive: true });
  const PROJECT_FILE = path.join(PDIR, 'project.json');
  const AGENT_FILE = path.join(PDIR, 'agent-requests.json');
  // 제작 단계 상태 — 프로젝트마다 workflow.json
  const WORKFLOW_FILE = path.join(PDIR, 'workflow.json');
  let workflow = fs.existsSync(WORKFLOW_FILE) ? { ...emptyWorkflow(), ...JSON.parse(fs.readFileSync(WORKFLOW_FILE, 'utf8')) } : emptyWorkflow();
  const saveWorkflow = next => { workflow = next; atomicWrite(WORKFLOW_FILE, JSON.stringify(workflow, null, 1)); broadcast('workflow', workflow); };
  const workflowView = () => ({ workflow, stages: STAGES, checks: stageChecks(workflow.stage, project, workflow) });

  // ---------- 상태 ----------
  let project = fs.existsSync(PROJECT_FILE) ? JSON.parse(fs.readFileSync(PROJECT_FILE, 'utf8')) : emptyProject(NAME);
  let requests = fs.existsSync(AGENT_FILE) ? JSON.parse(fs.readFileSync(AGENT_FILE, 'utf8')) : [];
  const undoStack = [], redoStack = [];
  const activity = []; // {seq, author, summary, time}
  let seq = 0;
  let view = { playhead: 0, selection: [] }; // UI가 보고하는 현재 화면 상태 (에이전트가 "이 클립" 해석에 사용)
  let agentLastSeen = 0, agentWaiting = 0;
  let lastDebug = null; // 브라우저가 보고한 최근 소리 진단
  const assetStamp = {}; // mediaId → 썸네일 생성 시각 (캐시 무효화용)
  let exportJob = null;

  const saveProject = () => atomicWrite(PROJECT_FILE, JSON.stringify(project, null, 2));
  const saveRequests = () => atomicWrite(AGENT_FILE, JSON.stringify(requests, null, 2));
  saveProject();

  // ---------- SSE (이 프로젝트를 보는 탭에만) ----------
  const clients = new Set();
  function broadcast(event, data) {
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of clients) res.write(msg);
  }
  setInterval(() => clients.size && broadcast('ping', { agent: agentStatus() }), 5000);

  function agentStatus() {
    return { online: agentWaiting > 0 || Date.now() - agentLastSeen < 15000, waiting: agentWaiting > 0, pending: requests.filter(r => r.status === 'pending').length };
  }

  // 모든 편집이 지나는 유일한 지점
  function commit(ops, author = 'user', note) {
    const { project: next, results } = applyOps(project, ops);
    const summary = note || describeOps(ops, ops.some(o => o.op === 'delete') ? project : next);
    undoStack.push({ project, summary, author });
    if (undoStack.length > 200) undoStack.shift();
    redoStack.length = 0;
    if (author === 'agent') adoptAgentEdit(PDIR, project, next); // 도구가 바꾼 연출 클립은 '사용자 편집'으로 보호하지 않게
    project = next;
    saveProject();
    const entry = { seq: ++seq, author, summary, time: Date.now(), touched: touchedIds(ops, results) };
    activity.push(entry);
    if (activity.length > 300) activity.shift();
    broadcast('project', { project, activity: entry });
    return { project, results, activity: entry };
  }
  function touchedIds(ops, results) {
    const ids = new Set();
    ops.forEach((op, i) => {
      for (const id of [op.id, ...(op.ids || []), ...String(results[i] ?? '').split(',')]) if (id && /^c_/.test(id)) ids.add(id);
    });
    return [...ids];
  }
  function historyStep(from, to, author, label) {
    const h = from.pop();
    if (!h) throw new Error(`${label}할 작업이 없습니다`);
    to.push({ project, summary: h.summary, author: h.author });
    if (author === 'agent') adoptAgentEdit(PDIR, project, h.project);
    project = { ...h.project, version: project.version + 1 };
    saveProject();
    const entry = { seq: ++seq, author, summary: `${label}: ${h.summary}`, time: Date.now(), touched: [] };
    activity.push(entry);
    broadcast('project', { project, activity: entry });
    return { project, activity: entry };
  }

  // ---------- 미디어 ----------
  // 소재 경로 저장 규칙(한 곳): 프로젝트 폴더 기준 상대 경로. 한글 폴더명은 NFC/NFD 표기가 섞여 있으면 다른 폴더로 계산되므로 둘 다 NFC로 맞춘 뒤 계산한다.
  const relMediaPath = file => path.relative(PDIR.normalize('NFC'), path.resolve(file).normalize('NFC'));
  const resolveMedia = m => (path.isAbsolute(m.path) ? m.path : path.join(PDIR, m.path)); // 원본 파일
  // HDR(아이폰 HLG/Dolby Vision) 원본은 브라우저(톤 매핑)와 ffmpeg(톤 매핑 없음)가 서로 다른 색으로 보여준다.
  // → SDR 편집용 사본을 만들어 미리보기·썸네일·정지 화면·내보내기가 전부 같은 픽셀을 쓰게 한다.
  const sdrProxyPath = m => path.join(DIRS.cache, `${m.id}.sdr.mov`);
  const mediaFile = m => (m.hdr && fs.existsSync(sdrProxyPath(m)) ? sdrProxyPath(m) : resolveMedia(m)); // 디코딩에 쓰는 파일
  async function ensureSdrProxy(m) {
    if (!m.hdr || fs.existsSync(sdrProxyPath(m))) return;
    if (process.platform !== 'darwin') { console.warn('[hdr] SDR 변환은 macOS(avconvert)에서만 지원 — 원본 사용'); return; }
    const tmp = sdrProxyPath(m).replace('.sdr.mov', '.sdr.tmp.mov');
    console.log(`[${NAME}] SDR 편집용 사본 생성:`, m.name);
    await run('avconvert', ['-s', resolveMedia(m), '-p', 'Preset1920x1080', '-o', tmp, '--replace']);
    fs.renameSync(tmp, sdrProxyPath(m));
  }

  // 원본을 못 찾는 소재 — 소재 폴더를 옮기면 생긴다. 이름·크기가 같은 파일이 딱 하나면 그 위치로 다시 연결한다(여럿이면 프로젝트 안 사본만).
  // 예전엔 아무 표시 없이 미리보기 영상이 안 뜨고 소리가 멈췄다(소재 폴더를 '영상 프로젝트/'로 옮긴 뒤, 2026-10-30).
  // 프로젝트를 열 때·화면이 소재를 못 받을 때 돈다. 그래도 못 찾은 소재는 화면에 '원본 없음'으로 알린다
  const missingMedia = () => project.media.filter(m => !fs.existsSync(resolveMedia(m))).map(m => m.id);
  let relinkJob = null, relinkedAt = 0;
  function relinkMissingMedia() {
    if (relinkJob) return relinkJob;
    if (Date.now() - relinkedAt < 10000 || !missingMedia().length) return Promise.resolve();
    relinkJob = (async () => {
      const lost = missingMedia().map(id => findMedia(project, id));
      const found = await findFilesByName(new Set(lost.map(m => path.basename(m.path).normalize('NFC'))));
      const ops = [];
      for (const m of lost) {
        const hits = (found.get(path.basename(m.path).normalize('NFC')) || []).filter(f => m.size == null || f.size === m.size);
        const own = hits.filter(f => f.file.normalize('NFC').startsWith(PDIR.normalize('NFC') + path.sep)); // 여럿이면 프로젝트 안 사본 (프로젝트와 함께 움직인다)
        const pick = hits.length === 1 ? hits[0] : own.length === 1 ? own[0] : null;
        if (pick) ops.push({ op: 'addMedia', media: { id: m.id, path: relMediaPath(pick.file) } });
      }
      if (ops.length) commit(ops, 'system', `원본 위치가 바뀐 소재 ${ops.length}개 다시 연결`);
      const still = missingMedia();
      if (still.length) console.warn(`[${NAME}] 원본을 못 찾는 소재:`, still.map(id => findMedia(project, id).name).join(', '));
      broadcast('missing', still);
    })().finally(() => { relinkJob = null; relinkedAt = Date.now(); });
    return relinkJob;
  }
  // 디코딩할 파일을 돌려준다 — 없으면 옮겨졌는지 먼저 찾아본다 (미리보기 영상·소리 사본이 거치는 통로)
  async function locateMedia(m) {
    if (!fs.existsSync(mediaFile(m))) await relinkMissingMedia();
    return mediaFile(findMedia(project, m.id) || m);
  }

  async function reprobeOutdatedMedia() {
    await relinkMissingMedia();
    // 예전에 절대 경로로 저장된 소재를 상대 경로로 바꾼다 (registerMedia 와 같은 규칙)
    const rel = project.media.filter(m => path.isAbsolute(m.path) && fs.existsSync(m.path)).map(m => ({ op: 'addMedia', media: { id: m.id, path: relMediaPath(m.path) } }));
    if (rel.length) commit(rel, 'system', `소재 경로를 상대 경로로 변환 ${rel.length}개`);
    const ops = [];
    for (const m of project.media) {
      if (m.probeVersion === PROBE_VERSION || !fs.existsSync(resolveMedia(m))) continue;
      try { ops.push({ op: 'addMedia', media: { id: m.id, ...(await probe(resolveMedia(m))) } }); }
      catch (e) { console.warn('[reprobe]', m.name, e.message); }
    }
    if (ops.length) commit(ops, 'system', `미디어 정보 갱신 (회전·HDR 반영) ${ops.length}개`);
    // 예전에 가져온 미디어에 없는 캐시(SDR 사본·오디오 사본 등)를 채운다
    for (const m of project.media) {
      const need = (m.hdr && !fs.existsSync(sdrProxyPath(m))) || (m.hasAudio && ['audio.m4a', 'audio.webm'].some(k => !fs.existsSync(path.join(DIRS.cache, `${m.id}.${k}`)))) || (m.type === 'video' && !fs.existsSync(path.join(DIRS.cache, `${m.id}.sprite.jpg`)));
      if (need && fs.existsSync(resolveMedia(m))) generateAssets(findMedia(project, m.id)).catch(e => console.warn('[assets]', e.message));
    }
  }

  async function generateAssets(m) {
    await ensureSdrProxy(m).catch(e => console.warn('[hdr]', e.message));
    const file = mediaFile(m), c = DIRS.cache, jobs = [];
    if (m.type === 'video' || m.type === 'image') {
      jobs.push(run('ffmpeg', ['-y', '-v', 'error', ...(m.type === 'video' ? ['-ss', String(Math.min(1, m.duration * 0.1))] : []), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', path.join(c, `${m.id}.thumb.jpg`)]));
    }
    if (m.type === 'video') {
      const N = 24;
      jobs.push(run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vf', `fps=${N}/${Math.max(0.1, m.duration)},scale=-2:80,tile=${N}x1`, '-frames:v', '1', path.join(c, `${m.id}.sprite.jpg`)]));
    }
    if (m.hasAudio) {
      // 미리보기 소리용 가벼운 오디오 사본 (브라우저 Web Audio 가 디코딩)
      // AAC(m4a): Safari 등 / Opus(webm): AAC 코덱이 없는 Electron 계열(VS Code 내장 브라우저 등). 브라우저가 되는 쪽을 쓴다
      jobs.push(run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vn', '-map', '0:a:0', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', path.join(c, `${m.id}.audio.m4a`)]));
      jobs.push(run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '128k', '-ac', '2', path.join(c, `${m.id}.audio.webm`)]));
      jobs.push(run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=1600x80:colors=0x63d6a8', '-frames:v', '1', path.join(c, `${m.id}.wave.png`)]));
    }
    const settled = await Promise.allSettled(jobs);
    settled.filter(s => s.status === 'rejected').forEach(s => console.warn('[assets]', s.reason.message.slice(0, 200)));
    // 썸네일은 편집 이력이 아니므로 commit 하지 않고 알림만 보낸다 (되돌리기 대상에서 제외)
    assetStamp[m.id] = Date.now();
    broadcast('assets', assetStamp);
  }

  async function registerMedia(file, name, author, inPlace) {
    const info = await probe(file);
    // 원래 위치 유지 소재도 프로젝트 폴더 기준 상대 경로로 저장한다 — 작업 폴더째 옮기거나 다른 컴퓨터에서 풀어도 소재를 찾게
    const m = { id: genId('m'), name, path: relMediaPath(file), inPlace: !!inPlace, ...info, size: fs.statSync(file).size };
    commit([{ op: 'addMedia', media: m }], author);
    generateAssets(m).catch(e => console.warn('[assets]', e.message));
    return m;
  }

  // ---------- 내보내기 / 스냅샷 ----------
  const textPngPath = key => path.join(DIRS.text, `${key}.png`);
  // 글씨 그림의 이름은 글꼴 '이름'으로 정해진다. 파일을 넣거나 빼거나 새 판으로 바꾸면 이름이 같아도 모양이 달라지므로,
  // 그때는 구워 둔 그림을 지워 다시 굽게 한다 (없을 때 대체 글꼴로 구운 그림이 나중까지 남지 않게)
  const fontSigFile = path.join(DIRS.text, '.fonts');
  const dropStaleText = () => {
    const sig = fontsSignature(), old = fs.existsSync(fontSigFile) ? fs.readFileSync(fontSigFile, 'utf8') : '';
    if (sig === old) return;
    for (const f of fs.readdirSync(DIRS.text)) if (f.endsWith('.png')) fs.rmSync(path.join(DIRS.text, f), { force: true });
    fs.writeFileSync(fontSigFile, sig);
  };

  // ---------- 인물 뒤로 글씨 마스크 (shared/behind.mjs) ----------
  // 글씨 구간의 영상 트랙만 렌더 → 프레임마다 맥 Vision 인물 마스크 → 내보내기용 회색 mp4 + 미리보기용 알파 webm
  // 미리보기용은 프레임별 PNG(알파 = 마스크, 절반 해상도) — 투명 webm 은 VS Code 내장 브라우저에서 안 읽혀 글씨가 사람 앞에 그려졌다
  const voicePath = (id, level) => voiceFile(DIRS.cache, id, level); // 울림 제거 소리 (dereverb.mjs)
  const mattePath = (key, ext = 'mp4') => path.join(DIRS.cache, `matte_${key}.${ext}`);
  const matteDir = key => path.join(DIRS.cache, `matte_${key}`);
  const matteReady = key => fs.existsSync(mattePath(key)) && fs.existsSync(path.join(matteDir(key), 'done'));
  const matteJobs = new Map();
  function ensureMatte(p, clip) {
    const key = matteKey(p, clip);
    if (matteReady(key)) return Promise.resolve(key);
    if (!matteJobs.has(key)) matteJobs.set(key, makeMatte(p, clip, key).finally(() => matteJobs.delete(key)));
    return matteJobs.get(key);
  }
  async function makeMatte(p, clip, key) {
    const bin = await matteBin();
    const [a, b] = matteWindow(clip);
    const { width: W, height: H, fps } = p.canvas;
    const base = mattePath(key, 'base.tmp.mp4'), outV = mattePath(key, 'tmp.mp4'), dir = matteDir(key);
    fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
    const { args } = buildRenderArgs(baseProject(p, clip), { from: a, to: b, resolveMedia: mediaFile, textPngPath, output: base, streams: 'video' });
    try {
      await run('ffmpeg', args.filter((x, i, all) => !(x === '-progress' || all[i - 1] === '-progress')));
      await pipeChain([
        ['ffmpeg', ['-v', 'error', '-i', base, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']],
        [bin, [String(W), String(H)]],
        ['ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${W}x${H}`, '-r', String(fps), '-i', '-',
          '-filter_complex', `[0]split[a][b];[b]scale=${Math.round(W / 4) * 2}:${Math.round(H / 4) * 2},split[b1][b2];[b1]lut=y=255[w];[w][b2]alphamerge,format=rgba[al]`,
          '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', '-f', 'mp4', outV,
          '-map', '[al]', '-start_number', '0', path.join(dir, 'f%04d.png')]],
      ]);
      fs.renameSync(outV, mattePath(key));
      fs.writeFileSync(path.join(dir, 'done'), String(fs.readdirSync(dir).filter(f => f.endsWith('.png')).length));
    } finally { for (const f of [base, outV]) fs.rmSync(f, { force: true }); }
    return key;
  }
  const ensureMattesAt = async (p, a, b) => { for (const c of behindClips(p)) { const [s0, s1] = matteWindow(c); if (s0 < b && s1 > a) await ensureMatte(p, c); } };

  // 내보내기 = ① 소리만 렌더 → ② 영상만 렌더 → ③ 재인코딩 없이 합치기
  // (입력이 수십 개인 한 그래프에서 영상·소리를 동시에 처리하면 ffmpeg 스케줄러가 서로를 기다리며 멈출 수 있다)
  function startExport(author) {
    if (exportJob?.running) throw new Error('이미 내보내는 중입니다');
    const d = new Date(), two = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}`; // 한국 시각 (예: 2026-10-20_1712)
    const output = path.join(EXPORT_DIR, `[${isVertical(project) ? '쇼츠' : '롱폼'}] ${project.name}_${stamp}.mp4`);
    const tmpBase = path.join(DIRS.cache, `export_${stamp}`);
    const tmpA = `${tmpBase}.audio.tmp.m4a`, tmpV = `${tmpBase}.video.tmp.mp4`;
    const snap = structuredClone(project); // 내보내는 도중 편집해도 결과가 섞이지 않게
    const opts = { resolveMedia: mediaFile, textPngPath, mattePath: key => mattePath(key), voicePath };
    // 영상은 구간(약 120초, 프레임 칸에 맞춤)으로 나눠 렌더해 이어 붙인다 — 자막·연출이 수백 개인 긴 영상을
    // ffmpeg 한 번에 넣으면 입력 수백 개가 동시에 열려 자원 한도로 실패한다.
    // 구간마다 그 구간에 걸친 클립만 연다. 경계에 걸친 전환·줌은 render.mjs 가 구간 중간부터 그리는 식으로 이어진다.
    const total = projectDuration(snap), fps = snap.canvas.fps, N = Math.round(CHUNK_SEC * fps);
    const chunks = [];
    for (let k = 0; k * N / fps < total - 1e-6; k++) chunks.push([(k * N) / fps, Math.min(total, ((k + 1) * N) / fps)]);
    const parts = chunks.map((_, i) => `${tmpBase}.part${i}.tmp.mp4`);
    const buildVideos = () => chunks.map(([a, b], i) => buildRenderArgs(snap, { ...opts, from: a, to: b, output: parts[i], streams: 'video' }));
    let videos = buildVideos();
    const missing = videos.reduce((n, v) => n + v.missing.length, 0);
    if (missing) throw new Error(`텍스트 렌더 캐시가 없습니다 (${missing}개). 편집기 화면을 브라우저에 열어두면 자동 생성됩니다.`);
    const video = { duration: total };
    const job = { id: genId('x'), running: true, progress: 0, stage: '소리', output, author, startedAt: Date.now(), error: null };
    exportJob = job;
    const report = (base, span, stage) => p => { job.progress = Math.min(0.99, base + p * span); job.stage = stage; broadcast('export', job); };
    (async () => {
      await ensureVoices(snap, DIRS.cache, mediaFile);
      const audio = buildRenderArgs(snap, { ...opts, output: tmpA, streams: 'audio' });
      await runFfmpeg(audio.args.filter(a => a !== '-progress' && a !== 'pipe:1'), audio.duration);
      // 인물 뒤로 글씨: 마스크가 없으면 먼저 만들고 영상 렌더 인자를 다시 짠다 (마스크가 있어야 사람 뒤로 그린다)
      if (behindClips(snap).some(c => !matteReady(matteKey(snap, c)))) { report(0.05, 0, '인물 마스크')(0); await ensureMattesAt(snap, 0, total); videos = buildVideos(); }
      report(0.05, 0, '영상')(0);
      for (let i = 0; i < videos.length; i++) {
        const [a, b] = chunks[i];
        await runFfmpeg(videos[i].args, videos[i].duration, report(0.05 + (0.88 * a) / total, (0.88 * (b - a)) / total, `영상 ${i + 1}/${videos.length}`));
      }
      const list = `${tmpBase}.parts.tmp.txt`;
      fs.writeFileSync(list, parts.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
      await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', tmpV], total);
      fs.rmSync(list, { force: true });
      report(0.95, 0, '합치기')(0);
      await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpV, '-i', tmpA, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-movflags', '+faststart', '-progress', 'pipe:1', output], video.duration);
      job.progress = 1;
    })().catch(e => { job.error = e.message; }).finally(() => {
      for (const f of [tmpA, tmpV, ...parts]) fs.rmSync(f, { force: true });
      job.running = false;
      broadcast('export', job);
      activity.push({ seq: ++seq, author, summary: job.error ? '내보내기 실패' : `내보내기 완료: ${path.basename(output)}`, time: Date.now(), touched: [] });
      saveWorkflow({ ...workflow, exports: [...(workflow.exports || []), { file: output, version: snap.version, at: Date.now(), error: job.error || undefined }] });
    });
    broadcast('export', job);
    return job;
  }

  // ---------- 음량 (shared/voice.mjs) ----------
  // 소리만 wav 로 렌더해 잰다. voice/master = false 면 그 보정을 뺀 소리, onlyVoice 면 목소리 보정 트랙만
  async function renderedLoudness(p, { voice = true, master = true, onlyVoice = false, segs } = {}) {
    const q = structuredClone(p);
    if (onlyVoice) for (const t of q.tracks) if (!t.voice) t.muted = true;
    const tmp = path.join(DIRS.cache, `loudness_${genId('m')}.wav`);
    await ensureVoices(q, DIRS.cache, mediaFile);
    const { args } = buildRenderArgs(q, { resolveMedia: mediaFile, textPngPath, voicePath, output: tmp, streams: 'audio', voice, master });
    args.splice(args.indexOf('-c:a'), 4, '-c:a', 'pcm_s16le');
    try { await runFfmpeg(args, projectDuration(q)); return await measureLoudness(tmp, segs); }
    finally { fs.rmSync(tmp, { force: true }); }
  }
  // 목소리 보정 트랙의 클립을 원본 파일별로 모아 잰다 (보정·최종 음량 빼고, 지금 클립 볼륨 그대로)
  async function voiceLoudnessByMedia(p) {
    const groups = new Map();
    for (const t of p.tracks.filter(t => t.voice && !t.muted)) for (const c of t.clips) {
      if (c.type !== 'video' && c.type !== 'audio') continue;
      if (!groups.has(c.mediaId)) groups.set(c.mediaId, []);
      groups.get(c.mediaId).push([c.start, clipEnd(c)]);
    }
    const out = [];
    for (const [mediaId, segs] of groups) {
      segs.sort((a, b) => a[0] - b[0]);
      const r = await renderedLoudness(p, { voice: false, master: false, onlyVoice: true, segs });
      out.push({ mediaId, name: findMedia(p, mediaId)?.name, seconds: Math.round(segs.reduce((n, [a, b]) => n + b - a, 0) * 10) / 10, ...r });
    }
    return out;
  }
  // 음량 자동 맞춤: level = 목소리 소스별 통합 음량을 LEVEL_TARGET 으로(클립 볼륨), normalize = 완성본을 target 으로(최종 음량 gain)
  // 둘 다 없으면 재기만 한다. UI 버튼과 CLI(loudness)가 이 한 함수를 쓴다.
  async function audioLoudness({ level = false, normalize = false, target = MASTER_TARGET, author = 'user' } = {}) {
    const report = { target, levelTarget: LEVEL_TARGET };
    const voiceTracks = project.tracks.filter(t => t.voice);
    if (level || !normalize) report.media = voiceTracks.length ? await voiceLoudnessByMedia(project) : [];
    if (level) {
      if (!voiceTracks.length) throw new Error('목소리 보정을 켠 트랙이 없습니다 (트랙 이름 옆 🎙 버튼)');
      const ops = [];
      for (const m of report.media) {
        if (!Number.isFinite(m.I)) continue;
        const k = 10 ** ((LEVEL_TARGET - m.I) / 20);
        m.gainDb = Math.round((LEVEL_TARGET - m.I) * 10) / 10;
        for (const t of voiceTracks) for (const c of t.clips) if (c.mediaId === m.mediaId) ops.push({ op: 'update', id: c.id, set: { volume: Math.round(Math.min(4, (c.volume ?? 1) * k) * 1000) / 1000 } });
      }
      if (ops.length) commit(ops, author, `목소리 소스 음량 맞춤 (${report.media.map(m => `${m.name} ${m.gainDb > 0 ? '+' : ''}${m.gainDb}dB`).join(', ')})`);
    }
    report.before = await renderedLoudness(project, { master: false });
    if (normalize) {
      if (!Number.isFinite(report.before.I)) throw new Error('소리가 없어 음량을 맞출 수 없습니다');
      let gain = target - report.before.I;
      commit([{ op: 'setAudio', gain }], author, `최종 음량 ${gain > 0 ? '+' : ''}${gain.toFixed(1)}dB (완성본 ${target} LUFS)`);
      report.after = await renderedLoudness(project);
      if (Math.abs(report.after.I - target) > 0.3) { // 리미터가 깎은 만큼 한 번 더 보정
        gain = project.audio.gain + (target - report.after.I);
        commit([{ op: 'setAudio', gain }], author, `최종 음량 ${gain > 0 ? '+' : ''}${gain.toFixed(1)}dB (완성본 ${target} LUFS)`);
        report.after = await renderedLoudness(project);
      }
    } else if (masterOn(project)) report.after = await renderedLoudness(project);
    report.gain = project.audio?.gain ?? null;
    return report;
  }

  async function snapshot(t) {
    const fps = project.canvas.fps;
    const output = path.join(DIRS.snaps, `snap_${t.toFixed(2)}_${Date.now()}.png`);
    await relinkMissingMedia();
    await ensureMattesAt(project, t, t + 1 / fps);
    const { args, missing } = buildRenderArgs(project, { from: t, to: t + 1 / fps, resolveMedia: mediaFile, textPngPath, mattePath: key => mattePath(key), output, snapshot: true });
    await run('ffmpeg', args);
    return { path: output, missing };
  }

  // ---------- AI 에이전트 요청함 ----------
  function updateRequest(id, fn) {
    const r = requests.find(x => x.id === id);
    if (!r) throw new Error(`요청 없음: ${id}`);
    fn(r);
    agentLastSeen = Date.now();
    saveRequests();
    broadcast('agent', { requests: requests.slice(-100), status: agentStatus() });
    return r;
  }
  // 에이전트 롱폴링: 대기 중인 요청이 생길 때까지 응답을 보류
  const waiters = new Set();
  function wakeWaiters() {
    const pending = requests.filter(r => r.status === 'pending');
    if (!pending.length) return;
    for (const w of waiters) w(pending);
    waiters.clear();
  }
  const findMediaByPath = p => project.media.some(m => resolveMedia(m) === p);

  const routes = {
    // missingMedia: 원본 파일이 없는 소재 — 캐시 사본으로 당장은 돌아가도 캐시가 없으면 깨지므로 드러낸다
    'GET /api/project': async () => { await relinkMissingMedia(); return { project, agent: agentStatus(), exportJob, missingMedia: missingMedia() }; },
    'GET /api/activity': () => activity.slice(-100),
    'GET /api/view': () => view,
    'POST /api/view': b => { view = { playhead: Number(b.playhead) || 0, selection: Array.isArray(b.selection) ? b.selection : [] }; return { ok: true }; },
    'POST /api/ops': b => commit(b.ops, b.author === 'agent' ? 'agent' : 'user', b.note),
    'POST /api/undo': b => historyStep(undoStack, redoStack, b.author || 'user', '되돌리기'),
    'POST /api/redo': b => historyStep(redoStack, undoStack, b.author || 'user', '다시 실행'),
    'GET /api/history': () => ({ undo: undoStack.map(h => h.summary).slice(-30), redo: redoStack.map(h => h.summary).slice(-30) }),
    'POST /api/import-path': async b => {
      const src = path.resolve(String(b.path || ''));
      if (!fs.existsSync(src)) throw new Error(`파일 없음: ${src}`);
      if (b.copy) {
        const dest = uniquePath(DIRS.media, path.basename(src));
        await fsp.copyFile(src, dest);
        return registerMedia(dest, path.basename(src), b.author || 'user', false);
      }
      return registerMedia(src, path.basename(src), b.author || 'user', true);
    },
    'POST /api/textcache/missing': b => (dropStaleText(), { missing: (b.keys || []).filter(k => /^[0-9a-f]{16}$/.test(k) && !fs.existsSync(textPngPath(k))) }),
    'POST /api/export': b => {
      if (!b.force && !canExport(project, workflow)) throw new Error('아직 검증을 통과하지 않았어요. 검은 화면이나 빠진 자막을 먼저 확인해야 합니다.');
      return startExport(b.author || 'user');
    },
    // 제작 순서 (shared/workflow.mjs). stage done = 지금 단계 확인을 모두 통과해야 다음으로 간다
    'GET /api/workflow': () => workflowView(),
    'POST /api/workflow': b => {
      const next = { ...workflow };
      if (b.brief) next.brief = { ...next.brief, ...b.brief };
      if (b.verify !== undefined) next.verify = b.verify;
      if (b.go) { if (stageIndex(b.go) < 0) throw new Error(`없는 단계: ${b.go}`); next.stage = b.go; }
      saveWorkflow(next);
      if (b.done) {
        const fails = stageChecks(workflow.stage, project, workflow).filter(c => c.must && !c.ok);
        if (fails.length) return { ...workflowView(), blocked: fails.map(c => c.text) };
        const to = nextStage(workflow.stage);
        if (to) saveWorkflow({ ...workflow, stage: to.id });
      }
      return workflowView();
    },
    'GET /api/export': () => exportJob,
    'GET /api/exports': () => fs.readdirSync(EXPORT_DIR).filter(f => f.includes(` ${project.name}_`) && f.endsWith('.mp4')).map(f => ({ name: f, path: path.join(EXPORT_DIR, f), size: fs.statSync(path.join(EXPORT_DIR, f)).size })),
    'POST /api/reveal': b => {
      const target = b.path === 'project' ? PDIR : String(b.path);
      if (!target.startsWith(PDIR) && !findMediaByPath(target)) throw new Error('프로젝트 밖 경로는 열 수 없습니다');
      execFile('open', ['-R', target]);
      return { ok: true };
    },
    'POST /api/snapshot': b => snapshot(Number(b.t) || 0),
    'POST /api/audio/loudness': b => audioLoudness({ level: !!b.level, normalize: !!b.normalize, target: Number.isFinite(Number(b.target)) && b.target != null ? Number(b.target) : MASTER_TARGET, author: b.author === 'agent' ? 'agent' : 'user' }),
    'POST /api/debug': b => { lastDebug = b; console.log(`[${NAME}] [client-audio]`, JSON.stringify(b)); return { ok: true }; },
    'GET /api/debug': () => lastDebug,
    'GET /api/info': () => ({ project: NAME, projectDir: PDIR, projectFile: PROJECT_FILE, port: PORT, duration: projectDuration(project) }),

    'GET /api/agent/requests': () => requests.slice(-100),
    'GET /api/agent/status': () => agentStatus(),
    'POST /api/agent/request': b => {
      const text = String(b.text || '').trim();
      if (!text) throw new Error('요청 내용이 비었습니다');
      const r = { id: genId('r'), text, context: { playhead: view.playhead, selection: view.selection, ...(b.context || {}) }, status: 'pending', createdAt: Date.now(), messages: [] };
      requests.push(r);
      saveRequests();
      broadcast('agent', { requests: requests.slice(-100), status: agentStatus() });
      wakeWaiters();
      return r;
    },
    'POST /api/agent/claim': b => updateRequest(b.id, r => { r.status = 'working'; r.claimedAt = Date.now(); }),
    'POST /api/agent/reply': b => updateRequest(b.id, r => {
      if (b.text) r.messages.push({ from: 'agent', text: String(b.text), time: Date.now() });
      if (b.status) r.status = b.status; // working | done | failed
    }),
    'POST /api/agent/cancel': b => updateRequest(b.id, r => { r.status = 'cancelled'; }),
  };

  // 라우트 표로 처리할 수 없는 요청들 (스트리밍·업로드·파일). 처리했으면 true
  async function handle(req, res, url, p) {
    if (p === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ build: BUILD, projectName: NAME, project, assets: assetStamp, missing: missingMedia(), agent: agentStatus(), exportJob, requests: requests.slice(-100), activity: activity.slice(-100), workflow })}\n\n`);
      clients.add(res);
      rememberLast(NAME);
      req.on('close', () => clients.delete(res));
      return true;
    }
    if (p === '/api/agent/wait') {
      agentLastSeen = Date.now();
      const timeout = Math.min(3600, Number(url.searchParams.get('timeout') || 600)) * 1000;
      const pending = requests.filter(r => r.status === 'pending');
      if (pending.length) { json(res, 200, { requests: pending, view }); return true; }
      agentWaiting++;
      broadcast('agent', { requests: requests.slice(-100), status: agentStatus() });
      let done = false;
      const finish = data => {
        if (done) return; done = true;
        agentWaiting = Math.max(0, agentWaiting - 1); agentLastSeen = Date.now();
        clearTimeout(timer); waiters.delete(finish);
        json(res, 200, { requests: data, view });
        broadcast('agent', { requests: requests.slice(-100), status: agentStatus() });
      };
      const timer = setTimeout(() => finish([]), timeout);
      waiters.add(finish);
      req.on('close', () => { if (!done) { done = true; agentWaiting = Math.max(0, agentWaiting - 1); clearTimeout(timer); waiters.delete(finish); broadcast('agent', { requests: requests.slice(-100), status: agentStatus() }); } });
      return true;
    }
    if (req.method === 'POST' && p === '/api/import') {
      const name = decodeURIComponent(req.headers['x-filename'] || 'upload.bin');
      const dest = uniquePath(DIRS.media, name);
      await new Promise((resolve, reject) => { const w = fs.createWriteStream(dest); req.pipe(w); w.on('finish', resolve); w.on('error', reject); });
      json(res, 200, await registerMedia(dest, path.basename(dest), 'user', false));
      return true;
    }
    if (req.method === 'PUT' && p.startsWith('/api/textcache/')) {
      const key = p.split('/').pop();
      if (!/^[0-9a-f]{16}$/.test(key)) throw new Error('잘못된 키');
      const chunks = []; for await (const c of req) chunks.push(c);
      atomicWrite(textPngPath(key), Buffer.concat(chunks));
      json(res, 200, { ok: true });
      return true;
    }
    const route = routes[`${req.method} ${p}`];
    if (route) {
      const b = req.method === 'POST' ? await body(req) : {};
      json(res, 200, await route(b, url));
      return true;
    }
    if (p.startsWith('/media/')) {
      const m = findMedia(project, p.slice(7));
      if (!m) { res.writeHead(404); res.end(); return true; }
      serveFile(req, res, await locateMedia(m), 'max-age=3600');
      return true;
    }
    // 인물 뒤로 글씨 마스크 (미리보기 webm·내보내기 mp4) — 없으면 지금 프로젝트에서 그 열쇠의 글씨를 찾아 만든다
    // /cache/matte_<열쇠>/f0012.png (미리보기 프레임) · /cache/matte_<열쇠>.mp4 (내보내기용)
    const mt = p.match(/^\/cache\/matte_([0-9a-f]{16})(?:\.mp4|\/(f\d{4}\.png))$/);
    if (mt) {
      if (!matteReady(mt[1])) {
        const c = behindClips(project).find(c => matteKey(project, c) === mt[1]);
        if (!c) { res.writeHead(404); res.end(); return true; }
        try { await ensureMatte(project, c); } catch (e) { console.warn('[matte]', e.message); res.writeHead(500); res.end(); return true; }
      }
      const f = mt[2] ? path.join(matteDir(mt[1]), mt[2]) : mattePath(mt[1]);
      if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return true; }
      serveFile(req, res, f, 'max-age=86400');
      return true;
    }
    // 배속·잡음·울림 제거·음정 클립 미리보기용 소리 사본: <id>.audio_x<배속>_dn<세기>_rv<세기>_pt<반음>.<m4a|webm|pcm> (shared/clip.mjs audioAssetKind).
    // 내보내기와 같은 체인(audioChain)으로 요청이 올 때만 만든다
    const variant = p.startsWith('/cache/') && parseAudioAsset(path.basename(p));
    if (variant) {
      const { id, sp, dn, rv, pt, ext } = variant;
      const m = findMedia(project, id);
      if (!m?.hasAudio || !(sp >= SPEED_MIN && sp <= SPEED_MAX) || !(dn >= 0 && dn <= 1) || !(rv >= 0 && rv <= 1) || !(Math.abs(pt) <= PITCH_MAX)) { res.writeHead(404); res.end(); return true; }
      const out = path.join(DIRS.cache, path.basename(p));
      if (!fs.existsSync(out)) {
        const codec = { m4a: ['-c:a', 'aac', '-b:a', '160k'], webm: ['-c:a', 'libopus', '-b:a', '128k', '-f', 'webm'], pcm: ['-f', 's16le', '-acodec', 'pcm_s16le', '-ar', '48000'] }[ext];
        if (ext === 'm4a') codec.push('-f', 'mp4');
        const src = await locateMedia(m);
        await run('ffmpeg', ['-y', '-v', 'error', '-i', rv > 0 ? await ensureVoice(DIRS.cache, id, src, rv) : src, '-vn', '-map', '0:a:0', '-af', audioChain({ sp, dn, pt }, DENOISE_MODEL).join(',') || 'anull', '-ac', '2', ...codec, out + '.tmp']);
        fs.renameSync(out + '.tmp', out);
      }
      serveFile(req, res, out);
      return true;
    }
    // 코덱이 전혀 없는 브라우저용: 원시 PCM (s16le, 48kHz, 스테레오). 요청이 올 때만 만든다
    if (p.startsWith('/cache/') && p.endsWith('.audio.pcm')) {
      const id = path.basename(p).split('.')[0];
      const m = findMedia(project, id);
      const out = path.join(DIRS.cache, `${id}.audio.pcm`);
      if (!m?.hasAudio) { res.writeHead(404); res.end(); return true; }
      if (!fs.existsSync(out)) {
        await run('ffmpeg', ['-y', '-v', 'error', '-i', await locateMedia(m), '-vn', '-map', '0:a:0', '-f', 's16le', '-acodec', 'pcm_s16le', '-ac', '2', '-ar', '48000', out + '.tmp']);
        fs.renameSync(out + '.tmp', out);
      }
    }
    if (p.startsWith('/cache/')) { serveFile(req, res, path.join(DIRS.cache, path.basename(p))); return true; }
    if (p.startsWith('/snapshots/')) { serveFile(req, res, path.join(DIRS.snaps, path.basename(p))); return true; }
    return false;
  }

  reprobeOutdatedMedia().catch(e => console.warn('[reprobe]', e.message));
  return { name: NAME, handle };
}

// ---------- 작업공간 목록 (한 번 연 프로젝트는 서버가 켜져 있는 동안 되돌리기 기록과 함께 유지) ----------
const workspaces = new Map();
function getWorkspace(name, { create = false } = {}) {
  name = validName(name);
  let ws = workspaces.get(name);
  if (!ws) {
    if (!create && !projectExists(name)) throw new Error(`프로젝트 없음: "${name}" (새로 만들려면 프로젝트 메뉴의 '새 프로젝트' 또는 cli.mjs new)`);
    ws = createWorkspace(name);
    workspaces.set(name, ws);
  }
  return ws;
}
// 기본 프로젝트가 아직 없으면 만든다 (처음 실행)
if (!projectExists(defaultProject())) getWorkspace(defaultProject(), { create: true });

// 프로젝트 범위가 아닌 요청: 정적 파일과 프로젝트 목록·생성
const PROJECT_SCOPED = p => p === '/events' || p.startsWith('/api/') || p.startsWith('/media/') || p.startsWith('/cache/') || p.startsWith('/snapshots/');
const globalRoutes = {
  'GET /api/fonts': () => ({ fonts: listUserFonts().fonts }),
  'GET /api/projects': () => ({ projects: listProjects(), default: defaultProject() }),
  'POST /api/projects': b => {
    const name = validName(b.name);
    if (projectExists(name)) throw new Error(`이미 있는 프로젝트: "${name}"`);
    getWorkspace(name, { create: true });
    return { name };
  },
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = decodeURIComponent(url.pathname);
  // 이 컴퓨터의 편집기 화면과 CLI 만 받는다. 다른 웹사이트가 보낸 요청과 위조한 Host 를 막는다
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || '') || (req.headers.origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.origin))) return json(res, 403, { error: 'forbidden' });
  try {
    const g = globalRoutes[`${req.method} ${p}`];
    if (g) {
      return json(res, 200, await g(req.method === 'POST' ? await body(req) : {}));
    }
    if (PROJECT_SCOPED(p)) {
      const name = url.searchParams.get('project') || req.headers['x-project'] && decodeURIComponent(req.headers['x-project']) || defaultProject();
      const ws = getWorkspace(name);
      if (await ws.handle(req, res, url, p)) return;
      res.writeHead(404); return res.end('not found');
    }
    if (p.startsWith('/shared/')) return serveFile(req, res, path.join(ROOT, 'shared', path.basename(p)));
    if (p.startsWith('/userfonts/')) {
      const file = path.resolve(FONT_DIR, p.slice('/userfonts/'.length));
      if (!file.startsWith(FONT_DIR + path.sep) || !/\.(ttf|otf)$/i.test(file)) { res.writeHead(403); return res.end(); }
      return serveFile(req, res, file);
    }
    const file = path.join(ROOT, 'public', path.normalize(p === '/' ? '/index.html' : p).replace(/^(\.\.[\/\\])+/, ''));
    if (!file.startsWith(path.join(ROOT, 'public'))) { res.writeHead(403); return res.end(); }
    return serveFile(req, res, file);
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  getWorkspace(defaultProject());
  console.log(`\n  ▶ 편집기: http://localhost:${PORT}\n  프로젝트 폴더: ${PROJECTS_DIR}\n  기본 프로젝트: ${defaultProject()}  (다른 프로젝트: http://localhost:${PORT}/?project=이름)\n  AI 에이전트: node ${path.relative(process.cwd(), path.join(ROOT, 'cli.mjs'))} --project 이름 help\n`);
});
