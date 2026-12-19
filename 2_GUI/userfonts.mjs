// '내 영상/내 글꼴'에 넣은 ttf, otf 를 읽어 글꼴 목록을 만든다. 이름과 굵기는 파일 이름이 아니라 파일 안에 적힌 값을 쓴다.
// 화면(GET /api/fonts)과 에이전트 도구(cli fonts, brand, verify, html2video)가 같은 이 목록을 본다.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { FONT_DIR, GUI_DIR } from './paths.mjs';
import { BUNDLED_FONTS, HIDDEN_FONTS } from './shared/fonts.mjs';

const clean = s => s.replace(/["\\\u0000-\u001f]/g, '').trim();
function readFont(file) {
  const b = fs.readFileSync(file), tag = b.toString('latin1', 0, 4);
  if (tag !== 'OTTO' && b.readUInt32BE(0) !== 0x00010000 && tag !== 'true') throw new Error('ttf, otf 형식이 아닙니다');
  const tables = {};
  for (let i = 0, n = b.readUInt16BE(4); i < n; i++) { const o = 12 + i * 16; tables[b.toString('latin1', o, o + 4)] = b.readUInt32BE(o + 8); }
  // name 표: 16 = 묶음 이름(없으면 1). 영어 이름을 글꼴 이름으로, 한글 이름을 메뉴 표시로 쓴다
  const names = { en: {}, ko: {}, any: {} }, off = tables.name, count = b.readUInt16BE(off + 2), strs = off + b.readUInt16BE(off + 4);
  for (let i = 0; i < count; i++) {
    const r = off + 6 + i * 12, platform = b.readUInt16BE(r), lang = b.readUInt16BE(r + 4), id = b.readUInt16BE(r + 6), len = b.readUInt16BE(r + 8), at = strs + b.readUInt16BE(r + 10);
    if (id !== 1 && id !== 16) continue;
    const raw = b.subarray(at, at + len);
    const s = platform === 3 || platform === 0 ? clean(Buffer.from(raw).swap16().toString('utf16le')) : platform === 1 && lang === 0 ? clean(raw.toString('latin1')) : '';
    if (!s) continue;
    if (platform === 3 && lang === 0x412) names.ko[id] = s;
    else if (platform === 3 && lang === 0x409) names.en[id] = s;
    else names.any[id] ??= s;
  }
  const family = names.en[16] || names.en[1] || names.any[16] || names.any[1] || names.ko[16] || names.ko[1];
  if (!family) throw new Error('글꼴 이름이 없습니다');
  const label = names.ko[16] || names.ko[1];
  const weightClass = tables['OS/2'] ? b.readUInt16BE(tables['OS/2'] + 4) : 400;
  const italic = tables['OS/2'] ? !!(b.readUInt16BE(tables['OS/2'] + 62) & 1) : false;
  // 가변 글꼴: 파일 하나에 굵기 범위가 들어 있다
  let range = null;
  if (tables.fvar) {
    const v = tables.fvar, axes = v + b.readUInt16BE(v + 4), n = b.readUInt16BE(v + 8), size = b.readUInt16BE(v + 10);
    for (let i = 0; i < n; i++) { const a = axes + i * size; if (b.toString('latin1', a, a + 4) === 'wght') range = `${Math.round(b.readInt32BE(a + 4) / 65536)} ${Math.round(b.readInt32BE(a + 12) / 65536)}`; }
  }
  return { family, label: label && label !== family ? label : undefined, weight: range || weightClass, variable: !!range, italic };
}
function fontFiles(dir, base = '') {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === '__MACOSX') continue;
    const rel = path.join(base, e.name);
    if (e.isDirectory()) out.push(...fontFiles(path.join(dir, e.name), rel));
    else if (/\.(ttf|otf|zip|ttc|woff2?)$/i.test(e.name)) out.push(rel);
  }
  return out;
}
// { fonts: [{ family, label, user: true, faces: [[굵기, 'public 경로 아닌 내 글꼴 안 상대 경로', 'italic'?]] }], bad: [못 읽은 파일] }
export function listUserFonts() {
  const by = new Map(), bad = [];
  for (const rel of fs.existsSync(FONT_DIR) ? fontFiles(FONT_DIR) : []) {
    try {
      if (!/\.(ttf|otf)$/i.test(rel)) throw new Error('이 형식은 못 읽습니다');
      const f = readFont(path.join(FONT_DIR, rel));
      if (!by.has(f.family)) by.set(f.family, { family: f.family, label: f.label, user: true, list: [] });
      by.get(f.family).list.push({ ...f, rel });
    } catch { bad.push(rel); }
  }
  const fonts = [...by.values()].map(({ list, ...f }) => {
    // 가변 파일과 고정 굵기 파일이 같이 있으면(구글 글꼴 내려받기) 가변 하나로 충분하다. 같은 굵기가 겹치면 먼저 읽은 파일을 쓴다
    const use = list.some(x => x.variable) ? list.filter(x => x.variable) : list;
    const seen = new Set();
    let faces = use.filter(x => { const k = `${x.weight}${x.italic}`; if (seen.has(k)) return false; seen.add(k); return true; }).map(x => (x.italic ? [x.weight, x.rel, 'italic'] : [x.weight, x.rel]));
    if (faces.filter(x => !x[2]).length === 1 && !use.some(x => x.variable)) faces = faces.map(x => ['100 900', x[1], x[2]].filter(Boolean)); // 굵기 하나뿐이면 가짜 굵기를 막는다
    return { ...f, faces };
  });
  return { fonts: fonts.sort((a, b) => a.family.localeCompare(b.family)), bad };
}
// 글꼴 파일이 바뀌었는지 보는 표시. 바뀌면 전에 구운 글씨 그림을 다시 굽는다 (server.mjs)
export const fontsSignature = () => (fs.existsSync(FONT_DIR) ? fontFiles(FONT_DIR).sort().map(rel => { const st = fs.statSync(path.join(FONT_DIR, rel)); return `${rel}:${st.size}:${st.mtimeMs}`; }).join('|') : '');
// 지금 쓸 수 있는 글꼴 이름 전부
export const allFontNames = () => new Set([...BUNDLED_FONTS.map(f => f.family), ...HIDDEN_FONTS, ...listUserFonts().fonts.map(f => f.family)]);
// 브라우저 안 도구(html2video)에서 그 글꼴을 온 페이지 글꼴로 쓰는 css
export function pageFontCss(family) {
  const user = listUserFonts().fonts.find(f => f.family === family), bundled = BUNDLED_FONTS.find(f => f.family === family);
  const faces = user ? user.faces.map(([w, rel, st]) => [w, path.join(FONT_DIR, rel), st]) : (bundled?.faces || []).map(([w, file]) => [w, path.join(GUI_DIR, 'public', 'fonts', file)]);
  return faces.map(([w, file, st]) => `@font-face{font-family:"${family}";src:url("${pathToFileURL(file).href}");font-weight:${w};font-style:${st || 'normal'}}`).join('') + `html,body{font-family:"${family}",'Paperlogy','Apple SD Gothic Neo',sans-serif}`;
}
