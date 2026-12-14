// 웹 덱 → 엑셀(.xlsx) 내보내기 (계산 칸은 엑셀 수식, '덱파워 계산기' 디자인)
// - 입력칸은 값, 계산칸은 엑셀 수식 + 웹 엔진이 계산한 값(수식을 못 읽는 미리보기에서도 보이게)으로 씁니다.
// - 수식이 참조하는 스킬점수표·각성표·배율표 등은 '기준표' 시트에 함께 넣습니다(calc.js·data.js에서 생성).
// - 색·테두리·드롭다운은 ExcelJS로 씁니다(SheetJS 무료판은 서식을 저장하지 못함).
// - 파일을 열면 엑셀이 전체를 다시 계산하도록 설정합니다(fullCalcOnLoad).
// - 숨김 시트 _data에 덱 원본(JSON)을 넣어 두고, 다시 가져올 때는 그 위에 엑셀에서 고친 입력값을 덮어씁니다.
import { DATA } from './data.js';
import {
  computeCalc, computeManager, computeBatterDB, computePitcherDB, OPTIONS, PITCH_W, BAT_W,
  SETDECK_KEYS, SETDECK_LABELS, potmBonus, relayOrder, _x,
} from './calc.js';

export const DATA_SHEET = '_data';
const LAYOUT = 4; // 시트 배치가 바뀌면 올림 (가져오기에서 확인)
const CHUNK = 30000; // 엑셀 셀 하나의 글자 수 한도(32767) 아래로 나눠 담음
const SH = { ref: '기준표', calc: '계산기', team: '팀정보', lineup: '라인업', dbB: '타자DB', dbP: '투수DB' };

// ---------------------------------------------------------------------
//  공통 도구
// ---------------------------------------------------------------------
const s = (v) => (v === null || v === undefined ? '' : String(v)).trim();
const colName = (c) => { let o = ''; c += 1; while (c) { const m = (c - 1) % 26; o = String.fromCharCode(65 + m) + o; c = Math.floor((c - 1) / 26); } return o; };
const colIdx = (l) => l.split('').reduce((t, ch) => t * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const sref = (sheet, a) => `'${sheet}'!${a}`;
const absA = (a) => a.replace(/^([A-Z]+)(\d+)$/, '$$$1$$$2');
const rng = (sheet, c, r0, r1) => `'${sheet}'!$${c}$${r0}:$${c}$${r1}`;
// 엑셀 MATCH/VLOOKUP은 ~ * ? 를 와일드카드로 보므로 이름·스킬 키에서는 다른 글자로 바꿔 비교
const escJs = (t) => String(t).replace(/~/g, '∼').replace(/\*/g, '＊').replace(/\?/g, '？');
const ESC = (e) => `SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(${e},"~","∼"),"*","＊"),"?","？")`;
const TR = (a) => `TRIM(${a})`;
const ON = (cond, x = 1) => `IF(${cond},${x},0)`;
const NUM = '0.00';
const isBullF = (e) => `OR(${e}="RP",${e}="CP",${e}="중계",${e}="마무리",${e}="불펜")`;
const LIST = (a) => `"${a.filter((x) => x !== '').join(',')}"`;
const OX01 = '"0,1"';

// ---- 서식 ('덱파워 계산기' 파일의 색·테두리) ----
const STY = {
  plain: {},
  note: { align: 'left' },
  sheetTitle: { font: { bold: true, size: 14 }, align: 'left' },
  title: { font: { bold: true, size: 24 }, fill: 'FFE2EFD9' },
  total: { font: { bold: true, size: 24, color: 'FFFF0000' }, fill: 'FFE2EFD9', numFmt: '#,##0.0' },
  totalS: { font: { bold: true, size: 14, color: 'FFFF0000' }, fill: 'FFE2EFD9', border: 1, numFmt: '#,##0.0' },
  label: { fill: 'FFF7C7AC', border: 1 },
  labelB: { font: { bold: true }, fill: 'FFF7C7AC', border: 1 },
  yellow: { fill: 'FFF7F0AC', border: 1 },
  head: { border: 1, wrap: 1 },
  headC: { fill: 'FFD9D9D9', border: 1, wrap: 1 },
  in: { fill: 'FFFFFFFF', border: 1 },
  pos: { border: 1 },
  sub: { font: { bold: true }, border: 1 },
  key: { font: { bold: true }, fill: 'FFD9D9D9', border: 1, numFmt: NUM },
  calc: { fill: 'FFF2F2F2', border: 1 },
  helper: { font: { size: 9, color: 'FF7F7F7F', italic: true }, fill: 'FFF2F2F2', border: 1 },
};

function decodeRange(range) {
  const [a, b = a] = range.split(':');
  const pa = a.match(/^([A-Z]+)(\d+)$/), pb = b.match(/^([A-Z]+)(\d+)$/);
  return { c0: colIdx(pa[1]), r0: +pa[2], c1: colIdx(pb[1]), r1: +pb[2] };
}

function sheet(name) {
  const cells = {};
  const merges = [], valids = [], boxes = [], heights = {};
  let widths = null, frozen = null;
  const touch = (addr) => cells[addr] || (cells[addr] = {});
  const set = (addr, v, f, z, st) => {
    if (v === undefined || v === null) v = '';
    if (!f && v === '' && !st && !cells[addr]) return; // 빈 칸은 만들지 않음
    const c = touch(addr);
    if (typeof v === 'number') { c.t = 'n'; c.v = Number.isFinite(v) ? v : 0; }
    else if (typeof v === 'boolean') { c.t = 'b'; c.v = v; }
    else if (v !== '' || f) { c.t = 's'; c.v = String(v); }
    if (f) c.f = f;
    if (z) c.z = z;
    if (st) c.st = st;
  };
  const row = (r, c0, values, st) => values.forEach((v, j) => set(colName(colIdx(c0) + j) + r, v, null, null, st));
  const each = (range, fn) => {
    const { c0, r0, c1, r1 } = decodeRange(range);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) fn(colName(c) + r);
  };
  const api = {
    name, cells, merges, valids, boxes, heights,
    set, row, each,
    style: (range, st, z) => each(range, (a) => { const c = touch(a); c.st = st; if (z) c.z = z; }),
    box: (range) => boxes.push(range),
    merge: (range) => merges.push(range),
    valid: (range, list, strict = true) => valids.push({ range, list, strict }),
    height: (r, h) => { heights[r] = h; },
    freeze: (x, y) => { frozen = { x, y }; },
    finish: (w) => { if (w) widths = w; return api; },
    get widths() { return widths; },
    get frozen() { return frozen; },
  };
  return api;
}

// ---------------------------------------------------------------------
//  기준표 (수식이 참조하는 표)
// ---------------------------------------------------------------------
const BP_COL = { sp: 2, spSum: 7, rpSum: 8, cp: 9, denom: 10, role: 11, w: 17, b: 29, relay: 41, roleText: 42 }; // INDEX 열 번호(1부터)

function buildRef() {
  const sh = sheet(SH.ref);
  let col = 0;
  const table = (title, head, rows) => {
    const c0 = col, r0 = 3, r1 = r0 + Math.max(rows.length, 1) - 1;
    sh.set(colName(c0) + '1', title, null, null, 'labelB');
    head.forEach((h, j) => sh.set(colName(c0 + j) + '2', h, null, null, 'head'));
    rows.forEach((rw, i) => rw.forEach((v, j) => sh.set(colName(c0 + j) + (r0 + i), v)));
    col += head.length + 1;
    const C = (j) => colName(c0 + j);
    return {
      all: `'${SH.ref}'!$${C(0)}$${r0}:$${C(head.length - 1)}$${r1}`,
      col: (j) => rng(SH.ref, C(j), r0, r1),
      keys: rng(SH.ref, C(0), r0, r1),
      rowRange: (i, j1, j2) => `'${SH.ref}'!$${C(j1)}$${r0 + i}:$${C(j2)}$${r0 + i}`,
      headRange: (j1, j2) => `'${SH.ref}'!$${C(j1)}$2:$${C(j2)}$2`,
    };
  };

  const potmKeys = [...OPTIONS.potm.filter(Boolean), '라올'];
  const POTM = table('POTM 보너스', ['POTM', '보너스'], potmKeys.map((k) => [k, potmBonus(k)]));

  const grades = [...new Set([...OPTIONS.grade, ...OPTIONS.sr, ...OPTIONS.gakjamCalc, ...Object.keys(DATA.potential), ...Object.keys(DATA.potentialBullpen || {})])].filter(Boolean);
  const GRADE = table('등급 점수',
    ['등급', '풀스윙', '클러치', '각잠(계산기)', '장억 선발', '장억 불펜', '침착 선발', '침착 불펜', '잠재 풀', '잠재 클', '잠재 장 선발', '잠재 침 선발', '잠재 각잠', '잠재 장 불펜', '잠재 침 불펜'],
    grades.map((g) => [g, _x.fullSwingPts(g), _x.clutchPts(g), _x.gakjamPts(g), _x.longPts(g, '선발'), _x.longPts(g, '불펜'), _x.calmPts(g, '선발'), _x.calmPts(g, '불펜'),
      _x.potential(g, 0), _x.potential(g, 1), _x.potential(g, 2, '선발'), _x.potential(g, 3, '선발'), _x.potential(g, 4), _x.potential(g, 2, '불펜'), _x.potential(g, 3, '불펜')]));

  const levels = [...new Set([...OPTIONS.buffBatter, ...OPTIONS.buffPitcher, ...OPTIONS.catcherLead])];
  const BUFF = table('국에·포수리드', ['단계', '타자 국에 상승치', '타자 국에 점수', '투수 국에 선발', '투수 국에 불펜', '포수리드 선발', '포수리드 불펜'],
    levels.map((l) => [l, _x.natBatter(l), _x.buffBatter(l), _x.buffPitcher(l, '선발'), _x.buffPitcher(l, '불펜'), _x.buffCatcher(l, '선발'), _x.buffCatcher(l, '불펜')]));

  const avg = _x.BAT_W_SUM / 9;
  const BATW = table('타순 배율 (0 = 타순 없음·중복)', ['타순', '파워', '정확', '선구', '인내', '기타'],
    Array.from({ length: 10 }, (_, o) => [o, ...['p', 'c', 'e', 'i', 'etc'].map((k) => (o ? BAT_W[k][o - 1] : avg))]));

  const bpRows = [];
  const tacRoles = [];
  for (const tac of OPTIONS.tactic) {
    for (const win of OPTIONS.winTeam) {
      for (const chase of OPTIONS.chaseTeam) {
        const b = _x.bullpen(tac, win, chase);
        const sp = b.sp.reduce((t, x) => t + x, 0);
        const roles = Array.from({ length: 6 }, (_, k) => b.roles[k] || '');
        bpRows.push([`${tac}|${win}|${chase}`, ...b.sp, sp, b.rpSum, b.cp, sp + b.rpSum + b.cp, ...roles,
          ...OPTIONS.rpRoles.map((r) => b.weight(r)), ...OPTIONS.rpRoles.map((r) => b.bonus(r)),
          relayOrder(tac), b.roles.map((x) => `${x} ×${b.weight(x)}`).join(' · ')]);
      }
      if (win === OPTIONS.winTeam[0]) _x.bullpen(tac, win, '기본').roles.forEach((r) => tacRoles.push([`${tac}|${r}`]));
    }
  }
  const BP = table('투수 전술 (투수전술|승리조|추격조)',
    ['키', '선발1', '선발2', '선발3', '선발4', '선발5', '선발 합', '중계 합', '마무리', '전체 합', '1RP', '2RP', '3RP', '4RP', '5RP', '6RP',
      ...OPTIONS.rpRoles.map((r) => `${r} 배율`), ...OPTIONS.rpRoles.map((r) => `${r} 전술보너스`), '중계 순서', '보직별 배율'], bpRows);
  const RP = table('중계 보직', ['보직'], OPTIONS.rpRoles.map((r) => [r]));
  const TACROLE = table('전술별 보직', ['전술|보직'], tacRoles);

  const POTTEUM = table('포틈', ['종류', '보너스'], Object.entries(DATA.potteum).map(([k, v]) => [k, v]));
  const flat = (obj) => Object.entries(obj).flatMap(([g, aw]) => Object.entries(aw).map(([a, v]) => [`${g}|${a}`, ...v]));
  const AWB = table('타자 각성', ['종류|각성', '파워', '정확', '선구', '인내'], flat(DATA.batterAwaken));
  const AWP = table('투수 각성', ['종류|각성', '변화', '구위'], flat(DATA.pitcherAwaken));
  const TYPEB = table('타자 종류 공통', ['종류', '파워', '정확', '선구', '인내'], Object.entries(DATA.batterTypeCommon).map(([k, v]) => [k, ...v]));
  const TYPEP = table('투수 종류 공통', ['종류', '변화', '구위'], Object.entries(DATA.pitcherTypeCommon).map(([k, v]) => [k, ...v]));
  const BASELV = table('원점수 스킬 레벨', ['종류', '스킬1', '스킬2', '스킬3'], Object.entries(_x.BASE_SKILL_TYPES).map(([k, v]) => [k, ...v]));

  // 스킬점수: 이름(예전 이름·선발/불펜 구분 이름 포함)|포지션 → Lv5~10 점수. 웹과 같은 규칙(findSkill)으로 미리 풀어 둠
  const tags = new Set(Object.values(_x.ROLE_TAGS).flat());
  const skillRows = (tbl, posKeys) => {
    const names = new Set([...tbl.rows.keys(), ...Object.keys(tbl.alias), ...Object.values(tbl.alias)]);
    for (const nm of [...names]) {
      const m = nm.match(/^(.*)\(([^()]*)\)$/);
      if (!m) continue;
      const parts = m[2].split(',');
      if (tags.has(parts[parts.length - 1])) names.add(parts.length > 1 ? `${m[1]}(${parts.slice(0, -1).join(',')})` : m[1]);
    }
    const out = [], seen = new Set();
    for (const nm of names) {
      for (const pk of posKeys) {
        const row = _x.findSkill(tbl, nm, pk || undefined);
        const key = `${escJs(nm)}|${pk}`;
        if (!row || seen.has(key.toUpperCase())) continue;
        seen.add(key.toUpperCase());
        out.push([key, ...Array.from({ length: 6 }, (_, k) => Number(row[k]) || 0)]);
      }
    }
    return out;
  };
  const SKB = table('타자 스킬점수 (이름|)', ['이름|', 'Lv5', 'Lv6', 'Lv7', 'Lv8', 'Lv9', 'Lv10'], skillRows(_x.SKILL_B, ['']));
  const SKP = table('투수 스킬점수 (이름|포지션)', ['이름|포지션', 'Lv5', 'Lv6', 'Lv7', 'Lv8', 'Lv9', 'Lv10'], skillRows(_x.SKILL_P, ['SP', 'RP', 'CP']));

  // 확률표(이하 최대값 찾기): 키 = 묶음번호×1,000,000 + 기준값
  const groups = [], probRows = [];
  const addProb = (id, obj) => Object.entries(obj).forEach(([g, rows]) => {
    const gid = groups.length + 1;
    groups.push([`${id}|${g}`, gid]);
    rows.forEach(([k, v]) => probRows.push([gid * 1e6 + k, gid, v]));
  });
  addProb('skB', DATA.skillProbBatter);
  addProb('skP', DATA.skillProbPitcher);
  addProb('tr', DATA.trainProb);
  const PGRP = table('확률표 묶음', ['표|종류', '번호'], groups);
  const PROB = table('확률표 (이하 최대값)', ['키', '번호', '확률'], probRows);
  const SPEC = table('특재 확률 (종류|변구합)', ['종류|합', '확률'], Object.entries(DATA.specialProb).flatMap(([t, rows]) => rows.map(([k, v]) => [`${t}|${k}`, v])));
  const PTK = table('포특 (행별 레벨 1~20)', [...Array.from({ length: 20 }, (_, k) => k + 1)], DATA.pottukRows.map((r) => Array.from({ length: 20 }, (_, k) => Number(r[k]) || 0)));

  const DEBUFF = table('가사·저니 감점', ['단계', '가사 타자', '가사 선발', '가사 불펜', '저니 타자', '저니 선발', '저니 불펜'],
    OPTIONS.debuff.filter(Boolean).map((lv) => [lv, ...['gasa', 'journey'].flatMap((k) => ['타자', '선발', '불펜'].map((w) => _x.debuffPts(k, lv, w)))]));
  // 드롭다운용 스킬 이름 목록 (목록에 없는 이름도 입력 가능)
  const SKNB = table('타자 스킬 이름', ['이름'], [..._x.SKILL_B.rows.keys()].filter(Boolean).map((n) => [n]));
  const SKNP = table('투수 스킬 이름', ['이름'], [..._x.SKILL_P.rows.keys()].filter(Boolean).map((n) => [n]));

  return { sh, POTM, GRADE, BUFF, BATW, BP, RP, TACROLE, POTTEUM, AWB, AWP, TYPEB, TYPEP, BASELV, SKB, SKP, PGRP, PROB, SPEC, PTK, DEBUFF, SKNB: SKNB.keys, SKNP: SKNP.keys };
}

