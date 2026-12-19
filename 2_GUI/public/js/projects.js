// 상단 바 프로젝트 전환 메뉴 — 목록·전환·새 탭에서 열기·새 프로젝트.
// 전환 = 주소의 ?project= 를 바꿔 다시 연다. 각 프로젝트는 서버에 따로 저장되므로 오가도 서로 영향이 없다.
import { store, h, toast, PROJECT, subscribe } from './store.js';
import { projectDuration } from '/shared/ops.mjs';

const root = document.getElementById('projectSwitch');
let open = false;

const urlFor = name => `${location.pathname}?project=${encodeURIComponent(name)}`;
const ago = ms => {
  const s = (Date.now() - ms) / 1000;
  return s < 60 ? '방금' : s < 3600 ? `${Math.floor(s / 60)}분 전` : s < 86400 ? `${Math.floor(s / 3600)}시간 전` : `${Math.floor(s / 86400)}일 전`;
};

async function fetchProjects() {
  const r = await fetch('/api/projects');
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d.projects;
}

async function create(name) {
  name = name.trim();
  if (!name) return;
  const r = await fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
  const d = await r.json();
  if (!r.ok) return toast(d.error, 'error');
  location.href = urlFor(d.name);
}

async function renderMenu() {
  const menu = h('div', { class: 'project-menu' }, h('div', { class: 'muted', style: { padding: '8px 12px' } }, '불러오는 중…'));
  root.querySelector('.project-menu')?.remove();
  root.append(menu);
  let list = [];
  try { list = await fetchProjects(); } catch (e) { menu.replaceChildren(h('div', { class: 'muted', style: { padding: '8px 12px' } }, e.message)); return; }
  const input = h('input', { type: 'text', placeholder: '새 프로젝트 이름 (예: 물류비절감편)' });
  input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') create(input.value); };
  menu.replaceChildren(
    h('div', { class: 'pm-title' }, '프로젝트'),
    h('div', { class: 'pm-list' }, list.map(p => h('div', { class: `pm-row ${p.name === PROJECT ? 'current' : ''}`, title: p.name === PROJECT ? '지금 편집 중' : `${p.name} 열기`, onclick: () => p.name !== PROJECT && (location.href = urlFor(p.name)) },
      h('span', { class: 'pm-check' }, p.name === PROJECT ? '✓' : ''),
      h('span', { class: 'pm-name' }, p.name),
      h('span', { class: 'pm-meta' }, `${p.duration.toFixed(1)}s · ${p.canvas} · ${ago(p.updatedAt)}`),
      h('button', { class: 'icon-btn', title: '새 탭에서 열기', onclick: e => { e.stopPropagation(); window.open(urlFor(p.name), '_blank'); } }, '↗')))),
    h('div', { class: 'pm-new' }, input, h('button', { class: 'btn primary small', onclick: () => create(input.value) }, '만들기')),
  );
}

function renderButton() {
  const p = store.project;
  const label = h('button', { class: 'project-btn', title: '프로젝트 전환', onclick: e => { e.stopPropagation(); open = !open; open ? renderMenu() : root.querySelector('.project-menu')?.remove(); } },
    h('span', { class: 'pm-icon' }, '📁'), h('b', {}, PROJECT), p ? h('span', { class: 'muted' }, ` · ${projectDuration(p).toFixed(1)}s`) : null, h('span', { class: 'muted' }, ' ▾'));
  root.querySelector('.project-btn')?.remove();
  root.prepend(label);
}

document.addEventListener('click', e => { if (open && !root.contains(e.target)) { open = false; root.querySelector('.project-menu')?.remove(); } });
document.title = `${PROJECT} · SomoCut`;
subscribe(kind => { if (kind === 'project') renderButton(); });
renderButton();
