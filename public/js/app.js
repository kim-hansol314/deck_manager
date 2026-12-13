import { createStore, isDemo, isAdminEmail } from './store.js';
import { SITE_TITLE, ADMIN_EMAILS } from './config.js';
import { computeCalc, computeManager, defaultCalc, defaultManager, importCalcToDB, blankBatter, blankPitcher } from './calc.js';
import { importCalc, importManager, SHEETS } from './importer.js';
import { buildWorkbook, workbookBytes, readExported } from './exporter.js';
import { bind, getPath, setPath, cmpLoadOptions, renderCalc, calcOutputs, renderManager, managerOutputs, MGR_TABS, datalists, esc, fmt } from './views.js';

const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');
let store, me = null, authMsg = '';
let page = null; // { uid, member, deck, ro, tab, sub }
let saveTimer = null, saving = false, dirty = false;
let calcSort = null; // 멤버 목록 계산기 총점 정렬: null(기본) | 'desc' | 'asc'

document.title = SITE_TITLE;

// ---------------------------------------------------------------------
function blankDeck() { return { version: 1, calc: defaultCalc(), manager: defaultManager() }; }
function merge(def, got) {
  if (got === undefined || got === null) return def;
  if (Array.isArray(def)) return def.map((d, i) => merge(d, Array.isArray(got) ? got[i] : undefined));
  if (def && typeof def === 'object') {
    const o = { ...def };
    if (typeof got === 'object') for (const k of Object.keys(got)) o[k] = k in def ? merge(def[k], got[k]) : got[k];
    return o;
  }
  return got;
}
function normalize(deck) {
  const d = merge(blankDeck(), deck || {});
  // 예전 POTM '라올'은 '라올(타팀)'으로 바꿈 (저장된 덱·엑셀 모두)
  for (const r of [...d.calc.batters, ...d.calc.pitchers]) if (String(r.potm).trim() === '라올') r.potm = '라올(타팀)';
  return d;
}

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}
const timeAgo = (ts) => {
  if (!ts) return '기록 없음';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return '방금 전';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  return new Date(ts).toLocaleDateString('ko-KR');
};
// 주소 형식: #home, #u-<uid>-calc, #u-<uid>-mgr-<탭>
const link = (uid, tab = 'calc', sub) => `#u-${uid}-${tab}${sub ? '-' + sub : ''}`;
// 화면에 보이는 이름: 직접 정한 닉네임 우선, 없으면 구글 이름
const dname = (m) => (m && (m.alias || m.name)) || '이름 없음';
const initials = (n) => (n || '?').trim().slice(0, 1).toUpperCase();
// 프로필 자리: 고른 구단 로고(public/img), 구단이 없으면 닉네임 첫 글자
const TEAM_BADGE = {
  'LG 트윈스': ['twins.png', '#C30452'], '삼성 라이온즈': ['lions.svg', '#074CA1'], 'KIA 타이거즈': ['tigers.svg', '#EA0029'],
  '두산 베어스': ['bears.svg', '#131230'], 'NC 다이노스': ['dinos.svg', '#315288'], 'SSG 랜더스': ['landers.png', '#CE0E2D'],
  '한화 이글스': ['eagles.svg', '#FC4E00'], '키움 히어로즈': ['heroes.png', '#820024'], 'kt 위즈': ['wiz.svg', '#1A1A1A'],
  '롯데 자이언츠': ['giants.svg', '#041E42'],
};
const avatar = (m, cls = '') => {
  const t = TEAM_BADGE[m.team];
  if (t) return `<span class="avatar team ${cls}" style="--team:${t[1]}" title="${esc(m.team)}"><img src="img/${t[0]}" alt="${esc(m.team)}"></span>`;
  return `<span class="avatar ${cls}">${esc(initials(dname(m)))}</span>`;
};

// ---------------------------------------------------------------------
//  레이아웃
// ---------------------------------------------------------------------
function header() {
  return `<header class="top">
    <a class="brand" href="#home"><span class="ball" aria-hidden="true"></span>${esc(SITE_TITLE)}</a>
    ${me ? `<nav>
      <a href="#home" class="${!page && location.hash !== '#admin' ? 'on' : ''}">멤버</a>
      <a href="${link(me.uid)}" class="${page && page.uid === me.uid ? 'on' : ''}">내 덱</a>
      ${me.admin ? `<a href="#admin" class="${!page && location.hash === '#admin' ? 'on' : ''}">멤버 관리</a>` : ''}
    </nav>
    <div class="me"><button type="button" class="me-btn" id="edit-alias" title="닉네임 변경">${avatar(me, 'sm')}<span class="me-name">${esc(dname(me))}</span></button>${me.admin ? '<span class="badge admin">관리자</span>' : me.sub ? '<span class="badge admin">부관리자</span>' : ''}<button class="btn ghost sm" id="logout">로그아웃</button></div>` : ''}
  </header>
  ${isDemo ? '<div class="demo-bar">데모 모드 — 이 브라우저에만 저장됩니다. 실제 서비스는 README 안내대로 Firebase를 연결하세요.</div>' : ''}`;
}

function wireHeader() {
  const b = $('#logout');
  if (b) b.onclick = async () => { await flush(); await store.signOut(); location.hash = '#home'; };
  const e = $('#edit-alias');
  if (e) e.onclick = async () => { await flush(); renderAlias(true); };
}