// ---- 수식 조각 --------------------------------------------------------
function frag(R) {
  const grade = (cell, col) => `IFERROR(VLOOKUP(TRIM(${cell}),${R.GRADE.all},${col},0),0)`;
  const buff = (cell, col) => `IFERROR(VLOOKUP(${cell},${R.BUFF.all},${col},0),0)`;
  const potm = (cell) => `IFERROR(VLOOKUP(TRIM(${cell}),${R.POTM.all},2,0),0)`;
  const skill = (tbl, name, lv, pk) => `IFERROR(IF(AND(ISNUMBER(${lv}),${lv}=INT(${lv}),${lv}>=5,${lv}<=10),INDEX(${tbl.all},MATCH(${ESC(TR(name))}&"|"&${pk},${tbl.keys},0),${lv}-3),0),0)`;
  const prob = (id, grp, x) => {
    const g = `IFERROR(VLOOKUP("${id}|"&${grp},${R.PGRP.all},2,0),0)`;
    const m = `MATCH(${g}*1000000+(${x}),${R.PROB.keys},1)`;
    return `IFERROR(IF(INDEX(${R.PROB.col(1)},${m})=${g},INDEX(${R.PROB.col(2)},${m}),""),"")`;
  };
  // 발사각: la 발사각, pw 최종 파워, sk 스킬점수
  const adj = (sk) => `IF(ROUND(${sk},2)<45,0,INT((ROUND(${sk},2)-45)/3+0.000000001)+1)`;
  const need = (la) => `IF(${la}<=16,162,162+(${la}-16)*3)`;
  const lpts = (la) => `IF(${la}<=14,3,IF(${la}<=18,7,5))`;
  const launchBonus = (la, pw, sk) => `IF(${la}<13,0,IF(${pw}+${adj(sk)}>=${need(la)},${lpts(la)},0))`;
  const launchText = (la, pw, sk) => {
    const mg = `(${pw}+${adj(sk)}-${need(la)})`;
    return `IF(${la}<13,"NO BONUS",IF(${mg}>=0,"O ("&${lpts(la)}&"점) / +"&ROUND(${mg},2),"X ("&${lpts(la)}&"점) / -"&ROUND(-${mg},2))&IF(${adj(sk)}>0," (스킬+"&${adj(sk)}&")",""))`;
  };
  // 타순 배율 반영 점수: ab = [파워, 정확, 선구, 인내] 비중 점수 식, score 보정스탯, ord 유효 타순(0~9)
  const share = (ab, score, ord) => {
    const w = (j) => `INDEX(${R.BATW.col(j)},${ord}+1)`;
    return `(${ab[0]})*${w(1)}+(${ab[1]})*${w(2)}+(${ab[2]})*${w(3)}+(${ab[3]})*${w(4)}+(${score}-((${ab[0]})+(${ab[1]})+(${ab[2]})+(${ab[3]})))*${w(5)}`;
  };
  const weight = (score, sh, ord) => `IF(${score}>0,${sh}/${score},INDEX(${R.BATW.col(5)},${ord}+1))`;
  const validOrder = (cell, range) => `IF(AND(ISNUMBER(${cell}),${cell}=INT(${cell}),${cell}>=1,${cell}<=9),IF(COUNTIF(${range},${cell})=1,${cell},0),0)`;
  const bp = (row, col) => `INDEX(${R.BP.all},${row},${col})`;
  const rpIdx = (role) => `MATCH(${role},${R.RP.keys},0)`;
  const rank = (range, first, cell) => `SUMPRODUCT((${range}>${cell})*1)+SUMPRODUCT((${first}:${cell}=${cell})*1)`;
  const pw = (role) => PITCH_W[role];
  // 가사·저니 감점: col 2~4 가사(타자·선발·불펜), 5~7 저니
  const debuff = (cell, col) => `IFERROR(VLOOKUP(TRIM(${cell}),${R.DEBUFF.all},${col},0),0)`;
  return { debuff, grade, buff, potm, skill, prob, launchBonus, launchText, share, weight, validOrder, bp, rpIdx, rank, pw };
}

// 입력칸 정의: [경로, 칸, 형식] — 쓰기와 다시 읽기에 함께 씀
// 계산기: '덱파워 계산기'와 같은 열 순서(B 포지션 · C 이름 · D 보정스탯 · E~P 입력) 뒤에 추가 요소를 붙임
const BAT_IN = [['pos', 'B', 'str'], ['name', 'C', 'str'], ['power', 'E', 'num'], ['contact', 'F', 'num'], ['eye', 'G', 'num'], ['patience', 'H', 'num'], ['skill', 'I', 'num'], ['white', 'J', 'num'], ['cold', 'K', 'num'],
  ['fullSwing', 'L', 'str'], ['clutch', 'M', 'str'], ['gakjam', 'N', 'str'], ['leftBat', 'O', 'bool'], ['launch', 'P', 'num'], ['order', 'Q', 'num'], ['potm', 'R', 'str'], ['gasa', 'S', 'str'], ['journey', 'T', 'str']];
const PIT_IN = [['pos', 'B', 'str'], ['name', 'C', 'str'], ['stuff', 'E', 'num'], ['velo', 'F', 'num'], ['skill', 'G', 'num'], ['long', 'H', 'str'], ['calm', 'I', 'str'], ['gakjam', 'J', 'str'], ['lefty', 'K', 'bool'],
  ['control', 'L', 'num'], ['potm', 'M', 'str'], ['gasa', 'N', 'str'], ['journey', 'O', 'str']];
const CALC_PANEL = ['Z', 'AA', 'AB']; // 오른쪽 점수 패널 열 (설명·항목·값)
const C = { bat0: 7, pit0: 20, cmpB0: 40, cmpP0: 44, pcB0: 49, pcP0: 54 };
const CALC_SET = [['batterBuff', 'H2'], ['pitcherBuff', 'H3'], ['catcherLead', 'H4'], ['tactic', 'P2'], ['winTeam', 'O4'], ['chaseTeam', 'P4']];
const TM = { lock0: 20, syn0: 28, sd0: 37 };
const LU = { bat0: 3, pit0: 16, sum0: 30 };
const DB0 = 3;
const SD_KEYS = [...SETDECK_KEYS.V, ...SETDECK_KEYS.X, ...SETDECK_KEYS.Z];
const LOCK_KEYS = ['p', 'c', 'e', 'i', 'v', 'g'];
const DBB_IN = [['s75', 'A', 'bool'], ['s180', 'B', 'bool'], ['s185', 'C', 'bool'], ['potteum', 'D', 'bool'], ['pos', 'E', 'str'], ['type', 'F', 'str'], ['awaken', 'G', 'str'], ['year', 'H', 'num'], ['name', 'I', 'str'],
  ['full', 'J', 'str'], ['clutch', 'K', 'str'], ['song', 'L', 'str'], ['gakjam', 'M', 'str'], ['sk1', 'N', 'str'], ['lv1', 'O', 'num'], ['sk2', 'P', 'str'], ['lv2', 'Q', 'num'], ['sk3', 'R', 'str'], ['lv3', 'S', 'num'],
  ...[0, 1, 2, 3].flatMap((k) => [0, 1, 2].map((j) => [`train.${k}.${j}`, colName(colIdx('T') + k * 3 + j), 'num'])),
  ['hand', 'AF', 'str'], ['launch', 'AG', 'num'], ['white', 'AH', 'num'], ['cold', 'AI', 'num']];
const DBP_IN = [['s75', 'A', 'bool'], ['s180', 'B', 'bool'], ['s190', 'C', 'bool'], ['potteum', 'D', 'bool'], ['pos', 'E', 'str'], ['type', 'F', 'str'], ['awaken', 'G', 'str'], ['year', 'H', 'num'], ['name', 'I', 'str'],
  ['jang', 'J', 'str'], ['chim', 'K', 'str'], ['byun', 'L', 'str'], ['gakjam', 'M', 'str'], ['sk1', 'N', 'str'], ['lv1', 'O', 'num'], ['sk2', 'P', 'str'], ['lv2', 'Q', 'num'], ['sk3', 'R', 'str'], ['lv3', 'S', 'num'],
  ...[0, 1, 2].flatMap((k) => [0, 1, 2].map((j) => [`train.${k}.${j}`, colName(colIdx('T') + k * 3 + j), 'num'])),
  ['lefty', 'AC', 'str']];
const CMP_B_IN = [['p', 'C'], ['c', 'D'], ['e', 'E']];
const CMP_P_IN = [['role', 'C', 'str'], ['velo', 'D', 'num'], ['stuff', 'E', 'num'], ['control', 'F', 'num']];
const PC_B_IN = BAT_IN.filter(([k]) => k !== 'pos' && k !== 'order');
const PC_P_IN = [...PIT_IN.filter(([k]) => k !== 'pos'), ['role', 'P', 'str']];

