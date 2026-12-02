'use strict';
/* 유튜브 보관함
 * - 데이터는 이 기기(localStorage)에 즉시 저장되고, GitHub 비공개 저장소의 youtube-library.json 과 동기화된다.
 * - 여러 기기에서 고쳐도 항목별 updatedAt 과 삭제 기록(deleted)으로 합친다.
 */

const CFG = window.APP_CONFIG || {};
const LS = {
  lib: 'ytlib.library',
  github: 'ytlib.github',
  lastSync: 'ytlib.lastSync',
  sort: 'ytlib.sort',
};

// ---------- 공통 ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const now = () => Date.now();
const uid = () => now().toString(36) + Math.random().toString(36).slice(2, 8);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
function parseClock(s) {
  s = String(s || '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return +s;
  const parts = s.split(':').map(Number);
  if (parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((a, b) => a * 60 + b, 0);
}
function fmtAgo(ts) {
  if (!ts) return '';
  const d = now() - ts;
  if (d < 60e3) return '방금';
  if (d < 3600e3) return `${Math.floor(d / 60e3)}분 전`;
  if (d < 86400e3) return `${Math.floor(d / 3600e3)}시간 전`;
  if (d < 7 * 86400e3) return `${Math.floor(d / 86400e3)}일 전`;
  return new Date(ts).toLocaleDateString('ko-KR');
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('load failed: ' + src));
    document.head.append(s);
  });
}

// ---------- 유튜브 주소 해석 ----------
function parseYtTime(t) {
  if (!t) return 0;
  if (/^\d+s?$/.test(t)) return parseInt(t, 10);
  const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
}