// ---------------------------------------------------------------------
//  닉네임 설정 (첫 로그인 시 필수, 이후 상단 이름을 눌러 변경)
// ---------------------------------------------------------------------
const ALIAS_MAX = 20;
function renderAlias(editing = false) {
  page = null;
  app.innerHTML = `${header()}
  <main class="login">
    <form class="login-card" id="alias-form">
      <h1>${editing ? '닉네임 변경' : '닉네임 정하기'}</h1>
      <p>멤버 목록에 구글 계정 이름 대신 이 닉네임이 보입니다.</p>
      <input class="in alias-in" id="alias" maxlength="${ALIAS_MAX}" placeholder="닉네임 (최대 ${ALIAS_MAX}자)" value="${esc(me.alias || '')}" autocomplete="off" required>
      <p class="err" id="alias-err" hidden></p>
      <div class="dlg-actions">
        ${editing ? '<a class="btn ghost" href="#home" id="alias-cancel">취소</a>' : ''}
        <button class="btn google" type="submit">${editing ? '변경' : '시작하기'}</button>
      </div>
    </form>
  </main>`;
  wireHeader();
  const input = $('#alias'), err = $('#alias-err');
  input.focus();
  const cancel = $('#alias-cancel');
  if (cancel) cancel.onclick = (ev) => { ev.preventDefault(); route(); };
  const showErr = (t) => { err.textContent = t; err.hidden = false; };
  $('#alias-form').onsubmit = async (ev) => {
    ev.preventDefault();
    const alias = input.value.trim().replace(/\s+/g, ' ');
    if (!alias) return showErr('닉네임을 입력하세요.');
    if (alias.length > ALIAS_MAX) return showErr(`닉네임은 ${ALIAS_MAX}자까지 쓸 수 있습니다.`);
    try {
      const others = (await store.listMembers()).filter((m) => m.uid !== me.uid);
      if (others.some((m) => dname(m).toLowerCase() === alias.toLowerCase())) return showErr('이미 다른 멤버가 쓰는 닉네임입니다.');
      await store.setAlias(me.uid, alias);
      me.alias = alias;
      toast(editing ? '닉네임을 바꿨습니다.' : `${alias} 님, 환영합니다!`);
      route();
    } catch (e) { showErr('저장하지 못했습니다: ' + e.message); }
  };
}

// ---------------------------------------------------------------------
//  로그인 화면
// ---------------------------------------------------------------------
function renderLogin() {
  page = null;
  app.innerHTML = `${header()}
  <main class="login">
    <div class="login-card">
      <div class="board mini" aria-hidden="true"><span>D</span><span>E</span><span>C</span><span>K</span></div>
      <h1>${esc(SITE_TITLE)}</h1>
      <p>덱 보정 계산기와 관리기를 웹에서 씁니다. 구글 계정으로 로그인하면 내 덱을 저장하고, 다른 멤버의 덱을 볼 수 있습니다.</p>
      ${authMsg ? `<p class="err">${esc(authMsg)}</p>` : ''}
      <button class="btn google" id="login"><svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>Google 계정으로 로그인</button>
      ${isDemo ? `<div class="demo-login">
        <p class="help">데모 모드에서는 아래 가상 계정으로 로그인해 권한을 시험해 볼 수 있습니다.</p>
        <div class="demo-accts">
          <button class="btn ghost" data-demo="관리자|admin@demo.local">관리자로 시작</button>
          <button class="btn ghost" data-demo="멤버 김선수|kim@example.com">멤버 김선수</button>
          <button class="btn ghost" data-demo="멤버 이투수|lee@example.com">멤버 이투수</button>
        </div>
      </div>` : ''}
    </div>
  </main>`;
  wireHeader();
  $('#login').onclick = async () => {
    try {
      if (isDemo) return document.querySelector('[data-demo]').click();
      await store.signIn();
    } catch (e) {
      if (e && e.code === 'auth/popup-closed-by-user') return;
      toast('로그인하지 못했습니다: ' + (e.message || e), 'err');
    }
  };
  app.querySelectorAll('[data-demo]').forEach((b) => (b.onclick = async () => {
    const [name, email] = b.dataset.demo.split('|');
    try { await store.signIn({ name, email }); } catch (e) { toast(e.message, 'err'); }
  }));
}

// ---------------------------------------------------------------------
//  멤버 목록 (홈)
// ---------------------------------------------------------------------
// 이름 아래 작은 글씨: 팀 · 닉네임 ('팀 미선택'은 표시하지 않음)
function memberSub(m) {
  const team = m.team && !m.team.includes('미선택') ? m.team : '';
  const parts = [team, m.nickname].filter(Boolean).map(esc);
  return parts.length ? `<small>${parts.join(' · ')}</small>` : '';
}