// 시트별 입력칸 목록: [시트, 덱 경로, 칸, 형식]
function inputFields(deck) {
  const out = [];
  const add = (sh, path, addr, t) => out.push([sh, path, addr, t]);
  CALC_SET.forEach(([k, a]) => add(SH.calc, `calc.settings.${k}`, a, 'str'));
  deck.calc.batters.forEach((_, i) => BAT_IN.forEach(([k, c, t]) => add(SH.calc, `calc.batters.${i}.${k}`, c + (C.bat0 + i), t)));
  deck.calc.pitchers.forEach((_, i) => PIT_IN.forEach(([k, c, t]) => add(SH.calc, `calc.pitchers.${i}.${k}`, c + (C.pit0 + i), t)));
  [0, 1].forEach((i) => CMP_B_IN.forEach(([k, c]) => add(SH.calc, `calc.compare.b.${i}.${k}`, c + (C.cmpB0 + i), 'num')));
  [0, 1].forEach((i) => CMP_P_IN.forEach(([k, c, t]) => add(SH.calc, `calc.compare.p.${i}.${k}`, c + (C.cmpP0 + i), t)));
  [0, 1, 2].forEach((i) => PC_B_IN.forEach(([k, c, t]) => add(SH.calc, `calc.playerCmp.b.${i}.${k}`, c + (C.pcB0 + i), t)));
  [0, 1, 2].forEach((i) => PC_P_IN.forEach(([k, c, t]) => add(SH.calc, `calc.playerCmp.p.${i}.${k}`, c + (C.pcP0 + i), t)));

  const T = 'manager.team';
  [['team', 3], ['nickname', 4], ['batterBuff', 5], ['pitcherBuff', 6], ['catcherLead', 7], ['tactic', 8], ['winTeam', 9], ['chaseTeam', 10], ['captain', 11], ['pitcherCaptain', 12]].forEach(([k, r]) => add(SH.team, `${T}.${k}`, 'B' + r, 'str'));
  LOCK_KEYS.forEach((k, j) => {
    add(SH.team, `${T}.locker.${k}`, 'B' + (TM.lock0 + j), 'num');
    add(SH.team, `${T}.captainBonus.${k}`, 'C' + (TM.lock0 + j), 'num');
    if (k === 'v' || k === 'g') add(SH.team, `${T}.pCaptainBonus.${k}`, 'D' + (TM.lock0 + j), 'num');
  });
  [['synergy.live', 0], ['synergy.impact', 1], ['synergy.sig', 2], ['liveAllstar', 3], ['batterYear', 4], ['pitcherYear', 5]].forEach(([k, j]) => add(SH.team, `${T}.${k}`, 'B' + (TM.syn0 + j), 'num'));
  SD_KEYS.forEach((k, j) => add(SH.team, `${T}.setdeck.${k}`, 'C' + (TM.sd0 + j), 'str'));

  deck.manager.lineupB.forEach((_, i) => {
    const r = LU.bat0 + i, p = `manager.lineupB.${i}`;
    [['pos', 'A', 'str'], ['order', 'B', 'num'], ['name', 'C', 'str'], ['ptLv', 'D', 'num'], ['ptExtra.0', 'E', 'num'], ['ptExtra.1', 'F', 'num'], ['ptExtra.2', 'G', 'num'], ['ptExtra.3', 'H', 'num'], ['major', 'I', 'str'], ['basic', 'J', 'str']]
      .forEach(([k, c, t]) => add(SH.lineup, `${p}.${k}`, c + r, t));
  });
  deck.manager.lineupP.forEach((_, i) => {
    const r = LU.pit0 + i, p = `manager.lineupP.${i}`;
    [['pos', 'A', 'str'], ...(i >= 5 && i <= 10 ? [['role', 'B', 'str']] : []), ['name', 'C', 'str'], ['ptLv', 'D', 'num'], ['ptExtra.0', 'E', 'num'], ['ptExtra.1', 'F', 'num'], ['major', 'G', 'str'], ['basic', 'H', 'str']]
      .forEach(([k, c, t]) => add(SH.lineup, `${p}.${k}`, c + r, t));
  });
  deck.manager.dbB.forEach((_, i) => DBB_IN.forEach(([k, c, t]) => add(SH.dbB, `manager.dbB.${i}.${k}`, c + (DB0 + i), t)));
  deck.manager.dbP.forEach((_, i) => DBP_IN.forEach(([k, c, t]) => add(SH.dbP, `manager.dbP.${i}.${k}`, c + (DB0 + i), t)));
  return out;
}
const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
function setPath(o, p, v) {
  const ks = p.split('.');
  let x = o;
  for (let i = 0; i < ks.length - 1; i++) {
    if (x[ks[i]] == null) x[ks[i]] = /^\d+$/.test(ks[i + 1]) ? [] : {};
    x = x[ks[i]];
  }
  x[ks[ks.length - 1]] = v;
}
// 체크 칸은 '덱파워 계산기'처럼 0/1
function inputValue(v, t) {
  if (t === 'bool') return v === true || v === 1 ? 1 : 0;
  if (v === null || v === undefined || v === '') return '';
  if (t === 'num') { const x = Number(v); return typeof v === 'number' ? v : Number.isFinite(x) && s(v) !== '' ? x : String(v); }
  return String(v);
}