function parseYouTube(input) {
  let s = String(input || '').trim();
  const found = s.match(/https?:\/\/[^\s<>"']+/i); // 공유 문구 속 주소도 찾는다
  if (found) s = found[0];
  else if (/^[\w-]{11}$/.test(s)) s = 'https://www.youtube.com/watch?v=' + s;
  else if (!/^https?:\/\//i.test(s)) s = 'https://' + s;

  let u;
  try { u = new URL(s); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  const list = u.searchParams.get('list');
  const playlistId = list && /^[\w-]+$/.test(list) ? list : null;
  let videoId = null;

  if (host === 'youtu.be') {
    videoId = u.pathname.slice(1).split('/')[0];
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') videoId = u.searchParams.get('v');
    else {
      const m = u.pathname.match(/^\/(?:shorts|live|embed|v)\/([^/?#]+)/);
      if (m) videoId = m[1];
    }
  } else {
    return null;
  }
  if (videoId && !/^[\w-]{11}$/.test(videoId)) videoId = null;

  if (videoId) {
    return {
      kind: 'video', videoId, playlistId,
      start: parseYtTime(u.searchParams.get('t') || u.searchParams.get('start')),
      url: `https://www.youtube.com/watch?v=${videoId}${playlistId ? '&list=' + playlistId : ''}`,
      fallbackTitle: '',
    };
  }
  if (playlistId) {
    return { kind: 'playlist', videoId: null, playlistId, start: 0,
      url: `https://www.youtube.com/playlist?list=${playlistId}`, fallbackTitle: '재생목록' };
  }
  if (host !== 'youtube.com' || u.pathname === '/' || u.pathname === '') return null;
  // 채널 · 검색결과 같은 일반 페이지: 앱 안에서는 재생할 수 없어 YouTube 로 연다
  u.hostname = 'www.youtube.com';
  u.searchParams.delete('si');
  u.hash = '';
  let title = decodeURIComponent(u.pathname).replace(/^\/+|\/+$/g, '').replace(/\//g, ' · ');
  if (u.pathname === '/results') title = '검색: ' + (u.searchParams.get('search_query') || '');
  return { kind: 'page', videoId: null, playlistId: null, start: 0, url: u.href, fallbackTitle: title || 'YouTube 페이지' };
}

const thumbOf = (v) => v.thumbnail || (v.videoId ? `https://i.ytimg.com/vi/${v.videoId}/mqdefault.jpg` : '');

// ---------- 데이터 ----------
const emptyLib = () => ({ version: 2, categories: [], videos: [], deleted: {} });

function normalize(lib) {
  lib = lib && typeof lib === 'object' ? lib : {};
  const out = {
    version: 2,
    categories: Array.isArray(lib.categories) ? lib.categories.filter((c) => c && c.id) : [],
    videos: Array.isArray(lib.videos) ? lib.videos.filter((v) => v && v.id) : [],
    deleted: lib.deleted && typeof lib.deleted === 'object' ? { ...lib.deleted } : {},
  };
  const cutoff = now() - 90 * 86400e3; // 90일 지난 삭제 기록은 정리
  for (const k of Object.keys(out.deleted)) if (!(out.deleted[k] > cutoff)) delete out.deleted[k];
  out.categories.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || a.id.localeCompare(b.id));
  out.videos.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

// 두 보관함을 합친다: 같은 항목은 더 나중에 고친 쪽, 삭제 기록이 더 나중이면 삭제
function mergeLib(a, b) {
  const deleted = { ...(a.deleted || {}) };
  for (const [k, t] of Object.entries(b.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, t);
  const merge = (x, y) => {
    const m = new Map();
    for (const it of [...x, ...y]) {
      const cur = m.get(it.id);
      if (!cur || (it.updatedAt || 0) > (cur.updatedAt || 0)) m.set(it.id, it);
    }
    return [...m.values()].filter((it) => !(deleted[it.id] >= (it.updatedAt || 0)));
  };
  return { version: 2, categories: merge(a.categories, b.categories), videos: merge(a.videos, b.videos), deleted };
}

function loadLocal() {
  try { return normalize(JSON.parse(localStorage.getItem(LS.lib))); } catch { return emptyLib(); }
}
function saveLocal() {
  try { localStorage.setItem(LS.lib, JSON.stringify(state.lib)); }
  catch { toast('기기 저장 공간이 부족합니다'); }
}

const state = {
  lib: loadLocal(),
  view: 'all',
  query: '',
  sort: localStorage.getItem(LS.sort) || 'added',
  playingId: null,
  editingId: null,
};

const lib = () => state.lib;
const findVideo = (id) => lib().videos.find((v) => v.id === id);
const findCat = (id) => lib().categories.find((c) => c.id === id);
const catName = (id) => (id && findCat(id)?.name) || '';

/** 데이터를 바꾼 뒤 호출: 기기에 저장하고 GitHub 동기화를 예약 (몇 초 모아서 한 번에 커밋) */
function changed(syncDelay = 3000) {
  saveLocal();
  Sync.schedule(syncDelay);
}
function touch(obj) { obj.updatedAt = now(); return obj; }
function markDeleted(id) { lib().deleted[id] = now(); }

// ---------- GitHub 저장소 동기화 ----------
// 데이터 전용 비공개 저장소의 JSON 파일 하나를 GitHub API 로 읽고 쓴다.
// 저장할 때마다 커밋이 남으므로 GitHub 에서 예전 상태로 되돌릴 수 있다.
const GH_API = 'https://api.github.com';

function b64encodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function b64decodeUtf8(b64) {
  const bin = atob(String(b64 || '').replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function deviceName() {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android 휴대폰' : 'Android 태블릿';
  if (/iPhone|iPad/i.test(ua)) return 'iOS';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac/i.test(ua)) return 'Mac';
  return '기기';
}

function ghSettings() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(LS.github) || '{}') || {}; } catch { /* 무시 */ }
  return {
    owner: (s.owner || CFG.githubOwner || '').trim(),
    repo: (s.repo || CFG.githubRepo || '').trim(),
    path: (s.path || CFG.githubPath || 'youtube-library.json').trim().replace(/^\/+/, ''),
    token: (s.token || '').trim(),
  };
}
const ghRepoUrl = (s) => `/repos/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}`;
const ghFileUrl = (s) => `${ghRepoUrl(s)}/contents/${s.path.split('/').map(encodeURIComponent).join('/')}`;

function ghFetch(s, method, url, body) {
  return fetch(GH_API + url, {
    method,
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${s.token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function ghError(r) {
  const limited = r.status === 403 && r.headers.get('x-ratelimit-remaining') === '0';
  const msg = {
    401: '토큰이 잘못되었거나 만료되었습니다',
    403: limited ? 'GitHub 사용 한도를 넘었습니다. 잠시 후 다시 시도하세요' : '토큰 권한이 부족합니다 (Contents: Read and write 필요)',
    404: '저장소를 찾을 수 없습니다 (사용자명 · 저장소 이름 · 토큰의 저장소 접근 권한 확인)',
  }[r.status] || `GitHub 오류 (${r.status})`;
  const e = new Error(msg);
  e.status = r.status;
  return e;
}

const Sync = {
  status: 'off',
  detail: '',
  errorStatus: 0,
  timer: null,
  dueAt: 0,
  running: null,
  again: false,

  enabled() { const s = ghSettings(); return !!(s.owner && s.repo && s.token); },

  init() {
    if (this.enabled()) this.syncNow();
    else this.set('off');
  },

  set(status, detail = '') {
    this.status = status;
    this.detail = detail;
    renderSync();
  },

  schedule(delay) {
    if (!this.enabled()) return;
    const due = now() + delay;
    if (this.timer && this.dueAt <= due) return;
    clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => { this.timer = null; this.syncNow(); }, delay);
  },

  async readRemote(s) {
    const r = await ghFetch(s, 'GET', ghFileUrl(s));
    if (r.status === 404) {
      // 파일이 아직 없는 것인지, 저장소에 접근할 수 없는 것인지 구분
      const rr = await ghFetch(s, 'GET', ghRepoUrl(s));
      if (!rr.ok) throw ghError(rr);
      return { sha: null, lib: null };
    }
    if (!r.ok) throw ghError(r);
    const meta = await r.json();
    if (Array.isArray(meta)) throw new Error('파일 경로가 폴더를 가리킵니다');
    let b64 = meta.content;
    if (!b64 && meta.size > 0) { // 1MB 가 넘는 파일은 내용이 비어 오므로 blob 으로 받는다
      const b = await ghFetch(s, 'GET', `${ghRepoUrl(s)}/git/blobs/${meta.sha}`);
      if (!b.ok) throw ghError(b);
      b64 = (await b.json()).content;
    }
    const text = b64decodeUtf8(b64).trim();
    if (!text) return { sha: meta.sha, lib: null };
    try {
      return { sha: meta.sha, lib: normalize(JSON.parse(text)) };
    } catch {
      // 덮어쓰지 않고 멈춘다 (GitHub 기록에서 복구 가능)
      throw new Error('저장소의 데이터 파일 형식이 올바르지 않습니다');
    }
  },

  async syncNow() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.enabled()) return this.set('off');
    if (this.running) { this.again = true; return; }
    this.set('syncing');
    this.running = (async () => {
      const s = ghSettings();
      try {
        for (let attempt = 0; ; attempt++) {
          const { sha, lib: remote } = await this.readRemote(s);
          const merged = remote ? normalize(mergeLib(state.lib, remote)) : normalize(state.lib);
          const text = JSON.stringify(merged, null, 1);
          if (!remote || text !== JSON.stringify(remote, null, 1)) {
            const r = await ghFetch(s, 'PUT', ghFileUrl(s), {
              message: `보관함 업데이트 (${deviceName()})`,
              content: b64encodeUtf8(text),
              ...(sha ? { sha } : {}),
            });
            // 다른 기기가 그 사이에 저장했으면 다시 읽어서 합친다
            if ((r.status === 409 || r.status === 422) && attempt < 3) continue;
            if (!r.ok) throw ghError(r);
          }
          // 동기화하는 사이에 생긴 이 기기의 변경도 잃지 않도록 한 번 더 합친다
          state.lib = normalize(mergeLib(state.lib, merged));
          break;
        }
        saveLocal();
        localStorage.setItem(LS.lastSync, String(now()));
        this.errorStatus = 0;
        this.set('ok');
        render();
      } catch (e) {
        this.errorStatus = e.status || 0;
        this.set('error', navigator.onLine ? e.message || '동기화 실패' : '오프라인 상태입니다');
      }
    })();
    await this.running;
    this.running = null;
    if (this.again) { this.again = false; this.schedule(300); }
  },
};

function renderSync() {
  const s = Sync;
  const last = Number(localStorage.getItem(LS.lastSync)) || 0;
  const labels = {
    off: ['GitHub 동기화 설정', '눌러서 데이터 저장소를 연결하세요. 연결 전에는 이 기기에만 저장됩니다'],
    syncing: ['동기화 중…', ''],
    ok: [`GitHub 동기화됨 · ${fmtAgo(last)}`, '누르면 지금 동기화합니다'],
    error: [s.errorStatus ? '동기화 오류 · 설정 확인' : '동기화 오류 · 다시 시도', s.detail],
  };
  const [text, title] = labels[s.status] || labels.off;
  for (const b of $$('.sync-btn')) {
    b.className = `sync-btn ${b.classList.contains('compact') ? 'compact ' : ''}st-${s.status}`;
    b.innerHTML = `<i></i><span>${esc(text)}</span>`;
    b.title = title;
  }
}

function onSyncButton() {
  if (Sync.status === 'off' || (Sync.status === 'error' && [401, 403, 404].includes(Sync.errorStatus))) {
    if (Sync.status === 'error') toast(Sync.detail);
    openSyncSettings();
  } else {
    Sync.syncNow();
  }
}

async function openSyncSettings() {
  const d = $('#gh-dialog');
  const s = ghSettings();
  $('#gh-owner').value = s.owner;
  $('#gh-repo').value = s.repo;
  $('#gh-path').value = s.path;
  $('#gh-token').value = s.token;
  $('#gh-msg').textContent = '';
  $('#gh-msg').className = 'dialog-msg';
  $('#gh-disconnect').hidden = !s.token;
  delete d.dataset.publicOk;
  document.body.classList.remove('drawer-open');
  d.showModal();
  (s.owner && s.repo ? $('#gh-token') : $('#gh-owner')).focus();
}

async function submitSyncSettings(e) {
  e.preventDefault();
  const d = $('#gh-dialog');
  const msg = $('#gh-msg');
  const s = {
    owner: $('#gh-owner').value.trim(),
    repo: $('#gh-repo').value.trim(),
    path: ($('#gh-path').value.trim() || 'youtube-library.json').replace(/^\/+/, ''),
    token: $('#gh-token').value.trim(),
  };
  if (!s.owner || !s.repo || !s.token) {
    msg.textContent = '사용자명, 저장소 이름, 토큰을 모두 입력하세요';
    msg.className = 'dialog-msg err';
    return;
  }
  msg.textContent = '연결 확인 중…';
  msg.className = 'dialog-msg';
  try {
    const r = await ghFetch(s, 'GET', ghRepoUrl(s));
    if (!r.ok) throw ghError(r);
    const repo = await r.json();
    if (!repo.private && !d.dataset.publicOk) {
      d.dataset.publicOk = '1';
      msg.textContent = '주의: 공개 저장소입니다. 누구나 저장한 목록과 메모를 볼 수 있습니다. 그래도 쓰려면 [연결]을 한 번 더 누르세요.';
      msg.className = 'dialog-msg warn';
      return;
    }
  } catch (err) {
    msg.textContent = navigator.onLine ? err.message : '오프라인 상태입니다';
    msg.className = 'dialog-msg err';
    return;
  }
  localStorage.setItem(LS.github, JSON.stringify(s));
  d.close();
  toast('GitHub 저장소에 연결했습니다');
  Sync.syncNow();
}

function disconnectSync() {
  const s = ghSettings();
  localStorage.setItem(LS.github, JSON.stringify({ owner: s.owner, repo: s.repo, path: s.path }));
  $('#gh-dialog').close();
  Sync.set('off');
  toast('연결을 해제하고 이 기기의 토큰을 지웠습니다. 데이터는 이 기기에 남아 있습니다');
}

// ---------- 화면 그리기 ----------
function viewTitle() {
  const v = state.view;
  return { all: '전체', recent: '최근 재생', fav: '즐겨찾기', uncat: '미분류' }[v] || catName(v.slice(4)) || '전체';
}

function currentVideos() {
  let vs = [...lib().videos];
  const v = state.view;
  if (v === 'recent') vs = vs.filter((x) => x.lastPlayedAt);
  else if (v === 'fav') vs = vs.filter((x) => x.favorite);
  else if (v === 'uncat') vs = vs.filter((x) => !x.categoryId || !findCat(x.categoryId));
  else if (v.startsWith('cat:')) vs = vs.filter((x) => x.categoryId === v.slice(4));

  const terms = state.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    vs = vs.filter((x) => {
      const hay = [x.title, x.author, x.memo, catName(x.categoryId)].join(' ').toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const sort = v === 'recent' ? 'played' : state.sort;
  const cmp = {
    added: (a, b) => (b.addedAt || 0) - (a.addedAt || 0),
    played: (a, b) => (b.lastPlayedAt || 0) - (a.lastPlayedAt || 0) || (b.addedAt || 0) - (a.addedAt || 0),
    title: (a, b) => (a.title || '').localeCompare(b.title || '', 'ko'),
  }[sort];
  return vs.sort(cmp);
}

function renderNav() {
  const vs = lib().videos;
  const fixed = [
    ['all', '전체', vs.length, '▦'],
    ['recent', '최근 재생', vs.filter((x) => x.lastPlayedAt).length, '↺'],
    ['fav', '즐겨찾기', vs.filter((x) => x.favorite).length, '★'],
    ['uncat', '미분류', vs.filter((x) => !x.categoryId || !findCat(x.categoryId)).length, '◌'],
  ];
  $('#nav-fixed').innerHTML = fixed.map(([k, name, n, ic]) =>
    `<button type="button" class="nav-item ${state.view === k ? 'active' : ''}" data-view="${k}" ${k === 'uncat' ? 'data-drop=""' : ''}>
      <b class="ic">${ic}</b><span>${name}</span><em>${n}</em></button>`).join('');

  const cats = lib().categories;
  $('#cat-list').innerHTML = cats.length
    ? cats.map((c) => {
      const n = vs.filter((x) => x.categoryId === c.id).length;
      const active = state.view === 'cat:' + c.id;
      return `<li class="${active ? 'active' : ''}">
        <button type="button" class="nav-item ${active ? 'active' : ''}" data-view="cat:${c.id}" data-drop="${c.id}">
          <b class="ic">#</b><span>${esc(c.name)}</span><em>${n}</em></button>
        <span class="cat-tools">
          <button type="button" data-cat-act="rename" data-id="${c.id}" title="이름 바꾸기" aria-label="이름 바꾸기">✎</button>
          <button type="button" data-cat-act="del" data-id="${c.id}" title="분류 삭제" aria-label="분류 삭제">✕</button>
        </span></li>`;
    }).join('')
    : '<li class="hint">+ 를 눌러 분류를 만드세요<br>(예: 요리, 공부, 운동)</li>';
}

function catOptions(selected) {
  return `<option value="">미분류</option>` +
    lib().categories.map((c) => `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
}

function renderAddSelect() {
  const sel = $('#add-cat');
  const keep = sel.value;
  const def = state.view.startsWith('cat:') ? state.view.slice(4) : '';
  sel.innerHTML = catOptions(sel.dataset.touched && findCat(keep) ? keep : def);
}

function cardHtml(x) {
  const thumb = thumbOf(x);
  const pct = x.duration && x.position ? Math.min(100, (x.position / x.duration) * 100) : 0;
  const badge = x.kind === 'playlist' ? '재생목록' : x.kind === 'page' ? 'YouTube 페이지' : x.shorts ? 'Shorts' : '';
  const sub = [x.author, catName(x.categoryId)].filter(Boolean).map(esc).join(' · ');
  const played = x.lastPlayedAt ? `${fmtAgo(x.lastPlayedAt)} 재생` : '';
  const resume = x.kind === 'video' && x.position > 5 && !(x.duration && x.position > x.duration - 10)
    ? `<span class="resume">${fmtClock(x.position)}부터 이어보기</span>` : '';
  return `<li class="card ${state.playingId === x.id ? 'playing' : ''}" data-id="${x.id}" draggable="true">
    <div class="thumb">
      ${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="">` : '<div class="thumb-ph">▶</div>'}
      ${badge ? `<span class="badge">${badge}</span>` : ''}
      ${x.watched ? '<span class="badge done">다 봄</span>' : ''}
      <div class="progress"><i style="width:${pct.toFixed(1)}%"></i></div>
    </div>
    <div class="info">
      <div class="title">${esc(x.title || x.url)}</div>
      ${sub ? `<div class="sub">${sub}</div>` : ''}
      ${x.memo ? `<div class="memo">${esc(x.memo)}</div>` : ''}
      <div class="meta">${resume}${played ? `<span>${played}</span>` : ''}</div>
      <div class="card-actions">
        <button type="button" data-act="fav" class="${x.favorite ? 'on' : ''}" title="즐겨찾기" aria-label="즐겨찾기">${x.favorite ? '★' : '☆'}</button>
        <button type="button" data-act="edit" title="편집 · 분류 변경">편집</button>
        <button type="button" data-act="del" title="삭제">삭제</button>
      </div>
    </div>
  </li>`;
}

function renderList() {
  const vs = currentVideos();
  $('#view-title').textContent = viewTitle();
  $('#view-count').textContent = `${vs.length}개`;
  $('#video-list').innerHTML = vs.map(cardHtml).join('');
  const empty = $('#empty');
  empty.hidden = vs.length > 0;
  if (!vs.length) {
    empty.textContent = state.query ? '검색 결과가 없습니다.'
      : lib().videos.length === 0 ? '위 입력칸에 유튜브 주소를 붙여넣고 저장하세요. 휴대폰에서는 YouTube 앱의 [공유] → 유튜브 보관함 으로도 저장할 수 있습니다.'
      : '이 분류에 저장된 항목이 없습니다.';
  }
}

function renderNow() {
  const v = findVideo(state.playingId);
  if (!v) return;
  $('#now-title').textContent = v.title || v.url;
  $('#now-meta').textContent = [v.author, catName(v.categoryId) || '미분류'].filter(Boolean).join(' · ');
  $('#now-memo').textContent = v.memo || '';
  $('#now-open').href = v.videoId && v.position > 5 && !v.playlistId
    ? `https://www.youtube.com/watch?v=${v.videoId}&t=${Math.floor(v.position)}s` : v.url;
}

function render() {
  renderNav();
  renderAddSelect();
  renderList();
  if (state.playingId) renderNow();
  $('#sort').value = state.sort;
  $('#sort').disabled = state.view === 'recent';
}

// ---------- 토스트 ----------
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show'); action.run(); };
    t.append(b);
  }
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2600);
}

// ---------- 대화상자 ----------
function openDialog(d) {
  return new Promise((resolve) => {
    d.returnValue = '';
    d.showModal();
    d.addEventListener('close', () => resolve(d.returnValue === 'ok'), { once: true });
  });
}
for (const d of $$('dialog')) {
  d.addEventListener('click', (e) => {
    if (e.target.closest('[data-close]') || e.target === d) d.close('');
  });
}

async function askName(title, value = '') {
  $('#name-title').textContent = title;
  const inp = $('#name-input');
  inp.value = value;
  const p = openDialog($('#name-dialog'));
  inp.focus();
  inp.select();
  return (await p) ? inp.value.trim() : null;
}

async function editVideo(id) {
  const v = findVideo(id);
  if (!v) return;
  state.editingId = id;
  $('#edit-title').value = v.title || '';
  $('#edit-cat').innerHTML = catOptions(v.categoryId);
  $('#edit-start').value = v.start ? fmtClock(v.start) : '';
  $('#edit-start').closest('label').hidden = v.kind !== 'video';
  $('#edit-memo').value = v.memo || '';
  const ok = await openDialog($('#edit-dialog'));
  const cur = findVideo(id); // 동기화로 객체가 바뀌었을 수 있다
  if (!ok || !cur) return;
  cur.title = $('#edit-title').value.trim() || cur.title;
  cur.categoryId = $('#edit-cat').value || null;
  cur.memo = $('#edit-memo').value.trim();
  const st = parseClock($('#edit-start').value);
  if (st !== null) cur.start = st;
  touch(cur);
  changed();
  render();
}

// ---------- 항목 추가 · 삭제 ----------
async function fetchMeta(url) {
  try {
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url));
    if (!r.ok) return null;
    const j = await r.json();
    return { title: j.title || '', author: j.author_name || '', thumbnail: j.thumbnail_url || '' };
  } catch { return null; }
}

async function addVideo(raw, categoryId) {
  const p = parseYouTube(raw);
  if (!p) { toast('유튜브 주소를 인식하지 못했습니다'); return null; }
  const dup = lib().videos.find((v) => v.url === p.url);
  if (dup) {
    toast('이미 저장된 항목입니다', { label: '보기', run: () => { setView('all'); flashCard(dup.id); } });
    return null;
  }
  const t = now();
  const item = {
    id: uid(), kind: p.kind, url: p.url, videoId: p.videoId, playlistId: p.playlistId, start: p.start || 0,
    shorts: !!p.shorts, title: p.fallbackTitle, author: '', thumbnail: '', categoryId: categoryId || null,
    memo: '', favorite: false, watched: false, addedAt: t, updatedAt: t, lastPlayedAt: 0, playCount: 0, position: 0, duration: 0,
  };
  lib().videos.push(item);
  changed();
  render();
  toast(`저장했습니다${categoryId ? ` → ${catName(categoryId)}` : ''}`);

  if (p.kind !== 'page') {
    const m = await fetchMeta(p.url);
    const cur = findVideo(item.id);
    if (m && cur) {
      if (m.title && (!cur.title || cur.title === p.fallbackTitle)) cur.title = m.title;
      cur.author = cur.author || m.author;
      if (cur.kind === 'playlist' && m.thumbnail) cur.thumbnail = m.thumbnail;
      touch(cur);
      changed();
      render();
    }
  }
  return item;
}

function deleteVideo(id) {
  const v = findVideo(id);
  if (!v) return;
  lib().videos = lib().videos.filter((x) => x.id !== id);
  markDeleted(id);
  if (state.playingId === id) closePlayer();
  changed();
  render();
  toast('삭제했습니다', {
    label: '되돌리기',
    run: () => {
      delete lib().deleted[id];
      lib().videos.push(touch(v));
      changed();
      render();
    },
  });
}

function setCategory(videoId, catId) {
  const v = findVideo(videoId);
  if (!v || (v.categoryId || null) === (catId || null)) return;
  v.categoryId = catId || null;
  touch(v);
  changed();
  render();
  toast(catId ? `'${catName(catId)}' 분류로 옮겼습니다` : '미분류로 옮겼습니다');
}

// ---------- 분류 ----------
async function addCategory() {
  const name = await askName('새 분류 이름');
  if (!name) return;
  if (lib().categories.some((c) => c.name === name)) return toast('같은 이름의 분류가 있습니다');
  const c = { id: uid(), name, createdAt: now(), updatedAt: now() };
  lib().categories.push(c);
  changed();
  setView('cat:' + c.id);
}

async function renameCategory(id) {
  const c = findCat(id);
  if (!c) return;
  const name = await askName('분류 이름 바꾸기', c.name);
  const cur = findCat(id);
  if (!name || !cur || name === cur.name) return;
  cur.name = name;
  touch(cur);
  changed();
  render();
}

function deleteCategory(id) {
  const c = findCat(id);
  if (!c) return;
  const moved = lib().videos.filter((v) => v.categoryId === id);
  lib().categories = lib().categories.filter((x) => x.id !== id);
  markDeleted(id);
  for (const v of moved) { v.categoryId = null; touch(v); }
  if (state.view === 'cat:' + id) state.view = 'all';
  changed();
  render();
  toast(`'${c.name}' 분류를 삭제했습니다${moved.length ? ` (${moved.length}개는 미분류로)` : ''}`, {
    label: '되돌리기',
    run: () => {
      delete lib().deleted[id];
      lib().categories.push(touch(c));
      for (const v of moved) { const cur = findVideo(v.id); if (cur) { cur.categoryId = id; touch(cur); } }
      lib().categories = normalize(lib()).categories;
      changed();
      render();
    },
  });
}

function setView(view) {
  state.view = view;
  document.body.classList.remove('drawer-open');
  render();
  $('#main').scrollTo({ top: 0 });
}

function flashCard(id) {
  const el = $(`.card[data-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1600);
}

// ---------- 플레이어 ----------
let player = null;
let ytApi = null;

function loadYT() {
  if (!ytApi) {
    ytApi = new Promise((resolve, reject) => {
      if (window.YT && window.YT.Player) return resolve();
      window.onYouTubeIframeAPIReady = resolve;
      loadScript('https://www.youtube.com/iframe_api').catch((e) => { ytApi = null; reject(e); });
    });
  }
  return ytApi;
}

function showPlayerMessage(html) {
  $('#player-box').innerHTML = `<div class="player-msg">${html}</div>`;
}

async function play(id) {
  const v = findVideo(id);
  if (!v) return;
  v.lastPlayedAt = now();
  v.playCount = (v.playCount || 0) + 1;
  touch(v);
  changed(5000);

  if (v.kind === 'page') {
    window.open(v.url, '_blank', 'noopener');
    render();
    return;
  }

  savePosition(3000);
  state.playingId = id;
  $('#player-wrap').hidden = false;
  render();
  $('#main').scrollTo({ top: 0, behavior: 'smooth' });

  const resume = v.kind === 'video' && v.position > 5 && !(v.duration && v.position > v.duration - 10);
  const start = Math.floor(resume ? v.position : v.start || 0);

  try { await loadYT(); } catch {
    showPlayerMessage('YouTube 플레이어를 불러오지 못했습니다.<br>인터넷 연결을 확인하세요.');
    return;
  }
  if (state.playingId !== id) return;

  if (player) { try { player.destroy(); } catch { /* 무시 */ } player = null; }
  $('#player-box').innerHTML = '<div id="player"></div>';
  const pv = { autoplay: 1, rel: 0, playsinline: 1, origin: location.origin };
  if (start) pv.start = start;
  const opts = { width: '100%', height: '100%', playerVars: pv, events: { onStateChange, onError } };
  if (v.videoId) {
    opts.videoId = v.videoId;
    if (v.playlistId) pv.list = v.playlistId;
  } else {
    pv.listType = 'playlist';
    pv.list = v.playlistId;
  }
  player = new YT.Player('player', opts);
  if (resume) toast(`${fmtClock(start)}부터 이어서 재생합니다`, { label: '처음부터', run: () => player?.seekTo?.(0, true) });
}

// 지금 재생 중인 영상이 저장된 그 영상일 때만 위치를 기록 (재생목록에서 다음 곡으로 넘어간 경우 제외)
function playingMatches(v) {
  if (!player || typeof player.getCurrentTime !== 'function' || !v || !v.videoId) return false;
  const data = player.getVideoData?.();
  return !data?.video_id || data.video_id === v.videoId;
}

// syncDelay 를 주지 않으면 기기에만 저장 (재생 중 5초마다 커밋이 쌓이지 않도록).
// 일시정지 · 닫기 · 앱 전환 때 GitHub 로 올린다.
function savePosition(syncDelay = null) {
  const v = findVideo(state.playingId);
  if (!playingMatches(v)) return;
  const pos = player.getCurrentTime();
  const dur = player.getDuration();
  if (!pos || Math.abs(pos - (v.position || 0)) < 2) return;
  v.position = pos;
  if (dur) v.duration = dur;
  touch(v);
  if (syncDelay === null) saveLocal(); else changed(syncDelay);
  const bar = $(`.card[data-id="${CSS.escape(v.id)}"] .progress i`);
  if (bar && v.duration) bar.style.width = `${Math.min(100, (pos / v.duration) * 100)}%`;
}

function onStateChange(e) {
  const v = findVideo(state.playingId);
  if (!v) return;
  if (e.data === YT.PlayerState.PLAYING) {
    const data = player.getVideoData?.();
    if (data && playingMatches(v) && (!v.title || !v.author)) {
      v.title = v.title || data.title || '';
      v.author = v.author || data.author || '';
      touch(v);
      changed();
      render();
    }
  } else if (e.data === YT.PlayerState.PAUSED) {
    savePosition(3000);
  } else if (e.data === YT.PlayerState.ENDED && playingMatches(v)) {
    v.position = 0;
    v.watched = true;
    touch(v);
    changed(3000);
    render();
  }
}

function onError(e) {
  const v = findVideo(state.playingId);
  const link = v ? `<a class="btn primary" href="${esc(v.url)}" target="_blank" rel="noopener">YouTube에서 보기</a>` : '';
  const msg = {
    2: '주소가 올바르지 않습니다.',
    5: '이 기기에서 재생할 수 없는 영상입니다.',
    100: '영상을 찾을 수 없습니다. (삭제되었거나 비공개)',
    101: '영상 주인이 다른 사이트에서의 재생을 막아 두었습니다.',
    150: '영상 주인이 다른 사이트에서의 재생을 막아 두었습니다.',
    153: '플레이어 설정 오류입니다. (http(s) 주소로 열었는지 확인하세요)',
  }[e.data] || `재생 오류 (${e.data})`;
  if (player) { try { player.destroy(); } catch { /* 무시 */ } player = null; }
  showPlayerMessage(`${esc(msg)}<br>${link}`);
}

function closePlayer() {
  savePosition(3000);
  if (player) { try { player.destroy(); } catch { /* 무시 */ } player = null; }
  $('#player-box').innerHTML = '<div id="player"></div>';
  $('#player-wrap').hidden = true;
  state.playingId = null;
  render();
}

setInterval(() => {
  if (player && typeof player.getPlayerState === 'function' && player.getPlayerState() === 1) savePosition();
}, 5000);

// ---------- 내보내기 · 가져오기 ----------
function exportLib() {
  const blob = new Blob([JSON.stringify(lib(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `youtube-library-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importLib(file) {
  try {
    const data = normalize(JSON.parse(await file.text()));
    const before = lib().videos.length;
    // 같은 이름의 분류는 하나로 합친다
    const byName = new Map(lib().categories.map((c) => [c.name, c.id]));
    const remap = {};
    data.categories = data.categories.filter((c) => {
      const existing = byName.get(c.name);
      if (existing && existing !== c.id) { remap[c.id] = existing; return false; }
      return true;
    });
    const urls = new Set(lib().videos.map((v) => v.url));
    data.videos = data.videos.filter((v) => v.id && (lib().videos.some((x) => x.id === v.id) || !urls.has(v.url)));
    for (const v of data.videos) if (remap[v.categoryId]) v.categoryId = remap[v.categoryId];
    state.lib = normalize(mergeLib(lib(), data));
    changed(500);
    render();
    toast(`가져오기 완료: ${lib().videos.length - before}개 추가`);
  } catch {
    toast('가져올 수 없는 파일입니다');
  }
}

// ---------- 공유받기 (Android: YouTube 앱 → 공유 → 유튜브 보관함) ----------
async function handleShared() {
  const sp = new URLSearchParams(location.search);
  const shared = ['shared_url', 'shared_text', 'shared_title'].map((k) => sp.get(k)).filter(Boolean).join(' ');
  if (!shared) return;
  history.replaceState(null, '', location.pathname);
  const item = await addVideo(shared, null);
  if (item) editVideo(item.id); // 분류 · 메모를 바로 고를 수 있게
}

// ---------- 이벤트 ----------
$('#add-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const inp = $('#add-url');
  const item = await addVideo(inp.value, $('#add-cat').value || null);
  if (item) inp.value = '';
});
$('#add-cat').addEventListener('change', (e) => { e.target.dataset.touched = '1'; });

$('#sidebar').addEventListener('click', (e) => {
  const tool = e.target.closest('[data-cat-act]');
  if (tool) {
    const id = tool.dataset.id;
    if (tool.dataset.catAct === 'rename') renameCategory(id);
    else deleteCategory(id);
    return;
  }
  const nav = e.target.closest('[data-view]');
  if (nav) setView(nav.dataset.view);
});

$('#btn-add-cat').addEventListener('click', addCategory);
$('#btn-export').addEventListener('click', exportLib);
$('#btn-import').addEventListener('click', () => $('#file-import').click());
$('#file-import').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) importLib(f);
  e.target.value = '';
});
$('#btn-sync-settings').addEventListener('click', openSyncSettings);
$('#gh-form').addEventListener('submit', submitSyncSettings);
$('#gh-disconnect').addEventListener('click', disconnectSync);
for (const b of $$('.sync-btn')) b.addEventListener('click', onSyncButton);

$('#btn-menu').addEventListener('click', () => document.body.classList.add('drawer-open'));
$('#backdrop').addEventListener('click', () => document.body.classList.remove('drawer-open'));

$('#search').addEventListener('input', (e) => { state.query = e.target.value; renderList(); });
$('#sort').addEventListener('change', (e) => {
  state.sort = e.target.value;
  localStorage.setItem(LS.sort, state.sort);
  renderList();
});

$('#video-list').addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  const id = card.dataset.id;
  const act = e.target.closest('[data-act]')?.dataset.act;
  if (act === 'fav') {
    const v = findVideo(id);
    v.favorite = !v.favorite;
    touch(v);
    changed();
    render();
  } else if (act === 'edit') editVideo(id);
  else if (act === 'del') deleteVideo(id);
  else play(id);
});

$('#now-close').addEventListener('click', closePlayer);
$('#now-edit').addEventListener('click', () => state.playingId && editVideo(state.playingId));

// PC: 카드를 왼쪽 분류로 끌어다 놓기
$('#video-list').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.card');
  if (!card) return;
  e.dataTransfer.setData('text/x-ytlib-id', card.dataset.id);
  e.dataTransfer.effectAllowed = 'move';
  document.body.classList.add('dragging');
});
document.addEventListener('dragend', () => {
  document.body.classList.remove('dragging');
  $$('.drop-over').forEach((el) => el.classList.remove('drop-over'));
});
$('#sidebar').addEventListener('dragover', (e) => {
  const t = e.target.closest('[data-drop]');
  if (!t || !e.dataTransfer.types.includes('text/x-ytlib-id')) return;
  e.preventDefault();
  $$('.drop-over').forEach((el) => el !== t && el.classList.remove('drop-over'));
  t.classList.add('drop-over');
});
$('#sidebar').addEventListener('drop', (e) => {
  const t = e.target.closest('[data-drop]');
  const id = e.dataTransfer.getData('text/x-ytlib-id');
  if (!t || !id) return;
  e.preventDefault();
  t.classList.remove('drop-over');
  setCategory(id, t.dataset.drop || null);
});

// 다른 기기에서 바꾼 내용을 가져오기 위해, 앱으로 돌아올 때와 5분마다 동기화
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { savePosition(0); Sync.syncNow(); }
  else if (now() - (Number(localStorage.getItem(LS.lastSync)) || 0) > 30e3) Sync.syncNow();
});
setInterval(() => { if (document.visibilityState === 'visible') Sync.syncNow(); }, 5 * 60e3);
setInterval(renderSync, 60e3);
window.addEventListener('online', () => Sync.syncNow());

// 다른 탭(같은 기기)에서 바꾼 경우
window.addEventListener('storage', (e) => {
  if (e.key === LS.lib) { state.lib = loadLocal(); render(); }
});

// ---------- 시작 ----------
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
render();
renderSync();
Sync.init();
loadYT().catch(() => {});
handleShared();