async function renderHome() {
  page = null;
  app.innerHTML = `${header()}<main class="wrap"><p class="loading">멤버 목록을 불러오는 중…</p></main>`;
  wireHeader();
  let members = [];
  try { members = await store.listMembers(); } catch (e) { $('main').innerHTML = `<p class="err">멤버 목록을 불러오지 못했습니다: ${esc(e.message)}</p>`; return; }
  // 저장된 총점은 그 멤버가 마지막으로 저장할 때의 계산식 기준이라, 덱으로 현재 계산식 점수를 다시 계산
  // (덱을 못 불러오면 저장된 총점을 그대로 씀)
  try {
    const decks = await store.listDecks();
    members.forEach((m) => {
      if (!decks[m.uid]) return;
      const d = normalize(decks[m.uid]);
      m.calcTotal = round1(computeCalc(d.calc).total);
      m.mgrTotal = round1(computeManager(d.manager).total);
    });
  } catch (e) { console.warn('총점 재계산 실패, 저장된 값 사용', e); }
  const defaultOrder = (a, b) => (a.uid === me.uid ? -1 : b.uid === me.uid ? 1 : (b.mgrTotal || 0) + (b.calcTotal || 0) - (a.mgrTotal || 0) - (a.calcTotal || 0));
  const sortMembers = () => {
    if (!calcSort) return members.sort(defaultOrder);
    const dir = calcSort === 'asc' ? 1 : -1;
    return members.sort((a, b) => dir * ((a.calcTotal || 0) - (b.calcTotal || 0)) || defaultOrder(a, b));
  };
  const rowsHtml = () => members.map((m) => `<tr>
        <td><a class="who" href="${link(m.uid)}">${avatar(m)}<span><b>${esc(dname(m))}</b>${m.uid === me.uid ? ' <span class="badge">나</span>' : ''}${memberSub(m)}</span></a></td>
        <td class="r num-cell">${fmt(m.calcTotal || 0)}</td>
        <td class="r num-cell">${fmt(m.mgrTotal || 0)}</td>
        <td class="r hide-sm muted">${timeAgo(m.updatedAt)}</td>
      </tr>`).join('');
  const sortArrow = () => (calcSort === 'desc' ? '▼' : calcSort === 'asc' ? '▲' : '↕');
  const ariaSort = () => (calcSort === 'desc' ? 'descending' : calcSort === 'asc' ? 'ascending' : 'none');
  sortMembers();
  $('main').innerHTML = `
    <div class="page-head">
      <h1>멤버</h1>
      <p>${members.length}명 · 이름을 누르면 덱을 볼 수 있습니다. ${me.admin ? '관리자는 모든 멤버의 덱을 수정할 수 있습니다. 삭제·차단·부관리자 지정은 <a href="#admin">멤버 관리</a>에서 합니다.' : me.sub ? '부관리자는 모든 멤버의 덱을 수정할 수 있습니다.' : '수정은 본인 덱만 가능합니다.'}</p>
    </div>
    <table class="members">
      <thead><tr><th>멤버</th><th class="r" id="calc-sort-th" aria-sort="${ariaSort()}"><button type="button" class="sort-btn" id="calc-sort" title="계산기 총점으로 정렬">계산기 총점 <span class="arrow">${sortArrow()}</span></button></th><th class="r">관리기 총점</th><th class="r hide-sm">최근 수정</th></tr></thead>
      <tbody>${rowsHtml()}</tbody>
    </table>`;
  $('#calc-sort').onclick = () => {
    // 기본 → 내림차순 → 오름차순 → 기본
    calcSort = calcSort === null ? 'desc' : calcSort === 'desc' ? 'asc' : null;
    sortMembers();
    $('table.members tbody').innerHTML = rowsHtml();
    $('#calc-sort .arrow').textContent = sortArrow();
    $('#calc-sort-th').setAttribute('aria-sort', ariaSort());
  };
}

// ---------------------------------------------------------------------
//  멤버 관리 (관리자 전용): 멤버 정보 열람·삭제, 차단 목록·차단 해제
// ---------------------------------------------------------------------
const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–');