// ---------------------------------------------------------------------
//  덱 보정 계산기 시트 ('덱파워 계산기' 배치 + 추가 요소)
// ---------------------------------------------------------------------
function buildCalc(deck, R, F) {
  const sh = sheet(SH.calc);
  const st = deck.calc, S = st.settings;
  const r = computeCalc(st);
  const bpIdx = R.bpRows.findIndex((x) => x[0] === `${s(S.tactic)}|${s(S.winTeam)}|${s(S.chaseTeam)}`) + 1;
  const ROW = '$S$2', NAT = '$S$3';
  const bR = (i) => C.bat0 + i, pR = (i) => C.pit0 + i;
  const b0 = bR(0), b9 = bR(st.batters.length - 1), p0 = pR(0), p11 = pR(st.pitchers.length - 1);

  // ---- 위쪽 띠: 제목 · 총점 · 설정 · 참고기준 · 투수전술 ----
  sh.height(1, 37.5);
  sh.set('B2', '덱 보정 계산기', null, null, 'title'); sh.style('B2:D4', 'title'); sh.merge('B2:D4'); sh.box('B2:D4');
  sh.style('E2:F4', 'total'); sh.set('E2', r.total, `D${b9 + 1}+D${p11 + 1}`, null, 'total'); sh.merge('E2:F4'); sh.box('E2:F4');
  [['타자국에', 'G2'], ['투수국에', 'G3'], ['포수리드', 'G4']].forEach(([l, a]) => sh.set(a, l, null, null, 'label'));
  CALC_SET.forEach(([k, a]) => sh.set(a, inputValue(S[k], 'str'), null, null, 'in'));
  sh.box('G2:H4');
  sh.style('I2:I4', 'label'); sh.set('I2', '참고기준', null, null, 'label'); sh.merge('I2:I4');
  sh.style('J2:N4', 'note');
  sh.set('J2', '*스탯은 POTM 보너스를 뺀 기본값 입력 · 발사각에는 숫자만'); sh.merge('J2:N2');
  sh.set('J3', '*중간계투는 배율이 다르니 하단 순서(중계순서)에 맞춰 입력'); sh.merge('J3:N3');
  sh.set('J4', '*흰 칸 입력 · 회색 칸 자동 계산'); sh.merge('J4:K4');
  sh.set('L4', '중계순서', null, null, 'yellow');
  sh.style('M4:N4', 'pos'); sh.set('M4', r.relayOrder, `IFERROR(${F.bp(ROW, BP_COL.relay)}&"","투수전술 선택")`, null, 'pos'); sh.merge('M4:N4');
  sh.box('I2:N4');
  [['투수전술', 'O2'], ['승리조', 'O3'], ['추격조', 'P3']].forEach(([l, a]) => sh.set(a, l, null, null, 'label'));
  sh.box('O2:P4');
  sh.set('R2', '계산용 전술행', null, null, 'helper');
  sh.set('S2', bpIdx, `IFERROR(MATCH(P2&"|"&O4&"|"&P4,${R.BP.keys},0),0)`, null, 'helper');
  sh.set('R3', '계산용 국에', null, null, 'helper');
  sh.set('S3', _x.natBatter(S.batterBuff), F.buff('$H$2', 2), null, 'helper');
  sh.valid('H2', LIST(OPTIONS.buffBatter));
  sh.valid('H3', LIST(OPTIONS.buffPitcher));
  sh.valid('H4', LIST(OPTIONS.catcherLead));
  sh.valid('P2', LIST(OPTIONS.tactic));
  sh.valid('O4', LIST(OPTIONS.winTeam));
  sh.valid('P4', LIST(OPTIONS.chaseTeam));

  // ---- 타자 ----
  const BHEAD = ['포지션', '타자이름', '보정스탯', '파워', '정확', '선구', '인내', '스킬점수', '흰존개수', '콜존개수', '풀스윙', '클러치', '각잠', '좌타', '발사각', '타순', 'POTM', '가사', '저니',
    'POTM 보너스', '파워 (최종)', '정확 (최종)', '선구 (최종)', '인내 (최종)', '발사각 보너스', '유효 타순', '타순 배율', '총점 반영'];
  const headRow = (r0, head, c0) => {
    sh.row(r0, 'B', head, 'head');
    sh.style(`D${r0}`, 'headC'); sh.style(`${c0}${r0}:${colName(colIdx('B') + head.length - 1)}${r0}`, 'headC');
    sh.height(r0, 33);
  };
  const DL = LIST(OPTIONS.debuff);
  sh.set(`B${b0 - 2}`, '타자', null, null, 'label'); sh.style(`B${b0 - 2}:C${b0 - 2}`, 'label'); sh.merge(`B${b0 - 2}:C${b0 - 2}`); sh.box(`B${b0 - 2}:C${b0 - 2}`);
  headRow(b0 - 1, BHEAD, 'U');
  // 타자 한 줄의 계산칸(POTM 보너스 · 최종 스탯 · 발사각 보너스)을 채우고 보정스탯 식을 돌려줌
  const batterRow = (rr, x) => {
    sh.set('U' + rr, x.bonus, F.potm('R' + rr));
    ['E', 'F', 'G', 'H'].forEach((c, k) => sh.set('VWXY'[k] + rr, [x.power, x.contact, x.eye, x.patience][k], `IF(${c}${rr}&""="",0,${c}${rr}+U${rr})`));
    sh.set('Z' + rr, x.launchBonus, F.launchBonus(`P${rr}`, `V${rr}`, `I${rr}`));
    return `V${rr}+W${rr}*0.85+X${rr}*0.4+Y${rr}*0.15+I${rr}-J${rr}*1.5-K${rr}*3+${F.grade('L' + rr, 2)}+${F.grade('M' + rr, 3)}+${F.grade('N' + rr, 4)}-IF(O${rr},4,0)+${F.buff('$H$2', 3)}+Z${rr}+${F.debuff('S' + rr, 2)}+${F.debuff('T' + rr, 5)}`;
  };
  st.batters.forEach((b, i) => {
    const rr = bR(i), x = r.batters[i];
    BAT_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(b[k], t)));
    sh.set('D' + rr, x.score, batterRow(rr, x), NUM);
    sh.set('AA' + rr, x.order, F.validOrder('Q' + rr, `$Q$${b0}:$Q$${b9}`), '0');
    const ab = [`V${rr}+${NAT}`, `(W${rr}+${NAT})*0.85`, `X${rr}*0.4`, `Y${rr}*0.15`];
    sh.set('AC' + rr, x.share, F.share(ab, `D${rr}`, `AA${rr}`), NUM);
    sh.set('AB' + rr, x.weight, F.weight(`D${rr}`, `AC${rr}`, `AA${rr}`), '0.000');
  });
  sh.style(`B${b0}:B${b9}`, 'pos'); sh.style(`C${b0}:C${b9}`, 'in'); sh.style(`D${b0}:D${b9}`, 'key');
  sh.style(`E${b0}:T${b9}`, 'in'); sh.style(`U${b0}:AC${b9}`, 'calc');
  sh.box(`B${b0 - 1}:AC${b0 - 1}`); sh.box(`B${b0}:AC${b9}`); sh.box(`D${b0 - 1}:D${b9 + 1}`);
  const sumB = b9 + 1;
  sh.set(`C${sumB}`, '타자 보정 합', null, null, 'pos');
  sh.set(`D${sumB}`, r.batterSum, `SUM(AC${b0}:AC${b9})`, NUM, 'key');
  const badCnt = `COUNTIF(AA${b0}:AA${b9},0)`;
  sh.style(`E${sumB}:P${sumB}`, 'note');
  sh.set(`E${sumB}`, r.orderStatus, `IF(${badCnt}>0,"🚨 타순 미입력·중복 "&${badCnt}&"명 (평균 배율 ×1.11로 계산)","✅ 타순 정상")`, null, 'note');
  sh.merge(`E${sumB}:P${sumB}`);
  sh.box(`C${sumB}:D${sumB}`);
  sh.valid(`L${b0}:M${b9}`, LIST(OPTIONS.sr));
  sh.valid(`N${b0}:N${b9}`, LIST(OPTIONS.gakjamCalc));
  sh.valid(`O${b0}:O${b9}`, OX01);
  sh.valid(`Q${b0}:Q${b9}`, '"1,2,3,4,5,6,7,8,9"');
  sh.valid(`R${b0}:R${b9}`, LIST(OPTIONS.potm));
  sh.valid(`S${b0}:T${b9}`, DL);

  // ---- 투수 ----
  const PHEAD = ['포지션', '투수이름', '보정스탯', '변화', '구위', '스킬점수', '장억', '침착', '각잠', '좌완', '제구', 'POTM', '가사', '저니',
    '역할', '보직', 'POTM 보너스', '변화 (최종)', '구위 (최종)', '제구 (최종)', '전술 보너스', '배율', '총점 반영'];
  sh.set(`B${p0 - 2}`, '투수', null, null, 'label'); sh.style(`B${p0 - 2}:C${p0 - 2}`, 'label'); sh.merge(`B${p0 - 2}:C${p0 - 2}`); sh.box(`B${p0 - 2}:C${p0 - 2}`);
  headRow(p0 - 1, PHEAD, 'P');
  const pitcherScore = (rr, role) => {
    const w = F.pw(role), b = role === '불펜';
    return `S${rr}*${w.c}+T${rr}*${w.s}+U${rr}*${w.ctl}+G${rr}+${F.grade('H' + rr, b ? 6 : 5)}+${F.grade('I' + rr, b ? 8 : 7)}+${F.grade('J' + rr, 4)}+${F.buff('$H$3', b ? 5 : 4)}+${F.buff('$H$4', b ? 7 : 6)}`
      + `+${F.debuff('N' + rr, b ? 4 : 3)}+${F.debuff('O' + rr, b ? 7 : 6)}`;
  };
  const pitcherFinals = (rr, x) => {
    sh.set('R' + rr, x.bonus, F.potm('M' + rr));
    ['E', 'F', 'L'].forEach((c, k) => sh.set('STU'[k] + rr, [x.stuff, x.velo, x.control][k], `IF(${c}${rr}&""="",0,${c}${rr}+R${rr})`));
  };
  st.pitchers.forEach((p, i) => {
    const rr = pR(i), x = r.pitchers[i], role = i < 5 ? '선발' : '불펜';
    PIT_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(p[k], t)));
    sh.set('P' + rr, role);
    if (i >= 5 && i <= 10) {
      sh.set('Q' + rr, x.slotRole, `IFERROR(${F.bp(ROW, BP_COL.role + i - 5)}&"","")`);
      sh.set('V' + rr, x.tactic, `IFERROR(${F.bp(ROW, `${BP_COL.b - 1}+${F.rpIdx('Q' + rr)}`)},0)`);
      sh.set('W' + rr, x.weight, `IFERROR(${F.bp(ROW, `${BP_COL.w - 1}+${F.rpIdx('Q' + rr)}`)},0)`);
    } else {
      sh.set('Q' + rr, i < 5 ? '선발' : '마무리');
      sh.set('V' + rr, 0);
      sh.set('W' + rr, x.weight, i < 5 ? F.bp(ROW, `${BP_COL.sp - 1}+${F.rank(`$D$${p0}:$D$${pR(4)}`, `$D$${p0}`, 'D' + rr)}`) : F.bp(ROW, BP_COL.cp));
    }
    pitcherFinals(rr, x);
    sh.set('D' + rr, x.score, `${pitcherScore(rr, role)}+V${rr}`, NUM);
    sh.set('X' + rr, x.score * x.weight, `D${rr}*W${rr}`, NUM);
  });
  sh.style(`B${p0}:B${p11}`, 'pos'); sh.style(`C${p0}:C${p11}`, 'in'); sh.style(`D${p0}:D${p11}`, 'key');
  sh.style(`E${p0}:O${p11}`, 'in'); sh.style(`P${p0}:X${p11}`, 'calc');
  sh.box(`B${p0 - 1}:X${p0 - 1}`); sh.box(`B${p0}:X${pR(4)}`); sh.box(`B${pR(5)}:X${pR(10)}`); sh.box(`B${p11}:X${p11}`); sh.box(`D${p0 - 1}:D${p11}`);
  const sp = F.bp(ROW, BP_COL.spSum), rp = F.bp(ROW, BP_COL.rpSum);
  const sumP = p11 + 1;
  [['투수 보정 합', r.pitcherSum, `D${sumP + 1}+D${sumP + 2}+D${sumP + 3}`], ['선발 보정 합', r.starterSum, `SUM(X${p0}:X${pR(4)})`],
    ['중계 보정 합', r.relieverSum, `SUM(X${pR(5)}:X${pR(10)})`], ['마무리 보정 합', r.closerSum, `X${p11}`]]
    .forEach(([l, v, f], j) => { sh.set(`C${sumP + j}`, l, null, null, 'pos'); sh.set(`D${sumP + j}`, v, f, NUM, 'key'); });
  sh.box(`C${sumP}:D${sumP + 3}`);
  sh.valid(`H${p0}:I${p11}`, LIST(OPTIONS.sr));
  sh.valid(`J${p0}:J${p11}`, LIST(OPTIONS.gakjamCalc));
  sh.valid(`K${p0}:K${p11}`, OX01);
  sh.valid(`M${p0}:M${p11}`, LIST(OPTIONS.potm));
  sh.valid(`N${p0}:O${p11}`, DL);

  // ---- 오른쪽 점수 패널 (타자점수 · 투수점수) ----
  const D = `$D$${b0}:$D$${b9}`;
  const [px, py, pz] = CALC_PANEL, t0 = p0;
  sh.set(`${px}${t0}`, '타자점수', null, null, 'labelB');
  sh.style(`${px}${t0 + 1}:${px}${t0 + 3}`, 'key'); sh.set(`${px}${t0 + 1}`, r.batterAvg, `D${sumB}/${_x.BAT_W_SUM}`, NUM, 'key'); sh.merge(`${px}${t0 + 1}:${px}${t0 + 3}`);
  [['코어 (3)', r.groups.core, `(LARGE(${D},1)+LARGE(${D},2)+LARGE(${D},3))/3`], ['상위 (2)', r.groups.upper, `(LARGE(${D},4)+LARGE(${D},5))/2`],
    ['중위 (2)', r.groups.middle, `(LARGE(${D},6)+LARGE(${D},7))/2`], ['하위 (2)', r.groups.lower, `(LARGE(${D},8)+LARGE(${D},9))/2`]]
    .forEach(([l, v, f], j) => { sh.set(`${py}${t0 + j}`, l, null, null, 'sub'); sh.set(`${pz}${t0 + j}`, v, f, NUM, 'key'); });
  sh.box(`${px}${t0}:${pz}${t0 + 3}`);
  const u0 = t0 + 4;
  sh.set(`${px}${u0}`, '투수점수', null, null, 'labelB');
  sh.style(`${px}${u0 + 1}:${px}${u0 + 2}`, 'key'); sh.set(`${px}${u0 + 1}`, r.pitcherAvg, `D${sumP}/${F.bp(ROW, BP_COL.denom)}`, NUM, 'key'); sh.merge(`${px}${u0 + 1}:${px}${u0 + 2}`);
  [['선발', r.starterAvg, `D${sumP + 1}/${sp}`], ['중계', r.relieverAvg, `IF(${rp}=0,0,D${sumP + 2}/${rp})`], ['마무리', r.closer, `D${p11}`]]
    .forEach(([l, v, f], j) => { sh.set(`${py}${u0 + j}`, l, null, null, 'sub'); sh.set(`${pz}${u0 + j}`, v, f, NUM, 'key'); });
  sh.box(`${px}${u0}:${pz}${u0 + 2}`);

  // ---- 훈련·특훈 비교 (추가) ----
  const cmp = st.compare || { b: [], p: [] };
  const secTitle = (rr, t) => { sh.set(`B${rr}`, t, null, null, 'label'); sh.style(`B${rr}:D${rr}`, 'label'); sh.merge(`B${rr}:D${rr}`); sh.box(`B${rr}:D${rr}`); };
  secTitle(C.cmpB0 - 2, '훈련·특훈 비교');
  sh.row(C.cmpB0 - 1, 'B', ['타자', '파워', '정확', '선구', '보정'], 'head'); sh.style(`F${C.cmpB0 - 1}`, 'headC');
  [0, 1].forEach((i) => {
    const rr = C.cmpB0 + i, x = (cmp.b || [])[i] || {};
    sh.set('B' + rr, `타자 ${i + 1}`, null, null, 'pos');
    CMP_B_IN.forEach(([k, c]) => sh.set(c + rr, inputValue(x[k], 'num'), null, null, 'in'));
    sh.set('F' + rr, r.compare.b[i] ?? 0, `C${rr}+D${rr}*0.85+E${rr}*0.4`, NUM, 'key');
  });
  sh.box(`B${C.cmpB0 - 1}:F${C.cmpB0 + 1}`);
  sh.row(C.cmpP0 - 1, 'B', ['투수', '역할', '구위', '변화', '제구', '보정'], 'head'); sh.style(`G${C.cmpP0 - 1}`, 'headC');
  const trainF = (velo, stuff, ctl, role) => { const w = F.pw(role); return `${velo}+${stuff}*(${w.c}/${w.s})+${ctl}*(${w.ctl}/${w.s})`; };
  [0, 1].forEach((i) => {
    const rr = C.cmpP0 + i, x = (cmp.p || [])[i] || {};
    sh.set('B' + rr, `투수 ${i + 1}`, null, null, 'pos');
    CMP_P_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(x[k], t), null, null, 'in'));
    sh.set('G' + rr, r.compare.p[i] ?? 0, `IF(${isBullF(`TRIM(C${rr})`)},${trainF(`D${rr}`, `E${rr}`, `F${rr}`, '불펜')},${trainF(`D${rr}`, `E${rr}`, `F${rr}`, '선발')})`, NUM, 'key');
  });
  sh.box(`B${C.cmpP0 - 1}:G${C.cmpP0 + 1}`);
  sh.valid(`C${C.cmpP0}:C${C.cmpP0 + 1}`, LIST(OPTIONS.pitcherRole));

  // ---- 선수 비교 (추가, 1번 대비 차이) ----
  const pc = st.playerCmp || { b: [], p: [] };
  secTitle(C.pcB0 - 2, '선수 비교 (1번 대비)');
  const pcbHead = [...BHEAD.slice(0, 15), '', ...BHEAD.slice(16, 25), '1번 대비'];
  pcbHead[0] = '';
  headRow(C.pcB0 - 1, pcbHead, 'U');
  const bOn = pc.b.map((b) => !!(b.power || b.contact || b.eye || b.patience));
  pc.b.forEach((b, i) => {
    const rr = C.pcB0 + i, x = r.playerCmp.b[i];
    sh.set('B' + rr, `타자 ${i + 1}`);
    PC_B_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(b[k], t)));
    sh.set('D' + rr, bOn[i] ? x.score : '', `IF(OR(E${rr}<>0,F${rr}<>0,G${rr}<>0,H${rr}<>0),${batterRow(rr, x)},"")`, NUM);
    if (i) sh.set('AA' + rr, bOn[0] && bOn[i] ? x.score - r.playerCmp.b[0].score : '', `IF(AND(ISNUMBER(D${C.pcB0}),ISNUMBER(D${rr})),D${rr}-D${C.pcB0},"")`, NUM);
  });
  const pb1 = C.pcB0 + 2;
  sh.style(`B${C.pcB0}:B${pb1}`, 'pos'); sh.style(`C${C.pcB0}:C${pb1}`, 'in'); sh.style(`D${C.pcB0}:D${pb1}`, 'key');
  sh.style(`E${C.pcB0}:T${pb1}`, 'in'); sh.style(`Q${C.pcB0}:Q${pb1}`, 'pos'); sh.style(`U${C.pcB0}:AA${pb1}`, 'calc');
  sh.box(`B${C.pcB0 - 1}:AA${C.pcB0 - 1}`); sh.box(`B${C.pcB0}:AA${pb1}`);
  sh.valid(`L${C.pcB0}:M${pb1}`, LIST(OPTIONS.sr));
  sh.valid(`N${C.pcB0}:N${pb1}`, LIST(OPTIONS.gakjamCalc));
  sh.valid(`O${C.pcB0}:O${pb1}`, OX01);
  sh.valid(`R${C.pcB0}:R${pb1}`, LIST(OPTIONS.potm));
  sh.valid(`S${C.pcB0}:T${pb1}`, DL);

  const pcpHead = [...PHEAD.slice(0, 14), '역할', '1번 대비', ...PHEAD.slice(16, 20)];
  pcpHead[0] = '';
  headRow(C.pcP0 - 1, pcpHead, 'Q');
  const pOn = pc.p.map((p) => !!(p.stuff || p.velo));
  pc.p.forEach((p, i) => {
    const rr = C.pcP0 + i, x = r.playerCmp.p[i];
    sh.set('B' + rr, `투수 ${i + 1}`);
    PC_P_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(p[k], t)));
    pitcherFinals(rr, x);
    sh.set('D' + rr, pOn[i] ? x.score : '', `IF(OR(E${rr}<>0,F${rr}<>0),IF(${isBullF(`TRIM(P${rr})`)},${pitcherScore(rr, '불펜')},${pitcherScore(rr, '선발')}),"")`, NUM);
    if (i) sh.set('Q' + rr, pOn[0] && pOn[i] ? x.score - r.playerCmp.p[0].score : '', `IF(AND(ISNUMBER(D${C.pcP0}),ISNUMBER(D${rr})),D${rr}-D${C.pcP0},"")`, NUM);
  });
  const pp1 = C.pcP0 + 2;
  sh.style(`B${C.pcP0}:B${pp1}`, 'pos'); sh.style(`C${C.pcP0}:C${pp1}`, 'in'); sh.style(`D${C.pcP0}:D${pp1}`, 'key');
  sh.style(`E${C.pcP0}:P${pp1}`, 'in'); sh.style(`Q${C.pcP0}:U${pp1}`, 'calc');
  sh.box(`B${C.pcP0 - 1}:U${C.pcP0 - 1}`); sh.box(`B${C.pcP0}:U${pp1}`);
  sh.valid(`H${C.pcP0}:I${pp1}`, LIST(OPTIONS.sr));
  sh.valid(`J${C.pcP0}:J${pp1}`, LIST(OPTIONS.gakjamCalc));
  sh.valid(`K${C.pcP0}:K${pp1}`, OX01);
  sh.valid(`M${C.pcP0}:M${pp1}`, LIST(OPTIONS.potm));
  sh.valid(`N${C.pcP0}:O${pp1}`, DL);
  sh.valid(`P${C.pcP0}:P${pp1}`, LIST(OPTIONS.pitcherRole));

  for (let rr = 2; rr <= pp1 + 1; rr++) if (!sh.heights[rr]) sh.height(rr, 16.5);
  return sh.finish([3.25, 9.5, 15.13, 9.5, ...Array(26).fill(10.75)]);
}


// ---------------------------------------------------------------------
//  덱 보정 관리기 시트들
// ---------------------------------------------------------------------
const TEAM = (a) => sref(SH.team, absA(a));
const sdCell = (k) => TEAM('C' + (TM.sd0 + SD_KEYS.indexOf(k)));
const sdL = (k) => `${sdCell(k)}="좌"`;
const sdR = (k) => `${sdCell(k)}="우"`;
const LOCK = (k, col = 'B') => TEAM(col + (TM.lock0 + LOCK_KEYS.indexOf(k)));
const SYN = (j) => TEAM('B' + (TM.syn0 + j)); // 0 라이브, 1 임팩, 2 시그, 3 라올 보너스, 4 타자 연도, 5 투수 연도