async function renderAdmin() {
  page = null;
  app.innerHTML = `${header()}<main class="wrap"><p class="loading">멤버 정보를 불러오는 중…</p></main>`;
  wireHeader();
  let members = [], blocked = [], subs = [];
  try { [members, blocked, subs] = await Promise.all([store.listMembers(), store.listBlocked(), store.listSubAdmins()]); }
  catch (e) { $('main').innerHTML = `<p class="err">불러오지 못했습니다: ${esc(e.message)}</p>`; return; }
  members.sort((a, b) => (b.lastLogin || 0) - (a.lastLogin || 0));
  blocked.sort((a, b) => (b.at || 0) - (a.at || 0));
  const team = (m) => (m.team && !m.team.includes('미선택') ? m.team : '–');
  const memberRows = (q) => {
    const list = members.filter((m) => !q || [m.alias, m.name, m.email, m.nickname, m.team].some((v) => String(v || '').toLowerCase().includes(q)));
    if (!list.length) return `<tr><td colspan="9" class="muted">${q ? '검색 결과가 없습니다.' : '멤버가 없습니다.'}</td></tr>`;
    return list.map((m) => `<tr>
      <td><a class="who" href="${link(m.uid)}">${avatar(m)}<span><b>${esc(dname(m))}</b>${m.uid === me.uid ? ' <span class="badge">나</span>' : ''}${m.alias ? '' : ' <span class="badge">닉네임 없음</span>'}${subs.includes(m.uid) ? ' <span class="badge admin">부관리자</span>' : ''}${m.nickname ? `<small>게임 닉네임 · ${esc(m.nickname)}</small>` : ''}</span></a></td>
      <td>${esc(m.name || '–')}<small class="muted block">${esc(m.email || '')}</small></td>
      <td>${esc(team(m))}</td>
      <td class="r num-cell">${fmt(m.calcTotal || 0)}</td>
      <td class="r num-cell">${fmt(m.mgrTotal || 0)}</td>
      <td class="muted nowrap">${fmtDate(m.createdAt)}</td>
      <td class="muted nowrap" title="${fmtDate(m.lastLogin)}">${timeAgo(m.lastLogin)}</td>
      <td class="muted nowrap" title="${fmtDate(m.updatedAt)}">${timeAgo(m.updatedAt)}</td>
      <td class="r nowrap">${m.uid === me.uid || isAdminEmail(m.email) ? '' : `<button class="btn ghost sm" data-sub="${esc(m.uid)}">${subs.includes(m.uid) ? '부관리자 해제' : '부관리자 지정'}</button> <button class="btn danger sm" data-del="${esc(m.uid)}">삭제</button>`}</td>
    </tr>`).join('');
  };
  $('main').innerHTML = `
    <div class="page-head">
      <h1>멤버 관리</h1>
      <p>멤버 ${members.length}명 · 부관리자 ${subs.length}명 · 차단 ${blocked.length}명 · 관리자만 볼 수 있는 페이지입니다. 부관리자는 모든 멤버의 덱을 수정할 수 있지만, 이 페이지(삭제·차단·부관리자 지정)에는 들어올 수 없습니다.</p>
    </div>
    <section class="panel">
      <div class="panel-head"><h3>현재 멤버</h3><input class="in admin-search" id="admin-q" type="search" placeholder="닉네임·이름·이메일·팀 검색" aria-label="멤버 검색"></div>
      <div class="tbl-wrap"><table class="members admin-tbl">
        <thead><tr><th>멤버</th><th>구글 계정</th><th>팀</th><th class="r">계산기</th><th class="r">관리기</th><th>가입일</th><th>최근 로그인</th><th>최근 수정</th><th></th></tr></thead>
        <tbody id="admin-members">${memberRows('')}</tbody>
      </table></div>
    </section>
    <section class="panel">
      <h3>차단된 계정</h3>
      <p class="help">삭제하면서 재가입을 막은 계정입니다. 차단을 풀면 다시 로그인해서 새로 시작할 수 있습니다(예전 덱 데이터는 남아 있지 않습니다).</p>
      ${blocked.length ? `<div class="tbl-wrap"><table class="members admin-tbl">
        <thead><tr><th>닉네임 / 구글 이름</th><th>이메일</th><th>차단일</th><th></th></tr></thead>
        <tbody>${blocked.map((b) => `<tr>
          <td><b>${esc(b.alias || b.name || '이름 없음')}</b>${b.alias && b.name ? `<small class="muted block">${esc(b.name)}</small>` : ''}</td>
          <td class="muted">${esc(b.email || '–')}</td>
          <td class="muted nowrap">${fmtDate(b.at)}</td>
          <td class="r"><button class="btn ghost sm" data-unblock="${esc(b.uid)}">차단 해제</button></td>
        </tr>`).join('')}</tbody>
      </table></div>` : '<p class="empty">차단된 계정이 없습니다.</p>'}
    </section>`;
  const wireDelete = () => {
    app.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => confirmDelete(members.find((m) => m.uid === b.dataset.del))));
    app.querySelectorAll('[data-sub]').forEach((b) => (b.onclick = async () => {
      const m = members.find((x) => x.uid === b.dataset.sub);
      const on = !subs.includes(m.uid);
      const ok = await ask(on ? `${dname(m)}을(를) 부관리자로 지정할까요?` : `${dname(m)}의 부관리자를 해제할까요?`,
        on ? '부관리자는 모든 멤버의 덱을 수정할 수 있습니다. 멤버 삭제·차단과 부관리자 지정은 할 수 없습니다. 상대가 다시 로그인하거나 새로고침하면 적용됩니다.'
          : '해제하면 본인 덱만 수정할 수 있습니다. 상대가 새로고침하면 적용됩니다.',
        on ? '지정' : '해제', on ? 'primary' : 'danger');
      if (!ok) return;
      try { await store.setSubAdmin(m.uid, on); toast(on ? '부관리자로 지정했습니다.' : '부관리자를 해제했습니다.'); renderAdmin(); }
      catch (e) { toast('변경하지 못했습니다: ' + e.message, 'err'); }
    }));
  };
  wireDelete();
  $('#admin-q').oninput = (e) => { $('#admin-members').innerHTML = memberRows(e.target.value.trim().toLowerCase()); wireDelete(); };
  app.querySelectorAll('[data-unblock]').forEach((b) => (b.onclick = async () => {
    const x = blocked.find((v) => v.uid === b.dataset.unblock);
    if (!(await ask(`${x.alias || x.name || '이 계정'}의 차단을 풀까요?`, '차단을 풀면 이 계정으로 다시 로그인해 가입할 수 있습니다.', '차단 해제'))) return;
    try { await store.unblock(x.uid); toast('차단을 해제했습니다.'); renderAdmin(); } catch (e) { toast('차단 해제 실패: ' + e.message, 'err'); }
  }));
}