function buildTeam(deck, R, F, m) {
  const sh = sheet(SH.team);
  const t = deck.manager.team;
  const bpIdx = R.bpRows.findIndex((x) => x[0] === `${s(t.tactic)}|${s(t.winTeam)}|${s(t.chaseTeam)}`) + 1;
  sh.set('A1', '덱 보정 관리기 — 팀 정보');
  [['팀', 3], ['닉네임', 4], ['타자 국에', 5], ['투수 국에', 6], ['포수리드', 7], ['투수전술', 8], ['승리조', 9], ['추격조', 10], ['주장', 11], ['투수조장', 12]].forEach(([l, r]) => sh.set('A' + r, l));
  sh.set('A13', '(계산용) 전술표 행'); sh.set('B13', bpIdx, `IFERROR(MATCH(B8&"|"&B9&"|"&B10,${R.BP.keys},0),0)`);
  const L = (a) => sref(SH.lineup, a);
  sh.set('A14', '중계 배치 상태');
  sh.set('B14', m.status, `IF(AND(TRIM(B8)<>"330",TRIM(B9)="분업"),"분업은 330만!",IF(COUNTIF(${L(`$T$${LU.pit0 + 5}:$T$${LU.pit0 + 10}`)},FALSE())>0,"🚨 중계 배치 오류","✅ 중계 배치 정상"))`);
  sh.set('A15', '타순 상태');
  const bad = `COUNTIF(${L(`$AD$${LU.bat0}:$AD$${LU.bat0 + 8}`)},0)`;
  sh.set('B15', m.orderStatus, `IF(${bad}>0,"🚨 타순 미입력·중복 "&${bad}&"명 (평균 배율 ×1.11로 계산)","✅ 타순 정상")`);
  sh.set('A16', '현재 전술 중계 배율'); sh.set('B16', m.relayRoles.join(' · '), `IFERROR(${F.bp('$B$13', BP_COL.roleText)}&"","")`);

  sh.set('D2', '점수판');
  sh.set('D3', '관리기 총 보정'); sh.set('E3', m.total, 'E4+E5', NUM);
  sh.set('D4', '타자 합'); sh.set('E4', m.batterSum, `SUM(${L(`AF${LU.bat0}:AF${LU.bat0 + 8}`)})`, NUM);
  sh.set('D5', '투수 합'); sh.set('E5', m.pitcherSum, `SUM(${L(`X${LU.pit0}:X${LU.pit0 + 11}`)})`, NUM);
  sh.set('D6', '타자 평균'); sh.set('E6', m.batterAvg, `E4/${_x.BAT_W_SUM}`, NUM);
  sh.set('D7', '투수 평균'); sh.set('E7', m.pitcherAvg, `E5/${F.bp('$B$13', BP_COL.denom)}`, NUM);

  sh.set('A18', '내실');
  sh.row(19, 'A', ['', '라커룸', '주장', '투수조장']);
  ['파워', '정확', '선구', '인내', '변화', '구위'].forEach((l, j) => sh.set('A' + (TM.lock0 + j), l));
  sh.set('A27', '시너지 · 연도');
  ['라이브 시너지 (전원)', '임팩 시너지 (타자)', '시그 시너지 (투수)', '라이브/올스타 기용 보너스', '타자 연도', '투수 연도'].forEach((l, j) => sh.set('A' + (TM.syn0 + j), l));
  sh.set('A35', '세트덱 효과 (좌 = 앞쪽 효과, 우 = 뒤쪽 효과, 비우면 미적용)');
  sh.row(36, 'A', ['세트덱', '효과', '선택']);
  SD_KEYS.forEach((k, j) => { sh.set('A' + (TM.sd0 + j), k); sh.set('B' + (TM.sd0 + j), SETDECK_LABELS[k]); });
  return sh;
}

// DB 값 하나: 라인업에서 찾은 행(idx 칸)의 DB 열
const dbv = (sheetName, col, idx) => `INDEX(${rng(sheetName, col, DB0, DB0 + 19)},${idx})`;

function buildLineup(deck, R, F, m) {
  const sh = sheet(SH.lineup);
  const st = deck.manager, t = st.team;
  const natB = F.buff(TEAM('B5'), 2);
  sh.set('A1', '타자 라인업 — 이름은 타자DB에 있는 이름으로 입력');
  sh.row(2, 'A', ['포지션', '타순', '이름', '포특 Lv', '+파', '+정', '+선', '+인', '메이저', '기본',
    '(계산용) DB 행', '종류·각성·연도', '세트덱 파', '세트덱 정', '세트덱 선', '세트덱 인', '포특 파', '포특 정', '포특 선', '포특 인',
    '파워', '정확', '선구', '인내', '스킬점수', '각잠점수', '발사각', '발사각 보너스', '보정스탯', '유효 타순', '타순 배율', '총점 반영', '구분', '풀/클/송/각잠']);
  const yearMatch = (yearCell, which) => `AND(${yearCell}<>"",${yearCell}=${SYN(which)}&"")`;
  const PT = (rowIdx, lv, extra) => `IF(INT(${lv})<1,0,SUMPRODUCT((${R.PTK.headRange(0, 19)}<=MIN(INT(${lv}),20))*${R.PTK.rowRange(rowIdx, 0, 19)})+${extra})`;
  const info = (rr, nameCol, idx, F_, G_, H_) => `IF(TRIM(${nameCol}${rr})="","",IF(${idx}=0,"DB에 없음",SUBSTITUTE(TRIM(${F_}&" "&${G_}&" "&${H_})," "," · ")))`;
  const b0 = LU.bat0, b8 = LU.bat0 + 8;

  st.lineupB.forEach((Lr, i) => {
    const rr = LU.bat0 + i, x = m.lineupB[i];
    const idx = `$K${rr}`;
    const db = (col) => dbv(SH.dbB, col, idx);
    const idxV = s(Lr.name) === '' ? 0 : st.dbB.findIndex((d) => s(d.name) === s(Lr.name)) + 1;
    [['pos', 'A', 'str'], ['order', 'B', 'num'], ['name', 'C', 'str'], ['ptLv', 'D', 'num'], ['major', 'I', 'str'], ['basic', 'J', 'str']].forEach(([k, c, ty]) => sh.set(c + rr, inputValue(Lr[k], ty)));
    [0, 1, 2, 3].forEach((k) => sh.set('EFGH'[k] + rr, inputValue((Lr.ptExtra || [])[k], 'num')));
    sh.set('K' + rr, idxV, `IF(TRIM(C${rr})="",0,IFERROR(MATCH(${ESC(`TRIM(C${rr})`)},${rng(SH.dbB, 'BD', DB0, DB0 + 19)},0),0))`);
    const Ft = `IF(${idx}=0,"",TRIM(${db('F')})&"")`, Gt = `IF(${idx}=0,"",TRIM(${db('G')})&"")`, Ht = `IF(${idx}=0,"",TRIM(${db('H')}&""))`;
    sh.set('L' + rr, x.found ? [x.type, x.awaken, x.year].filter((v) => v !== '').join(' · ') : s(Lr.name) ? 'DB에 없음' : '', info(rr, 'C', idx, Ft, Gt, Ht));
    // 세트덱 (원본 BB~BE 열)
    const D = `B${rr}`, yB = yearMatch(Ht, 4), yP = yearMatch(Ht, 5);
    const ral = `IF(${Ft}="라올",${SYN(3)},0)`, imp = `LEFT(${Ft},2)="임팩"`;
    const common = [yB ? ON(yB) : '', ral, ON(sdL(40)), ON(sdL(60)), ON(sdL(80)), ON(sdL(100)), ON(`AND(${D}>=3,${D}<=5,${sdL(120)})`, 2), ON(`AND(${D}>=6,${sdL(140)})`),
      ON(sdL(160)), ON(`AND(${sdL(180)},${yB})`), ON(`AND(${sdR(180)},${yP})`), ON(sdL(200), 2)].filter(Boolean).join('+');
    const y75 = ON(`AND(${sdL(75)},OR(${yB},${imp}))`, 3), top155 = ON(`AND(${D}>=1,${D}<=2,${sdL(155)})`, 2), infield = i <= 4;
    const setF = [
      `${common}+${y75}+${top155}+${ON(sdL(175))}`,
      `${common}+${y75}+${ON(`AND(${D}>=6,${sdL(115)})`, 2)}+${ON(`AND(${D}>=3,${D}<=5,${sdL(135)})`, 2)}+${ON(`AND(${D}>=1,${D}<=2,${sdL(145)})`, 2)}+${ON(sdL(165))}`,
      `${common}+${infield ? '0' : ON(sdR(95), 2)}+${ON(`AND(${D}>=1,${D}<=2,${sdL(145)})`, 2)}+${top155}+${ON(sdL(175))}`,
      `${common}+${infield ? ON(sdL(95), 2) : '0'}+${top155}+${ON(sdL(175))}`,
    ];
    const isCap = `AND(TRIM(C${rr})<>"",TRIM(C${rr})=TRIM(${TEAM('B11')}))`;
    [0, 1, 2, 3].forEach((k) => {
      const key = LOCK_KEYS[k];
      sh.set('MNOP'[k] + rr, x.set[k], setF[k]);
      sh.set('QRST'[k] + rr, x.pt[k], PT(i * 4 + k, `D${rr}`, `${'EFGH'[k]}${rr}`));
      sh.set('UVWX'[k] + rr, x.stats[k], `IF(${idx}=0,0,${db(['AY', 'AZ', 'BA', 'BB'][k])})+${'MNOP'[k]}${rr}+${'QRST'[k]}${rr}+${LOCK(key)}+IF(${isCap},${LOCK(key, 'C')},0)+${SYN(0)}+${SYN(1)}`, NUM);
    });
    sh.set('Y' + rr, x.skill, `IF(${idx}=0,0,${db('AO')})`, NUM);
    sh.set('Z' + rr, x.gak, `IF(${idx}=0,0,${db('AP')})`, NUM);
    const la = `IF(${idx}=0,0,${db('AG')})`;
    sh.set('AA' + rr, x.launchText, F.launchText(la, `U${rr}`, `Y${rr}`));
    sh.set('AB' + rr, x.lBonus, F.launchBonus(la, `U${rr}`, `Y${rr}`));
    const pen = `IF(${idx}=0,0,IF(TRIM(${db('AF')})="좌",-4,0)+${db('AH')}*-1.5+${db('AI')}*-3)`;
    sh.set('AC' + rr, x.score, `U${rr}+V${rr}*0.85+W${rr}*0.4+X${rr}*0.15+Y${rr}+Z${rr}+${pen}+${F.buff(TEAM('B5'), 3)}+AB${rr}`, NUM);
    sh.set('AD' + rr, x.order, F.validOrder('B' + rr, `$B$${b0}:$B$${b8}`));
    const ab = [`U${rr}+${natB}`, `(V${rr}+${natB})*0.85`, `W${rr}*0.4`, `X${rr}*0.15`];
    sh.set('AF' + rr, x.share, F.share(ab, `AC${rr}`, `AD${rr}`), NUM);
    sh.set('AE' + rr, x.weight, F.weight(`AC${rr}`, `AF${rr}`, `AD${rr}`), '0.000');
    const rk = F.rank(`$AC$${b0}:$AC$${b8}`, `$AC$${b0}`, `AC${rr}`);
    sh.set('AG' + rr, x.group, `IF(${rk}<=3,"코어",IF(${rk}<=5,"상위",IF(${rk}<=7,"중위","하위")))`);
    const g = (col) => `IF(TRIM(${db(col)})="","·",TRIM(${db(col)}))`;
    sh.set('AH' + rr, x.found ? [x.grades.full, x.grades.clutch, x.grades.song, x.grades.gakjam].map((v) => v || '·').join('/') : '', `IF(${idx}=0,"",${g('J')}&"/"&${g('K')}&"/"&${g('L')}&"/"&${g('M')})`);
  });

  // ---- 투수 라인업 ----
  const p0 = LU.pit0;
  sh.set('A' + (p0 - 2), '투수 라인업 — 1RP~6RP는 보직(승리1·추격1·롱릴1 …)을 입력');
  sh.row(p0 - 1, 'A', ['포지션', '보직', '이름', '포특 Lv', '+변', '+구', '메이저', '기본',
    '(계산용) DB 행', '종류·각성·연도', '세트덱 변', '세트덱 구', '포특 변', '포특 구', '변화', '구위', '제구', '스킬점수', '각잠점수', '보직 정상', '전술 보너스', '보정스탯', '배율', '총점 반영', '구분', '장/침/변/각잠']);
  const ROW = TEAM('B13');
  st.lineupP.forEach((Lr, i) => {
    const rr = p0 + i, x = m.lineupP[i];
    const idx = `$I${rr}`;
    const db = (col) => dbv(SH.dbP, col, idx);
    const idxV = s(Lr.name) === '' ? 0 : st.dbP.findIndex((d) => s(d.name) === s(Lr.name)) + 1;
    const isSP = i < 5, relay = i >= 5 && i <= 10, slotPos = isSP ? 'SP' : relay ? 'RP' : 'CP', role = isSP ? '선발' : '불펜';
    [['pos', 'A', 'str'], ['name', 'C', 'str'], ['ptLv', 'D', 'num'], ['major', 'G', 'str'], ['basic', 'H', 'str']].forEach(([k, c, ty]) => sh.set(c + rr, inputValue(Lr[k], ty)));
    if (relay) sh.set('B' + rr, inputValue(Lr.role, 'str'));
    [0, 1].forEach((k) => sh.set('EF'[k] + rr, inputValue((Lr.ptExtra || [])[k], 'num')));
    sh.set('I' + rr, idxV, `IF(TRIM(C${rr})="",0,IFERROR(MATCH(${ESC(`TRIM(C${rr})`)},${rng(SH.dbP, 'AV', DB0, DB0 + 19)},0),0))`);
    const Ft = `IF(${idx}=0,"",TRIM(${db('F')})&"")`, Gt = `IF(${idx}=0,"",TRIM(${db('G')})&"")`, Ht = `IF(${idx}=0,"",TRIM(${db('H')}&""))`;
    sh.set('J' + rr, x.found ? [x.type, x.awaken, x.year].filter((v) => v !== '').join(' · ') : s(Lr.name) ? 'DB에 없음' : '', info(rr, 'C', idx, Ft, Gt, Ht));
    const yB = yearMatch(Ht, 4), yP = yearMatch(Ht, 5);
    const ral = `IF(${Ft}="라올",${SYN(3)},0)`, imp = `LEFT(${Ft},2)="임팩"`;
    const tail = `${ON(`AND(${sdR(180)},${yP})`)}+${ON(`AND(${sdL(180)},${yB})`)}+${ON(sdR(200), 2)}`;
    const base = `${ral}+${ON(sdR(40))}+${ON(sdR(60))}+${ON(sdR(80))}+${ON(sdR(100))}+${ON(sdR(160))}+${tail}`;
    const v75 = ON(`AND(${sdR(75)},OR(${yP},${imp}))`, 3);
    const setF = isSP
      ? [`${ON(yP, 3)}+${base}+${ON(sdL(70))}+${ON(sdR(120))}+${ON(sdR(155))}+${ON(sdR(165))}`,
        `${ON(yP)}+${base}+${ON(sdL(70))}+${v75}+${ON(sdR(120))}+${ON(sdR(135))}+${ON(sdR(145))}+${ON(sdR(175))}`]
      : [`${ON(yP, 3)}+${base}+${ON(sdR(70), 2)}+${ON(sdR(140))}+${ON(sdR(165))}`,
        `${ON(yP)}+${base}+${ON(sdR(70), 2)}+${v75}+${ON(sdR(115), 2)}+${ON(sdR(140))}+${ON(sdR(175))}`];
    const isCap = `AND(TRIM(C${rr})<>"",TRIM(C${rr})=TRIM(${TEAM('B11')}))`;
    const isPCap = `AND(TRIM(C${rr})<>"",TRIM(C${rr})=TRIM(${TEAM('B12')}))`;
    const syn = `${SYN(0)}+${SYN(2)}`;
    [0, 1].forEach((k) => {
      const key = ['v', 'g'][k];
      sh.set('KL'[k] + rr, x.set[k], setF[k]);
      sh.set('MN'[k] + rr, x.pt[k], PT(36 + i * 2 + k, `D${rr}`, `${'EF'[k]}${rr}`));
      sh.set('OP'[k] + rr, x.stats[k], `IF(${idx}=0,0,${db(['AR', 'AS'][k])})+${'KL'[k]}${rr}+${'MN'[k]}${rr}+${LOCK(key)}+IF(${isCap},${LOCK(key, 'C')},0)+IF(${isPCap},${LOCK(key, 'D')},0)+${syn}`, NUM);
    });
    sh.set('Q' + rr, x.stats[2], `IF(${idx}=0,0,${db('AT')})+${syn}`, NUM);
    // 선발/불펜으로 나뉜 스킬·잠재는 배치된 자리 기준으로 다시 계산
    const sk = [['N', 'O'], ['P', 'Q'], ['R', 'S']].map(([a, b]) => F.skill(R.SKP, db(a), db(b), `"${slotPos}"`)).join('+');
    sh.set('R' + rr, x.skill, `IF(${idx}=0,0,${sk})`, NUM);
    const pf = (e) => `IF(${db('D')},MAX(0,${e}),${e})`;
    const b = role === '불펜';
    sh.set('S' + rr, x.gak, `IF(${idx}=0,0,${pf(F.grade(db('J'), b ? 14 : 11))}+${pf(F.grade(db('K'), b ? 15 : 12))}+${F.grade(db('M'), 13)})`, NUM);
    if (relay) {
      sh.set('T' + rr, x.roleOk, `IF(TRIM(B${rr})="",FALSE(),AND(ISNUMBER(MATCH(TRIM(${TEAM('B8')})&"|"&TRIM(B${rr}),${R.TACROLE.keys},0)),COUNTIF($B$${p0 + 5}:$B$${p0 + 10},B${rr})=1))`);
      sh.set('U' + rr, x.tactic, `IF(T${rr},IFERROR(${F.bp(ROW, `${BP_COL.b - 1}+${F.rpIdx(`TRIM(B${rr})`)}`)},0),0)`);
      sh.set('W' + rr, x.weight, `IF(T${rr},IFERROR(${F.bp(ROW, `${BP_COL.w - 1}+${F.rpIdx(`TRIM(B${rr})`)}`)},0),0)`);
    } else {
      sh.set('T' + rr, false);
      sh.set('U' + rr, 0);
      sh.set('W' + rr, x.weight, isSP ? F.bp(ROW, `${BP_COL.sp - 1}+${F.rank(`$V$${p0}:$V$${p0 + 4}`, `$V$${p0}`, 'V' + rr)}`) : F.bp(ROW, BP_COL.cp));
    }
    const w = F.pw(role);
    sh.set('V' + rr, x.score, `O${rr}*${w.c}+P${rr}*${w.s}+Q${rr}*${w.ctl}+R${rr}+S${rr}+U${rr}+${F.buff(TEAM('B6'), b ? 5 : 4)}+${F.buff(TEAM('B7'), b ? 7 : 6)}`, NUM);
    sh.set('X' + rr, x.score * x.weight, `V${rr}*W${rr}`, NUM);
    if (isSP) {
      const rk = F.rank(`$V$${p0}:$V$${p0 + 4}`, `$V$${p0}`, `V${rr}`);
      sh.set('Y' + rr, x.group, `IF(${rk}<=1,"확신의 1선발",IF(${rk}<=4,"적당한 선발","똥싸는 선발"))`);
    } else sh.set('Y' + rr, relay ? '중계' : '마무리');
    const g = (col) => `IF(TRIM(${db(col)})="","·",TRIM(${db(col)}))`;
    sh.set('Z' + rr, x.found ? [x.grades.jang, x.grades.chim, x.grades.byun, x.grades.gakjam].map((v) => v || '·').join('/') : '', `IF(${idx}=0,"",${g('J')}&"/"&${g('K')}&"/"&${g('L')}&"/"&${g('M')})`);
  });

  // ---- 합계 ----
  const s0 = LU.sum0;
  const AC = `$AC$${b0}:$AC$${b8}`;
  const spSum = F.bp(ROW, BP_COL.spSum), rpSum = F.bp(ROW, BP_COL.rpSum);
  sh.set('A' + (s0 - 1), '합계');
  [['타자 합계', m.batterSum, `SUM(AF${b0}:AF${b8})`], ['타자 평균', m.batterAvg, `B${s0}/${_x.BAT_W_SUM}`],
    ['코어 (3)', m.groups.core, `(LARGE(${AC},1)+LARGE(${AC},2)+LARGE(${AC},3))/3`], ['상위 (2)', m.groups.upper, `(LARGE(${AC},4)+LARGE(${AC},5))/2`],
    ['중위 (2)', m.groups.middle, `(LARGE(${AC},6)+LARGE(${AC},7))/2`], ['하위 (2)', m.groups.lower, `(LARGE(${AC},8)+LARGE(${AC},9))/2`],
    ['선발 합', m.starterSum, `SUM(X${p0}:X${p0 + 4})`], ['선발 평균', m.starterAvg, `B${s0 + 6}/${spSum}`],
    ['중계 합', m.relieverSum, `SUM(X${p0 + 5}:X${p0 + 10})`], ['중계 평균', m.relieverAvg, `IF(${rpSum}=0,0,B${s0 + 8}/${rpSum})`],
    ['마무리', m.closer, `V${p0 + 11}`]]
    .forEach(([l, v, f], j) => { sh.set('A' + (s0 + j), l); sh.set('B' + (s0 + j), v, f, NUM); });
  return sh.finish([10, 8, 16, 7, 5, 5, 5, 5, 10, 18, 7, 18, 7, 7, 7, 7, 7, 7, 7, 7, 8, 8, 8, 8, 14, 14, 22, 8, 9, 7, 8, 9, 12, 12]);
}