function ask(title, body, okLabel, okCls = 'danger') {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'dlg';
    dlg.innerHTML = `<form method="dialog"><h3>${esc(title)}</h3><p>${esc(body)}</p>
      <div class="dlg-actions"><button class="btn ghost" value="cancel">취소</button><button class="btn ${okCls}" value="ok">${esc(okLabel)}</button></div></form>`;
    document.body.appendChild(dlg);
    dlg.showModal();
    dlg.addEventListener('close', () => { resolve(dlg.returnValue === 'ok'); dlg.remove(); });
  });
}

function confirmDelete(m) {
  const dlg = document.createElement('dialog');
  dlg.className = 'dlg';
  dlg.innerHTML = `<form method="dialog">
    <h3>${esc(dname(m))} 님을 삭제할까요?</h3>${m.alias && m.name ? `<p class="help">구글 이름: ${esc(m.name)}${m.email ? ` (${esc(m.email)})` : ''}</p>` : ''}
    <p>이 멤버의 계산기·관리기 데이터가 모두 지워지고 되돌릴 수 없습니다.</p>
    <label class="row"><input type="checkbox" id="blk" checked> 다시 로그인해도 가입되지 않게 차단</label>
    <div class="dlg-actions"><button class="btn ghost" value="cancel">취소</button><button class="btn danger" value="ok" id="okdel">삭제</button></div>
  </form>`;
  document.body.appendChild(dlg);
  dlg.showModal();
  dlg.addEventListener('close', async () => {
    const block = $('#blk', dlg).checked;
    const ok = dlg.returnValue === 'ok';
    dlg.remove();
    if (!ok) return;
    try { await store.deleteMember(m, block); toast(`${dname(m)} 님을 삭제했습니다.`); route(); }
    catch (e) { toast('삭제하지 못했습니다: ' + e.message, 'err'); }
  });
}

// ---------------------------------------------------------------------
//  멤버 덱 화면
// ---------------------------------------------------------------------
async function openDeck(uid, tab, sub) {
  const same = page && page.uid === uid;
  if (!same) {
    await flush();
    app.innerHTML = `${header()}<main class="wrap"><p class="loading">덱을 불러오는 중…</p></main>`;
    wireHeader();
    let member, deck;
    try {
      [member, deck] = await Promise.all([store.getMember(uid), store.getDeck(uid)]);
    } catch (e) { $('main').innerHTML = `<p class="err">불러오지 못했습니다: ${esc(e.message)}</p>`; return; }
    if (!member) { $('main').innerHTML = '<p class="err">없는 멤버이거나 삭제된 멤버입니다. <a href="#home">멤버 목록으로</a></p>'; return; }
    // 본인 덱은 수정 가능, 관리자·부관리자는 다른 멤버 덱도 수정 가능
    page = { uid, member, deck: normalize(deck), ro: uid !== me.uid && !me.admin && !me.sub };
  }
  page.tab = tab === 'mgr' ? 'mgr' : 'calc';
  page.sub = MGR_TABS.some(([k]) => k === sub) ? sub : 'team';
  renderDeck();
}

function renderDeck() {
  const P = page;
  bind(P.deck, P.ro);
  const nick = P.deck.manager.team.nickname;
  app.innerHTML = `${header()}
  <main class="wrap deck ${P.ro ? 'readonly' : ''}">
    <div class="deck-head">
      <div class="who big">${avatar(P.member, 'lg')}<div>
        <h1>${esc(dname(P.member))}${nick ? ` <small>${esc(nick)}</small>` : ''}</h1>
        <p>${P.ro ? '<span class="badge view">보기 전용</span> 다른 멤버의 덱은 볼 수만 있습니다.'
          : P.uid !== me.uid ? `<span class="badge admin">${me.admin ? '관리자' : '부관리자'} 수정</span> 다른 멤버의 덱입니다. 입력하면 이 멤버의 덱에 자동으로 저장됩니다. <span class="save" id="savestate">저장됨</span>`
          : '내 덱 · 입력하면 자동으로 저장됩니다. <span class="save" id="savestate">저장됨</span>'}</p>
      </div></div>
      <div class="deck-actions">
        <button class="btn ghost" id="xl-out" title="입력값과 계산 결과를 엑셀(.xlsx) 파일로 저장합니다">엑셀 내보내기</button>
        ${P.ro ? '' : `<label class="btn ghost" title="기존 POTM 엑셀(.xlsm) 또는 이 사이트에서 내보낸 엑셀을 불러옵니다">엑셀 가져오기<input type="file" id="xl" accept=".xlsm,.xlsx,.xls" hidden></label>
        <button class="btn ghost" id="reset-tab">이 탭 비우기</button>`}
      </div>
    </div>
    <div class="board" role="group" aria-label="점수판">
      <div class="cell main"><span class="lbl">${P.tab === 'calc' ? '계산기 총 보정' : '관리기 총 보정'}</span><b id="sb-total">0</b></div>
      <div class="cell"><span class="lbl">타자 합</span><b id="sb-bat">0</b></div>
      <div class="cell"><span class="lbl">투수 합</span><b id="sb-pit">0</b></div>
      <div class="cell"><span class="lbl">타자 평균</span><b id="sb-bavg">0</b></div>
      <div class="cell"><span class="lbl">투수 평균</span><b id="sb-pavg">0</b></div>
    </div>
    <div class="tabs" role="tablist">
      <a role="tab" href="${link(P.uid)}" class="${P.tab === 'calc' ? 'on' : ''}">덱 보정 계산기</a>
      <a role="tab" href="${link(P.uid, 'mgr', P.sub)}" class="${P.tab === 'mgr' ? 'on' : ''}">덱 보정 관리기</a>
    </div>
    ${P.tab === 'mgr' ? `<div class="subtabs">${MGR_TABS.map(([k, l]) => `<a href="${link(P.uid, 'mgr', k)}" class="${P.sub === k ? 'on' : ''}">${l}</a>`).join('')}</div>` : ''}
    <div id="view">${P.tab === 'calc' ? renderCalc(P.deck) : renderManager(P.deck, P.sub)}</div>
    ${datalists()}
  </main>`;
  wireHeader();
  const view = $('#view');
  $('#xl-out').onclick = onExport;
  if (!P.ro) {
    view.addEventListener('input', onEdit);
    view.addEventListener('change', onEdit);
    $('#xl').onchange = onImport;
    $('#reset-tab').onclick = resetTab;
    view.addEventListener('pointerdown', onDragStart);
    view.addEventListener('click', (e) => {
      const b = e.target.closest('[data-calc-import]'); if (b) importFromCalc(b.dataset.calcImport);
      const c = e.target.closest('[data-pc-clear]'); if (c) setCmpRow(c.dataset.pcClear, null);
    });
    view.addEventListener('change', (e) => {
      const el = e.target.closest('[data-pc-load]');
      if (el && el.value !== '') setCmpRow(el.dataset.pcLoad, Number(el.value));
    });
    // 목록을 열 때 계산기 표의 현재 선수로 다시 채움 (표에 방금 입력한 선수도 보이게)
    const refreshLoad = (e) => {
      const el = e.target.closest && e.target.closest('[data-pc-load]');
      if (!el) return;
      const html = cmpLoadOptions(page.deck, el.dataset.pcLoad[0]);
      if (el.innerHTML !== html) el.innerHTML = html;
    };
    view.addEventListener('mousedown', refreshLoad);
    view.addEventListener('focusin', refreshLoad);
  }
  refreshOutputs();
}