// DB 시트 열 너비: 이름·스킬 이름·문자 칸은 넓게
function dbWidths(isB) {
  const w = Array(isB ? 56 : 50).fill(8);
  const set = (c, v) => { w[colIdx(c)] = v; };
  ['A', 'B', 'C', 'D', 'O', 'Q', 'S'].forEach((c) => set(c, 6));
  set('I', 16); ['N', 'P', 'R'].forEach((c) => set(c, 16));
  if (isB) { set('AQ', 14); set('AS', 12); set('AV', 12); set('BD', 14); } else { set('AJ', 14); set('AL', 12); set('AO', 12); set('AV', 14); }
  return w;
}

function dbCommon(sh, R, F, rr, d, filled, n) {
  // n: 타자 4 / 투수 3 (스탯 수)
  const type = `TRIM(F${rr})`, grp = `LEFT(TRIM(F${rr}),2)`, aw = `TRIM(G${rr})`;
  const isB = n === 4;
  const AW = isB ? R.AWB : R.AWP, TY = isB ? R.TYPEB : R.TYPEP;
  const pt = `IF(D${rr},IFERROR(VLOOKUP(${type},${R.POTTEUM.all},2,0),0),0)`;
  const common = (k) => (!isB && k === 2 ? '0'
    : `IF(OR(${type}="",${aw}=""),0,IFERROR(INDEX(${AW.all},MATCH(${grp}&"|"&${aw},${AW.keys},0),${k + 2}),0)+IFERROR(VLOOKUP(${grp},${TY.all},${k + 2},0),0))`);
  const trainCols = (k) => [0, 1, 2].map((j) => colName(colIdx('T') + k * 3 + j));
  return { type, grp, pt, common, trainCols };
}

function buildDbB(deck, R, F) {
  const sh = sheet(SH.dbB);
  sh.set('A1', '타자 DB (보관함) — 체크 칸은 1/0');
  sh.row(2, 'A', ['셋포75', '셋포180', '셋포185', '포틈', '포지션', '종류', '각성', '연도', '이름', '풀', '클', '송', '각잠', '스킬1', 'Lv', '스킬2', 'Lv', '스킬3', 'Lv',
    '파워 기본', '파워 훈련', '파워 특훈', '정확 기본', '정확 훈련', '정확 특훈', '선구 기본', '선구 훈련', '선구 특훈', '인내 기본', '인내 훈련', '인내 특훈', '유형', '발사각', '흰존', '콜존',
    '깡보정', '파워', '정확', '선구', '인내', '스킬점수', '각잠점수', '원점수/적용', '스킬확률', '훈재분', '훈재확률', '훈재스탯', '특재분', '특재확률', '특재스탯',
    '(계산용) 파워 합', '(계산용) 정확 합', '(계산용) 선구 합', '(계산용) 인내 합', '(계산용) 원점수', '(계산용) 이름 키']);
  deck.manager.dbB.forEach((row, i) => {
    const rr = DB0 + i, d = computeBatterDB(row), filled = !!(row.name || row.type);
    DBB_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(getPath(row, k), t)));
    const X = dbCommon(sh, R, F, rr, d, filled, 4);
    const FILLED = `OR(TRIM(I${rr})<>"",TRIM(F${rr})<>"")`;
    const show = (v) => (filled ? v : '');
    ['AY', 'AZ', 'BA', 'BB'].forEach((c, k) => sh.set(c + rr, d.baseSums[k], `SUM(${X.trainCols(k)[0]}${rr}:${X.trainCols(k)[2]}${rr})+${X.common(k)}+${X.pt}`));
    const imp = `LEFT(TRIM(F${rr}),2)="임팩"`, y = `IF(A${rr},3,0)`, k180 = `(IF(B${rr},1,0)+IF(C${rr},1,0))`;
    const statF = [`AY${rr}+IF(${imp},${y},${y}+${k180})`, `AZ${rr}+IF(${imp},${y},${y}+${k180})`, `BA${rr}+IF(${imp},0,${k180})`, `BB${rr}+IF(${imp},0,${k180})`];
    ['AK', 'AL', 'AM', 'AN'].forEach((c, k) => sh.set(c + rr, show(d.stats[k]), `IF(${FILLED},${statF[k]},"")`));
    const skF = [['N', 'O'], ['P', 'Q'], ['R', 'S']].map(([a, b]) => F.skill(R.SKB, `${a}${rr}`, `${b}${rr}`, '""')).join('+');
    sh.set('AO' + rr, show(d.skill), `IF(${FILLED},${skF},"")`, NUM);
    const pf = (e) => `IF(D${rr},MAX(0,${e}),${e})`;
    const gakF = `${pf(F.grade('J' + rr, 9))}+${pf(F.grade('K' + rr, 10))}+${F.grade('M' + rr, 13)}`;
    sh.set('AP' + rr, show(d.gak), `IF(${FILLED},${gakF},"")`, NUM);
    sh.set('AJ' + rr, show(d.score), `IF(${FILLED},AK${rr}+AL${rr}*0.85+AM${rr}*0.4+AN${rr}*0.15+AO${rr}+AP${rr}-1.5*AH${rr}-3*AI${rr}-IF(TRIM(AF${rr})="좌",4,0),"")`, NUM);
    const lvF = (j) => `IFERROR(VLOOKUP(TRIM(F${rr}),${R.BASELV.all},${j + 2},0),0)`;
    const rawF = [['N', 0], ['P', 1], ['R', 2]].map(([a, j]) => F.skill(R.SKB, `${a}${rr}`, lvF(j), '""')).join('+');
    sh.set('BC' + rr, d.rawSkill, rawF);
    sh.set('AQ' + rr, d.rawSkillText, `IF(OR(BC${rr}=0,IF(ISNUMBER(AO${rr}),AO${rr},0)=0),"",ROUND(BC${rr},2)&" / "&ROUND(AO${rr},2))`);
    sh.set('AR' + rr, d.rawSkillText ? d.skillProb : '', `IF(AQ${rr}="","",${F.prob('skB', X.grp, `BC${rr}`)})`, '0.00%');
    const tt = `U${rr}&"/"&X${rr}&"/"&AA${rr}&"/"&AD${rr}`, st = `V${rr}&"/"&Y${rr}&"/"&AB${rr}&"/"&AE${rr}`;
    sh.set('AS' + rr, d.trainText, `IF(${tt}="///","",${tt})`);
    sh.set('AT' + rr, d.trainText ? d.trainProb : '', `IF(AS${rr}="","",${F.prob('tr', X.grp, `U${rr}+X${rr}`)})`, '0.00%');
    sh.set('AU' + rr, d.trainText ? d.trainStat : '', `IF(AS${rr}="","",U${rr}+X${rr}*0.85+AA${rr}*0.4)`, NUM);
    sh.set('AV' + rr, d.specialText, `IF(${st}="///","",${st})`);
    sh.set('AW' + rr, d.specialText ? d.specialProb : '', `IF(AV${rr}="","",IFERROR(VLOOKUP(TRIM(F${rr})&"|"&(V${rr}+Y${rr}),${R.SPEC.all},2,0),""))`, '0.00%');
    sh.set('AX' + rr, d.specialText ? d.specialStat : '', `IF(AV${rr}="","",V${rr}+Y${rr}*0.85+AB${rr}*0.4)`, NUM);
    sh.set('BD' + rr, escJs(s(row.name)), ESC(`TRIM(I${rr})`));
  });
  return sh.finish(dbWidths(true));
}

function buildDbP(deck, R, F) {
  const sh = sheet(SH.dbP);
  sh.set('A1', '투수 DB (보관함) — 체크 칸은 1/0. 포지션 SP는 선발, RP·CP는 불펜 가중치');
  sh.row(2, 'A', ['셋포75', '셋포180', '셋포190', '포틈', '포지션', '종류', '각성', '연도', '이름', '장', '침', '변', '각잠', '스킬1', 'Lv', '스킬2', 'Lv', '스킬3', 'Lv',
    '변화 기본', '변화 훈련', '변화 특훈', '구위 기본', '구위 훈련', '구위 특훈', '제구 기본', '제구 훈련', '제구 특훈', '좌완',
    '깡보정', '변화', '구위', '제구', '스킬점수', '각잠점수', '원점수/적용', '스킬확률', '훈재분', '훈재확률', '훈재스탯', '특재분', '특재확률', '특재스탯',
    '(계산용) 변화 합', '(계산용) 구위 합', '(계산용) 제구 합', '(계산용) 원점수', '(계산용) 이름 키', '(계산용) 역할', '(계산용) 스킬 포지션']);
  const wS = PITCH_W['선발'], wB = PITCH_W['불펜'];
  deck.manager.dbP.forEach((row, i) => {
    const rr = DB0 + i, d = computePitcherDB(row), filled = !!(row.name || row.type);
    DBP_IN.forEach(([k, c, t]) => sh.set(c + rr, inputValue(getPath(row, k), t)));
    const X = dbCommon(sh, R, F, rr, d, filled, 3);
    const FILLED = `OR(TRIM(I${rr})<>"",TRIM(F${rr})<>"")`;
    const show = (v) => (filled ? v : '');
    const role = s(row.pos) && ['RP', 'CP', '중계', '마무리', '불펜'].includes(s(row.pos)) ? '불펜' : '선발';
    sh.set('AW' + rr, role, `IF(${isBullF(`TRIM(E${rr})`)},"불펜","선발")`);
    sh.set('AX' + rr, ['RP', 'CP'].includes(s(row.pos)) ? s(row.pos) : 'SP', `IF(OR(TRIM(E${rr})="RP",TRIM(E${rr})="CP"),TRIM(E${rr}),"SP")`);
    const BULL = `AW${rr}="불펜"`;
    ['AR', 'AS', 'AT'].forEach((c, k) => sh.set(c + rr, d.baseSums[k], `SUM(${X.trainCols(k)[0]}${rr}:${X.trainCols(k)[2]}${rr})+${X.common(k)}+${X.pt}`));
    const imp = `LEFT(TRIM(F${rr}),2)="임팩"`;
    const statF = [`AR${rr}+IF(${imp},0,IF(B${rr},1,0)+IF(C${rr},3,0))`, `AS${rr}+IF(A${rr},3,0)+IF(${imp},0,IF(B${rr},1,0)+IF(C${rr},1,0))`, `AT${rr}`];
    ['AE', 'AF', 'AG'].forEach((c, k) => sh.set(c + rr, show(d.stats[k]), `IF(${FILLED},${statF[k]},"")`));
    const skF = [['N', 'O'], ['P', 'Q'], ['R', 'S']].map(([a, b]) => F.skill(R.SKP, `${a}${rr}`, `${b}${rr}`, `AX${rr}`)).join('+');
    sh.set('AH' + rr, show(d.skill), `IF(${FILLED},${skF},"")`, NUM);
    const pf = (e) => `IF(D${rr},MAX(0,${e}),${e})`;
    const gakF = `${pf(`IF(${BULL},${F.grade('J' + rr, 14)},${F.grade('J' + rr, 11)})`)}+${pf(`IF(${BULL},${F.grade('K' + rr, 15)},${F.grade('K' + rr, 12)})`)}+${F.grade('M' + rr, 13)}`;
    sh.set('AI' + rr, show(d.gak), `IF(${FILLED},${gakF},"")`, NUM);
    sh.set('AD' + rr, show(d.score), `IF(${FILLED},IF(${BULL},AE${rr}*${wB.c}+AF${rr}*${wB.s}+AG${rr}*${wB.ctl},AE${rr}*${wS.c}+AF${rr}*${wS.s}+AG${rr}*${wS.ctl})+AH${rr}+AI${rr},"")`, NUM);
    const lvF = (j) => `IFERROR(VLOOKUP(TRIM(F${rr}),${R.BASELV.all},${j + 2},0),0)`;
    const rawF = [['N', 0], ['P', 1], ['R', 2]].map(([a, j]) => F.skill(R.SKP, `${a}${rr}`, lvF(j), `AX${rr}`)).join('+');
    sh.set('AU' + rr, d.rawSkill, rawF);
    sh.set('AJ' + rr, d.rawSkillText, `IF(OR(AU${rr}=0,IF(ISNUMBER(AH${rr}),AH${rr},0)=0),"",ROUND(AU${rr},2)&" / "&ROUND(AH${rr},2))`);
    sh.set('AK' + rr, d.rawSkillText ? d.skillProb : '', `IF(AJ${rr}="","",${F.prob('skP', X.grp, `AU${rr}`)})`, '0.00%');
    const join3 = (a, b, c) => `IF(AND(${a}&""="",${b}&""="",${c}&""=""),"",${a}&"/"&${b}&"/"&${c})`;
    const tv = (stuff, velo, ctl) => `${velo}+${stuff}*IF(${BULL},${wB.c}/${wB.s},${wS.c}/${wS.s})+${ctl}*IF(${BULL},${wB.ctl}/${wB.s},${wS.ctl}/${wS.s})`;
    sh.set('AL' + rr, d.trainText, join3(`U${rr}`, `X${rr}`, `AA${rr}`));
    sh.set('AM' + rr, d.trainText ? d.trainProb : '', `IF(AL${rr}="","",${F.prob('tr', X.grp, `U${rr}+X${rr}`)})`, '0.00%');
    sh.set('AN' + rr, d.trainText ? d.trainStat : '', `IF(AL${rr}="","",${tv(`U${rr}`, `X${rr}`, `AA${rr}`)})`, NUM);
    sh.set('AO' + rr, d.specialText, join3(`V${rr}`, `Y${rr}`, `AB${rr}`));
    sh.set('AP' + rr, d.specialText ? d.specialProb : '', `IF(AO${rr}="","",IFERROR(VLOOKUP(TRIM(F${rr})&"|"&(V${rr}+Y${rr}),${R.SPEC.all},2,0),""))`, '0.00%');
    sh.set('AQ' + rr, d.specialText ? d.specialStat : '', `IF(AO${rr}="","",${tv(`V${rr}`, `Y${rr}`, `AB${rr}`)})`, NUM);
    sh.set('AV' + rr, escJs(s(row.name)), ESC(`TRIM(I${rr})`));
  });
  return sh.finish(dbWidths(false));
}

// ---------------------------------------------------------------------
//  서식 입히기 (팀정보 · 라인업 · DB · 요약) — 칸 위치는 그대로, 색·테두리·드롭다운만
// ---------------------------------------------------------------------
const dbNames = (sheetName) => `${rng(sheetName, 'I', DB0, DB0 + 19)}`;

function decorateTeam(sh) {
  sh.set('A1', sh.cells.A1?.v, null, null, 'sheetTitle'); sh.height(1, 30);
  sh.style('A3:A16', 'label'); sh.style('B3:B12', 'in'); sh.style('B13', 'helper'); sh.style('B14:B15', 'calc'); sh.style('B16:E16', 'calc'); sh.merge('B16:E16'); sh.cells.B16.wrap = 1; sh.height(16, 33);
  sh.style('A13', 'helper');
  sh.box('A3:B12'); sh.box('A13:B15'); sh.box('A16:E16');
  sh.style('D2:E2', 'labelB'); sh.merge('D2:E2'); sh.style('D3:D7', 'sub'); sh.style('E3:E7', 'key');
  sh.box('D2:E7');
  sh.style('A18:D18', 'labelB'); sh.merge('A18:D18');
  sh.style('A19:D19', 'head'); sh.style('A20:A25', 'pos'); sh.style('B20:C25', 'in'); sh.style('D20:D23', 'calc'); sh.style('D24:D25', 'in');
  sh.box('A18:D25');
  sh.style('A27:B27', 'labelB'); sh.merge('A27:B27'); sh.style('A28:A33', 'pos'); sh.style('B28:B33', 'in');
  sh.box('A27:B33');
  sh.style('A35:C35', 'labelB'); sh.merge('A35:C35');
  sh.style('A36:C36', 'head'); sh.style(`A${TM.sd0}:B${TM.sd0 + SD_KEYS.length - 1}`, 'pos'); sh.style(`C${TM.sd0}:C${TM.sd0 + SD_KEYS.length - 1}`, 'in');
  sh.style(`B${TM.sd0}:B${TM.sd0 + SD_KEYS.length - 1}`, 'note');
  sh.box(`A35:C${TM.sd0 + SD_KEYS.length - 1}`);
  sh.valid('B3', LIST(OPTIONS.teams));
  sh.valid('B5:B6', LIST(OPTIONS.buffBatter));
  sh.valid('B7', LIST(OPTIONS.catcherLead));
  sh.valid('B8', LIST(OPTIONS.tactic));
  sh.valid('B9', LIST(OPTIONS.winTeam));
  sh.valid('B10', LIST(OPTIONS.chaseTeam));
  sh.valid('B11', `${rng(SH.dbB, 'I', DB0, DB0 + 19)}`, false);
  sh.valid('B12', `${rng(SH.dbP, 'I', DB0, DB0 + 19)}`, false);
  sh.valid(`C${TM.sd0}:C${TM.sd0 + SD_KEYS.length - 1}`, '"좌,우"');
  for (let r = 2; r <= TM.sd0 + SD_KEYS.length; r++) if (!sh.heights[r]) sh.height(r, 16.5);
}

function decorateLineup(sh) {
  sh.set('A1', sh.cells.A1?.v, null, null, 'sheetTitle'); sh.height(1, 30);
  const b0 = LU.bat0, b8 = LU.bat0 + 8, p0 = LU.pit0, p11 = LU.pit0 + 11, s0 = LU.sum0;
  sh.style('A2:J2', 'head'); sh.style('K2:AH2', 'headC'); sh.height(2, 33);
  sh.style(`A${b0}:A${b8}`, 'pos'); sh.style(`B${b0}:J${b8}`, 'in'); sh.style(`K${b0}:AH${b8}`, 'calc'); sh.style(`AC${b0}:AC${b8}`, 'key');
  sh.style(`K${b0}:K${b8}`, 'helper');
  sh.box(`A2:AH2`); sh.box(`A${b0}:AH${b8}`); sh.box(`AC2:AC${b8}`);
  sh.set('A' + (p0 - 2), sh.cells['A' + (p0 - 2)]?.v, null, null, 'labelB'); sh.style(`A${p0 - 2}:H${p0 - 2}`, 'labelB'); sh.merge(`A${p0 - 2}:H${p0 - 2}`);
  sh.style(`A${p0 - 1}:H${p0 - 1}`, 'head'); sh.style(`I${p0 - 1}:Z${p0 - 1}`, 'headC'); sh.height(p0 - 1, 33);
  sh.style(`A${p0}:A${p11}`, 'pos'); sh.style(`B${p0}:H${p11}`, 'in'); sh.style(`I${p0}:Z${p11}`, 'calc'); sh.style(`V${p0}:V${p11}`, 'key');
  sh.style(`B${p0}:B${p0 + 4}`, 'calc'); sh.style(`B${p11}`, 'calc'); sh.style(`I${p0}:I${p11}`, 'helper');
  sh.box(`A${p0 - 1}:Z${p0 - 1}`); sh.box(`A${p0}:Z${p0 + 4}`); sh.box(`A${p0 + 5}:Z${p0 + 10}`); sh.box(`A${p11}:Z${p11}`); sh.box(`V${p0 - 1}:V${p11}`);
  sh.style(`A${s0 - 1}:B${s0 - 1}`, 'labelB'); sh.merge(`A${s0 - 1}:B${s0 - 1}`);
  sh.style(`A${s0}:A${s0 + 10}`, 'sub'); sh.style(`B${s0}:B${s0 + 10}`, 'key');
  sh.box(`A${s0 - 1}:B${s0 + 10}`);
  sh.valid(`B${b0}:B${b8}`, '"1,2,3,4,5,6,7,8,9"');
  sh.valid(`C${b0}:C${b8}`, dbNames(SH.dbB), false);
  sh.valid(`C${p0}:C${p11}`, dbNames(SH.dbP), false);
  sh.valid(`B${p0 + 5}:B${p0 + 10}`, LIST(OPTIONS.rpRoles));
  sh.valid(`A${b0}:A${b8}`, LIST(OPTIONS.batterPos), false);
  sh.freeze(3, 2);
  for (let r = 3; r <= s0 + 11; r++) if (!sh.heights[r]) sh.height(r, 16.5);
}