// ---- 투수 행 끌어서 순서 바꾸기 (SP끼리, RP끼리) ----
function onDragStart(e) {
  const handle = e.target.closest('.drag');
  if (!handle || page.ro || e.button > 0) return;
  const row = handle.closest('tr');
  const tbody = row.parentElement;
  const group = row.dataset.dragGroup;
  const groupRows = () => [...tbody.querySelectorAll(`tr[data-drag-group="${group}"]`)];
  const labels = groupRows().map((r) => $('.pos-l', r).textContent); // 자리 이름은 위에서부터 고정
  const relabel = () => groupRows().forEach((r, k) => ($('.pos-l', r).textContent = labels[k]));
  e.preventDefault();
  row.classList.add('dragging');
  // 행을 DOM에서 옮기면 포인터 캡처가 풀리므로 이벤트는 window에서 받음
  const pid = e.pointerId;

  const onMove = (ev) => {
    if (ev.pointerId !== pid) return;
    const others = groupRows().filter((r) => r !== row);
    const before = others.find((r) => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    const last = others[others.length - 1];
    if (before) { if (row.nextElementSibling !== before) tbody.insertBefore(row, before); }
    else if (last.nextElementSibling !== row) tbody.insertBefore(row, last.nextElementSibling);
    relabel();
  };
  const onEnd = (ev) => {
    if (ev.pointerId !== pid) return;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onEnd);
    window.removeEventListener('pointercancel', onEnd);
    row.classList.remove('dragging');
    const order = groupRows().map((r) => Number(r.dataset.idx));
    const slots = [...order].sort((a, b) => a - b);
    const changed = order.some((o, k) => o !== slots[k]);
    if (!changed) return;
    const moved = ev.type === 'pointerup';
    if (moved) {
      // 선수 정보는 함께 옮기고 포지션 이름(pos)은 자리에 남김
      const arr = getPath(page.deck, tbody.dataset.reorder);
      const items = order.map((o) => arr[o]);
      const poss = slots.map((s) => arr[s].pos);
      slots.forEach((s, k) => (arr[s] = { ...items[k], pos: poss[k] }));
    }
    const y = window.scrollY;
    renderDeck(); // 취소됐거나 바뀌었으면 데이터 기준으로 다시 그림
    window.scrollTo(0, y);
    if (moved) scheduleSave();
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onEnd);
  window.addEventListener('pointercancel', onEnd);
}

function parseInput(el) {
  const t = el.dataset.t;
  if (t === 'bool') return el.checked;
  if (t === 'num') {
    if (el.value === '') return '';
    const x = Number(el.value);
    return Number.isFinite(x) ? x : '';
  }
  return el.value;
}
function onEdit(e) {
  const el = e.target;
  if (!el.dataset || !el.dataset.path || page.ro) return;
  if (e.type === 'input' && (el.tagName === 'SELECT' || el.type === 'checkbox')) return;
  setPath(page.deck, el.dataset.path, parseInput(el));
  refreshOutputs();
  scheduleSave();
}