function decorateDb(sh, isB) {
  sh.set('A1', sh.cells.A1?.v, null, null, 'sheetTitle'); sh.height(1, 30);
  const r1 = DB0 + 19;
  const inEnd = isB ? 'AI' : 'AC', cEnd = isB ? 'BD' : 'AX', key = isB ? 'AJ' : 'AD', help0 = isB ? 'AY' : 'AR';
  sh.style(`A2:${inEnd}2`, 'head'); sh.style(`${colName(colIdx(inEnd) + 1)}2:${cEnd}2`, 'headC'); sh.height(2, 33);
  sh.style(`A${DB0}:${inEnd}${r1}`, 'in');
  sh.style(`${colName(colIdx(inEnd) + 1)}${DB0}:${cEnd}${r1}`, 'calc');
  sh.style(`${key}${DB0}:${key}${r1}`, 'key');
  sh.style(`${help0}${DB0}:${cEnd}${r1}`, 'helper');
  sh.box(`A2:${cEnd}2`); sh.box(`A${DB0}:${inEnd}${r1}`); sh.box(`${colName(colIdx(inEnd) + 1)}${DB0}:${cEnd}${r1}`);
  sh.valid(`A${DB0}:D${r1}`, OX01);
  sh.valid(`E${DB0}:E${r1}`, LIST(isB ? OPTIONS.batterPos : OPTIONS.pitcherPos), false);
  sh.valid(`F${DB0}:F${r1}`, LIST(OPTIONS.cardType), false);
  sh.valid(`G${DB0}:G${r1}`, LIST(OPTIONS.awaken), false);
  sh.valid(`J${DB0}:M${r1}`, LIST(OPTIONS.grade), false);
  ['N', 'P', 'R'].forEach((c) => sh.valid(`${c}${DB0}:${c}${r1}`, isB ? '$SKNB' : '$SKNP', false));
  ['O', 'Q', 'S'].forEach((c) => sh.valid(`${c}${DB0}:${c}${r1}`, LIST(OPTIONS.skillLv.map(String))));
  if (isB) sh.valid(`AF${DB0}:AF${r1}`, LIST(OPTIONS.hand));
  else sh.valid(`AC${DB0}:AC${r1}`, LIST(OPTIONS.ox), false);
  sh.freeze(9, 2);
  for (let r = 3; r <= r1; r++) sh.height(r, 16.5);
}

// ---------------------------------------------------------------------
//  통합 문서
// ---------------------------------------------------------------------
// deck: 정규화된 덱, who: 제목에 쓸 이름 → 시트 목록(서식 포함). 파일로 만들기는 workbookBytes
export function buildWorkbook(deck, who = '') {
  const ref = buildRef();
  const R = { ...ref, bpRows: [] };
  // BP 표의 행 키 (전술표 행 칸의 계산값용)
  for (const tac of OPTIONS.tactic) for (const win of OPTIONS.winTeam) for (const chase of OPTIONS.chaseTeam) R.bpRows.push([`${tac}|${win}|${chase}`]);
  const F = frag(R);
  const m = computeManager(deck.manager);
  const c = computeCalc(deck.calc);

  const calc = buildCalc(deck, R, F);
  const team = buildTeam(deck, R, F, m);
  // 팀정보 입력값 (내실·시너지·세트덱 포함)
  inputFields(deck).filter(([sh]) => sh === SH.team).forEach(([, path, addr, t]) => team.set(addr, inputValue(getPath(deck, path), t)));
  decorateTeam(team);
  team.finish([26, 26, 12, 16, 12]);
  const lineup = buildLineup(deck, R, F, m); decorateLineup(lineup);
  const dbB = buildDbB(deck, R, F); decorateDb(dbB, true);
  const dbP = buildDbP(deck, R, F); decorateDb(dbP, false);

  const sum = sheet('요약');
  sum.height(1, 37.5);
  sum.set('B2', `onesol 덱 보정 — ${who}`, null, null, 'title'); sum.style('B2:G3', 'title'); sum.merge('B2:G3'); sum.box('B2:G3');
  sum.set('B5', '내보낸 시각', null, null, 'label'); sum.style('C5:G5', 'in'); sum.set('C5', new Date().toLocaleString('ko-KR'), null, null, 'in'); sum.merge('C5:G5');
  sum.set('B6', '안내', null, null, 'label'); sum.style('C6:G6', 'note');
  sum.set('C6', '흰 칸은 입력값, 회색 칸은 엑셀 수식입니다. 엑셀에서 입력값을 고치면 다시 계산되고, 고친 파일을 웹의 "엑셀 가져오기"로 불러오면 그대로 반영됩니다.', null, null, 'note');
  sum.merge('C6:G6'); sum.height(6, 48); sum.cells.C6.wrap = 1;
  sum.box('B5:G6');
  sum.row(8, 'B', ['', '총 보정', '타자 합', '투수 합', '타자 평균', '투수 평균'], 'head');
  sum.set('B9', '덱 보정 계산기', null, null, 'label');
  const calcA = [`E2`, `D${C.bat0 + 9}`, `D${C.pit0 + 12}`, `${CALC_PANEL[0]}${C.pit0 + 1}`, `${CALC_PANEL[0]}${C.pit0 + 5}`];
  calcA.forEach((a, j) => sum.set('CDEFG'[j] + 9, [c.total, c.batterSum, c.pitcherSum, c.batterAvg, c.pitcherAvg][j], sref(SH.calc, a), j ? NUM : null, j ? 'key' : 'totalS'));
  sum.set('B10', '덱 보정 관리기', null, null, 'label');
  ['E3', 'E4', 'E5', 'E6', 'E7'].forEach((a, j) => sum.set('CDEFG'[j] + 10, [m.total, m.batterSum, m.pitcherSum, m.batterAvg, m.pitcherAvg][j], sref(SH.team, a), j ? NUM : null, j ? 'key' : 'totalS'));
  sum.box('B8:G10');
  sum.set('B12', '시트', null, null, 'labelB'); sum.set('C12', '내용', null, null, 'labelB'); sum.style('C12:G12', 'labelB'); sum.merge('C12:G12');
  [[SH.calc, '덱 보정 계산기 (\'덱파워 계산기\' 배치 + 추가 계산 칸·훈련 비교·선수 비교)'], [SH.team, '관리기 팀 정보 · 내실 · 시너지 · 세트덱 · 점수판'],
    [SH.lineup, '관리기 타자·투수 라인업 (이름은 DB에서 고르기)'], [SH.dbB, '타자 보관함'], [SH.dbP, '투수 보관함'], [SH.ref, '수식이 참조하는 기준표 (고치지 마세요)']]
    .forEach(([n, d], j) => { const rr = 13 + j; sum.set('B' + rr, n, null, null, 'pos'); sum.style(`C${rr}:G${rr}`, 'note'); sum.set('C' + rr, d, null, null, 'note'); sum.merge(`C${rr}:G${rr}`); });
  sum.box('B12:G18');
  sum.style('C9:G10', 'key'); sum.style('C9', 'totalS'); sum.style('C10', 'totalS');
  for (let r = 2; r <= 18; r++) if (!sum.heights[r]) sum.height(r, r === 9 || r === 10 ? 30 : 16.5);
  sum.finish([3.25, 16, 16, 12, 12, 12, 12]);

  ref.sh.freeze(0, 2);
  const json = JSON.stringify({ app: 'onesol-deck', layout: LAYOUT, version: deck.version || 1, deck: { calc: deck.calc, manager: deck.manager } });
  const data = sheet(DATA_SHEET);
  for (let i = 0, r = 1; i < json.length; i += CHUNK, r++) data.set('A' + r, json.slice(i, i + CHUNK));

  return {
    sheets: [
      { sh: sum }, { sh: calc }, { sh: team }, { sh: lineup }, { sh: dbB }, { sh: dbP }, { sh: ref.sh.finish() }, { sh: data, hidden: true },
    ],
    names: { SKNB: ref.SKNB, SKNP: ref.SKNP },
  };
}

// ExcelJS로 .xlsx 바이트를 만듦 — 파일을 열 때 엑셀이 모든 수식을 다시 계산하도록 fullCalcOnLoad
const BORDER_THIN = { style: 'thin', color: { argb: 'FF000000' } };
const BORDER_MED = { style: 'medium', color: { argb: 'FF000000' } };
export async function workbookBytes(ExcelJS, spec) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'onesol';
  wb.calcProperties.fullCalcOnLoad = true;
  for (const { sh, hidden } of spec.sheets) {
    const ws = wb.addWorksheet(sh.name, hidden ? { state: 'hidden' } : {});
    if (sh.frozen) ws.views = [{ state: 'frozen', xSplit: sh.frozen.x, ySplit: sh.frozen.y }];
    if (sh.widths) sh.widths.forEach((w, j) => { ws.getColumn(j + 1).width = w; });
    for (const [addr, c] of Object.entries(sh.cells)) {
      const cell = ws.getCell(addr);
      if (c.f) cell.value = { formula: c.f, result: c.t === undefined ? '' : c.v };
      else if (c.t) cell.value = c.v;
      const st = STY[c.st || 'plain'] || {};
      cell.font = { name: 'Calibri', size: 11, ...(st.font || {}), ...(st.font?.color ? { color: { argb: st.font.color } } : {}) };
      cell.alignment = { horizontal: st.align || 'center', vertical: 'middle', ...(st.wrap || c.wrap ? { wrapText: true } : {}) };
      if (st.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
      if (st.border) cell.border = { top: BORDER_THIN, bottom: BORDER_THIN, left: BORDER_THIN, right: BORDER_THIN };
      const z = c.z || st.numFmt;
      if (z && (c.t === 'n' || c.f)) cell.numFmt = z;
    }
    // 표 바깥 굵은 테두리
    for (const range of sh.boxes) {
      const { c0, r0, c1, r1 } = decodeRange(range);
      for (let r = r0; r <= r1; r++) for (let cc = c0; cc <= c1; cc++) {
        if (r !== r0 && r !== r1 && cc !== c0 && cc !== c1) continue;
        const cell = ws.getCell(r, cc + 1);
        const b = { ...(cell.border || {}) };
        if (r === r0) b.top = BORDER_MED;
        if (r === r1) b.bottom = BORDER_MED;
        if (cc === c0) b.left = BORDER_MED;
        if (cc === c1) b.right = BORDER_MED;
        cell.border = b;
      }
    }
    for (const range of sh.merges) ws.mergeCells(range);
    for (const { range, list, strict } of sh.valids) {
      const f = list === '$SKNB' ? spec.names.SKNB : list === '$SKNP' ? spec.names.SKNP : list;
      ws.dataValidations.add(range, {
        type: 'list', allowBlank: true, formulae: [f],
        showErrorMessage: strict, errorStyle: strict ? 'stop' : 'information', error: '목록에 있는 값을 고르세요',
      });
    }
    for (const [r, h] of Object.entries(sh.heights)) ws.getRow(+r).height = h;
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf);
}

// 이 사이트에서 내보낸 파일이면 덱을 돌려줌(엑셀에서 고친 입력값 반영), 아니면 null. wb: SheetJS로 읽은 통합 문서
export function readExported(wb) {
  const ws = wb.Sheets[DATA_SHEET];
  if (!ws) return null;
  let json = '';
  for (let r = 1; ws['A' + r]; r++) json += String(ws['A' + r].v);
  let o;
  try { o = JSON.parse(json); } catch { return null; }
  if (!o || o.app !== 'onesol-deck' || !o.deck) return null;
  const deck = o.deck;
  if (o.layout !== LAYOUT) return deck;
  for (const [sh, path, addr, t] of inputFields(deck)) {
    const w = wb.Sheets[sh];
    if (!w) continue;
    const cell = w[addr];
    const v = cell ? cell.v : '';
    let val;
    if (t === 'bool') val = v === true || v === 1 || String(v).toUpperCase() === 'TRUE' || s(v) === '1';
    else if (v === null || v === undefined || s(v) === '') val = '';
    else if (t === 'num') { const x = Number(v); val = Number.isFinite(x) ? x : ''; }
    else val = typeof v === 'string' ? v : String(v);
    setPath(deck, path, val);
  }
  return deck;
}