function results() {
  const c = computeCalc(page.deck.calc);
  const m = computeManager(page.deck.manager);
  return { c, m };
}
function refreshOutputs() {
  const { c, m } = results();
  const o = page.tab === 'calc' ? calcOutputs(page.deck, c) : managerOutputs(page.deck, m);
  document.querySelectorAll('[data-out]').forEach((el) => {
    const k = el.dataset.out;
    if (k in o) el.textContent = o[k];
  });
  const r = page.tab === 'calc' ? c : m;
  $('#sb-total').textContent = fmt(r.total, 1);
  $('#sb-bat').textContent = fmt(r.batterSum, 1);
  $('#sb-pit').textContent = fmt(r.pitcherSum, 1);
  $('#sb-bavg').textContent = fmt(r.batterAvg, 1);
  $('#sb-pavg').textContent = fmt(r.pitcherAvg, 1);
  document.querySelectorAll('.status').forEach((el) => el.classList.toggle('bad', !String(el.textContent).startsWith('✅')));
}

// ---- 저장 ----
function setSaveState(t, cls = '') { const el = $('#savestate'); if (el) { el.textContent = t; el.className = 'save ' + cls; } }
function scheduleSave() {
  dirty = true;
  setSaveState('저장 대기…', 'pending');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 800);
}
async function flush() {
  clearTimeout(saveTimer);
  if (!dirty || !page || page.ro || saving) return;
  saving = true; dirty = false;
  setSaveState('저장 중…', 'pending');
  try {
    const { c, m } = results();
    const team = page.deck.manager.team.team || '';
    await store.saveDeck(page.uid, page.deck, { calcTotal: round1(c.total), mgrTotal: round1(m.total), nickname: page.deck.manager.team.nickname || '', team });
    setSaveState('저장됨');
    if (page.uid === me.uid && me.team !== team) {
      // 구단을 바꾸면 화면의 아이콘도 바로 바꿈
      me.team = team; page.member.team = team;
      document.querySelectorAll('.top .avatar, .deck-head .avatar').forEach((el) => (el.outerHTML = avatar(me, el.classList.contains('lg') ? 'lg' : 'sm')));
    }
  } catch (e) {
    dirty = true;
    setSaveState('저장 실패', 'err');
    toast('저장하지 못했습니다: ' + e.message, 'err');
  } finally {
    saving = false;
    if (dirty) scheduleSave();
  }
}
const round1 = (x) => Math.round(x * 10) / 10;
window.addEventListener('beforeunload', (e) => { if (dirty) { flush(); e.preventDefault(); } });

// ---- 엑셀 가져오기 ----
async function loadSheetJS() {
  if (window.XLSX) return window.XLSX;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
    s.onload = res; s.onerror = () => rej(new Error('엑셀 도구를 불러오지 못했습니다.'));
    document.head.appendChild(s);
  });
  return window.XLSX;
}
// 내보내기는 서식(색·테두리·드롭다운)까지 쓰는 ExcelJS 사용
async function loadExcelJS() {
  if (window.ExcelJS) return window.ExcelJS;
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
    s.onload = res; s.onerror = () => rej(new Error('엑셀 도구를 불러오지 못했습니다.'));
    document.head.appendChild(s);
  });
  return window.ExcelJS;
}
async function onImport(e) {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const XLSX = await loadSheetJS();
    const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
    // 이 사이트에서 내보낸 파일이면 숨김 시트의 원본으로 그대로 복원
    const saved = readExported(wb);
    if (saved) {
      if (!(await ask(`${f.name}의 계산기·관리기 내용으로 지금 데이터를 덮어쓸까요?`, '이 사이트에서 내보낸 파일입니다(엑셀에서 고친 값 포함). 지금 입력된 값은 사라집니다.', '덮어쓰기'))) return;
      const d = normalize(saved);
      page.deck.calc = d.calc;
      page.deck.manager = d.manager;
      renderDeck();
      scheduleSave();
      toast('계산기·관리기 데이터를 가져왔습니다.');
      return;
    }
    const get = (sh, a) => { const ws = wb.Sheets[sh]; const c = ws && ws[a]; return c ? c.v : null; };
    const hasC = wb.SheetNames.includes(SHEETS.SHEET_CALC), hasM = wb.SheetNames.includes(SHEETS.SHEET_MGR);
    if (!hasC && !hasM) throw new Error(`'${SHEETS.SHEET_CALC}' 또는 '${SHEETS.SHEET_MGR}' 시트가 없는 파일입니다.`);
    const parts = [hasC && '계산기', hasM && '관리기'].filter(Boolean).join('·');
    if (!(await ask(`${f.name}의 ${parts} 내용으로 지금 데이터를 덮어쓸까요?`, '지금 입력된 값은 사라집니다.', '덮어쓰기'))) return;
    if (hasC) page.deck.calc = normalize({ calc: importCalc(get) }).calc;
    if (hasM) page.deck.manager = normalize({ manager: importManager(get) }).manager;
    renderDeck();
    scheduleSave();
    toast(`${parts} 데이터를 가져왔습니다.`);
  } catch (err) { toast('가져오지 못했습니다: ' + err.message, 'err'); }
}
// ---- 엑셀 내보내기 ----
async function onExport() {
  const btn = $('#xl-out');
  btn.disabled = true;
  try {
    const ExcelJS = await loadExcelJS();
    const who = page.deck.manager.team.nickname || dname(page.member);
    const bytes = await workbookBytes(ExcelJS, buildWorkbook(page.deck, who));
    const d = new Date();
    const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const safe = String(who).replace(/[\\/:*?"<>|]/g, '_').trim() || '덱';
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `덱보정_${safe}_${ymd}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    toast('엑셀 파일로 내보냈습니다.');
  } catch (err) { toast('내보내지 못했습니다: ' + err.message, 'err'); }
  finally { btn.disabled = false; }
}
// 선수 비교 한 줄: from = 계산기 표의 행 번호(불러오기) 또는 null(지우기)
function setCmpRow(key, from) {
  const [kind, i] = key.split('.');
  // 투수는 역할(선발/중계/마무리)도 저장: 계산기 표의 자리(1~5SP / 1~6RP / CP)에서 정함
  const blank = kind === 'b' ? blankBatter : () => ({ ...blankPitcher(), role: '선발' });
  const src = from === null ? null : (kind === 'b' ? page.deck.calc.batters : page.deck.calc.pitchers)[from];
  const role = kind === 'p' && src ? { role: from < 5 ? '선발' : from === 11 ? '마무리' : '중계' } : {};
  page.deck.calc.playerCmp[kind][Number(i)] = src ? { ...blank(), ...JSON.parse(JSON.stringify(src)), pos: '', ...role } : blank();
  const y = window.scrollY;
  renderDeck();
  window.scrollTo(0, y);
  scheduleSave();
}

// 덱 보정 계산기의 타자/투수 → 관리기 선수 DB
async function importFromCalc(kind) {
  const label = kind === 'b' ? '타자' : '투수';
  const rows = (kind === 'b' ? page.deck.calc.batters : page.deck.calc.pitchers).filter((r) => String(r.name || '').trim());
  if (!rows.length) return toast(`덱 보정 계산기에 이름이 입력된 ${label}가 없습니다.`, 'err');
  const ok = await ask(`계산기 ${label} ${rows.length}명을 DB로 불러올까요?`,
    '빈 칸에 추가하고, 전에 계산기에서 불러온 선수는 최신 값으로 갱신합니다. DB에 직접 입력한 같은 이름의 선수는 건드리지 않습니다. 스탯(파워·정확·선구·인내 / 변화·구위)·각성·스킬은 옮기지 않으니 DB에서 직접 입력하세요. 이름이 87`이만수처럼 연도로 시작하면 연도 칸(1987)도 채웁니다.',
    '불러오기', 'primary');
  if (!ok) return;
  const db = kind === 'b' ? page.deck.manager.dbB : page.deck.manager.dbP;
  const r = importCalcToDB(kind, page.deck.calc[kind === 'b' ? 'batters' : 'pitchers'], db);
  const y = window.scrollY;
  renderDeck();
  window.scrollTo(0, y);
  if (r.added.length || r.updated.length) scheduleSave();
  const parts = [];
  if (r.added.length) parts.push(`추가 ${r.added.length}명`);
  if (r.updated.length) parts.push(`갱신 ${r.updated.length}명`);
  if (r.skipped.length) parts.push(`직접 입력한 선수와 이름이 같아 건너뜀: ${r.skipped.join(', ')}`);
  if (r.full.length) parts.push(`DB가 꽉 차서 못 넣음: ${r.full.join(', ')}`);
  toast(parts.join(' · ') || '바뀐 내용이 없습니다.', r.full.length || r.skipped.length ? 'err' : '');
}

async function resetTab() {
  const name = page.tab === 'calc' ? '덱 보정 계산기' : '덱 보정 관리기';
  if (!(await ask(`${name}의 입력값을 모두 지울까요?`, '되돌릴 수 없습니다.', '모두 지우기'))) return;
  if (page.tab === 'calc') page.deck.calc = defaultCalc(); else page.deck.manager = defaultManager();
  renderDeck();
  scheduleSave();
}

// ---------------------------------------------------------------------
//  라우터
// ---------------------------------------------------------------------
function route() {
  if (!me) return renderLogin();
  if (!me.alias) return renderAlias();
  if (location.hash === '#admin') return me.admin ? renderAdmin() : renderHome();
  const m = location.hash.match(/^#u-([A-Za-z0-9_-]+?)-(calc|mgr)(?:-(team|lineup|dbB|dbP))?$/);
  if (m) return openDeck(m[1], m[2], m[3]);
  return renderHome();
}
window.addEventListener('hashchange', route);

// 하단 "최종 업데이트" — 배포 때 기록되는 version.json 을 읽음 (없으면 표시 안 함)
async function showUpdated() {
  try {
    const res = await fetch('version.json', { cache: 'no-store' });
    if (!res.ok) return;
    const d = new Date((await res.json()).updated);
    if (isNaN(d)) return;
    const text = d.toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' });
    const foot = $('#site-foot');
    foot.textContent = `최종 업데이트 ${text}`;
    foot.hidden = false;
  } catch {}
}

(async function main() {
  showUpdated();
  app.innerHTML = '<p class="loading">불러오는 중…</p>';
  try { store = await createStore(); } catch (e) { app.innerHTML = `<p class="err">초기화 실패: ${esc(e.message)} — config.js의 Firebase 설정을 확인하세요.</p>`; return; }
  store.onAuth((u, msg) => {
    const changed = (me && me.uid) !== (u && u.uid);
    me = u; authMsg = msg || '';
    if (changed) page = null;
    route();
  });
})();
