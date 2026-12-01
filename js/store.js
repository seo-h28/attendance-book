import { holidayName } from './holidays.js';

// 데이터 저장소: 이 기기(태블릿/PC)의 브라우저 안에만 저장된다.
// 개인정보 최소화: 이름, 전화번호 뒷 4자리, 프로그램명만 보관한다.
// 주소 끝에 ?demo 를 붙이면 체험 모드: 실제 데이터와 완전히 따로 저장된다
export const isDemo = new URLSearchParams(location.search).has('demo');
const KEY = isDemo ? 'chulseokbu.demo' : 'chulseokbu.v1';

export const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function empty() {
  // holidaysOff: 공휴일에는 모든 수업을 쉬는 것으로 볼지 (수업별로 '공휴일에도 수업'을 켤 수 있음)
  return { v: 1, device: '', pin: '', programs: {}, members: {}, records: {}, lastExport: 0, holidaysOff: true };
}

export let state = empty();

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) state = Object.assign(empty(), JSON.parse(raw));
  } catch (e) {
    console.error(e);
  }
  // 색깔 기능 이전에 만든 수업에도 색을 정해 준다
  for (const n of programNames()) if (state.programs[n].color == null) state.programs[n].color = freeColor(n);
  // 분기 기능 이전에 만든 수업은 이번 달을 분기 시작으로 본다 (담당자가 바꿀 수 있음)
  for (const n of programNames()) if (!state.programs[n].quarter) state.programs[n].quarter = thisMonth();
  // 모든 수업(웰빙댄스 반 포함)이 서로 다른 색이 되도록 정리
  fixDuplicateColors();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  return state;
}

export function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    alert('저장에 실패했습니다. 기기 저장 공간을 확인해 주세요.\n' + e.message);
    return false;
  }
}

export function resetAll() {
  state = empty();
  save();
}

/**
 * 기준 날짜 이전의 출석 기록을 지운다 (개인정보 보관 기간 관리).
 * 명단에서 이미 빠졌고 남은 기록도 없는 분은 이름까지 지운다.
 */
export function pruneBefore(cutoff) {
  let days = 0;
  for (const date of Object.keys(state.records)) {
    if (date < cutoff) { delete state.records[date]; days++; }
  }
  const stillUsed = new Set(Object.values(state.records).flatMap((d) => Object.keys(d)));
  let people = 0;
  for (const [id, m] of Object.entries(state.members)) {
    if (!m.active && !stillUsed.has(id)) { delete state.members[id]; people++; }
  }
  save();
  return { days, people };
}

/** 문제 신고용 요약. 이름·번호 같은 개인정보는 넣지 않는다. */
export function diagnostics() {
  const raw = (() => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } })();
  const members = Object.values(state.members);
  const dates = Object.keys(state.records).sort();
  return {
    programs: programNames().length,
    activeMembers: members.filter((m) => m.active).length,
    allMembers: members.length,
    recordDays: dates.length,
    records: Object.values(state.records).reduce((n, d) => n + Object.values(d).filter((r) => !r.x).length, 0),
    firstDate: dates[0] || '-',
    lastDate: dates[dates.length - 1] || '-',
    storageKB: Math.round((raw.length * 2) / 1024),
  };
}

/** 체험 모드에서 가상 데이터로 통째로 바꾼다 */
export function replaceState(next) {
  state = Object.assign(empty(), next);
  save();
}

/* ---------- 날짜 ---------- */

const pad = (n) => String(n).padStart(2, '0');
export const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const timeStr = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
export function parseDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function dateLabel(key) {
  const d = parseDate(key);
  return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}

/* ---------- 프로그램 / 명단 ---------- */

export const memberId = (program, name, last4) => `${program}|${name}|${last4}`;

/**
 * 수업 목록. 같은 묶음(예: 웰빙댄스 초급·중급…)은 함께, 엑셀 칸 순서(order)대로.
 */
export function programNames() {
  const key = (n) => state.programs[n].group || n;
  return Object.keys(state.programs)
    .filter((p) => !state.programs[p].deleted)
    .sort((a, b) => key(a).localeCompare(key(b), 'ko')
      || (state.programs[a].order ?? 0) - (state.programs[b].order ?? 0)
      || a.localeCompare(b, 'ko'));
}

/** 같은 묶음의 수업들 (묶음이 없으면 자기 자신만) */
export function groupMembers(name) {
  const g = state.programs[name]?.group;
  return g ? programNames().filter((n) => state.programs[n].group === g) : [name];
}

// 수업별 색깔: 무지개 순서의 단색. ink = 그 색 위에 쓰는 글자색(밝은 색은 검정 글자)
// 수업이 7개를 넘으면 뒤의 색을 이어서 쓴다.
export const PALETTE = [
  { name: '빨강', c: '#d32f2f', ink: '#ffffff' },
  { name: '주황', c: '#f57c00', ink: '#1f2421' },
  { name: '노랑', c: '#fbc02d', ink: '#1f2421' },
  { name: '초록', c: '#2e7d32', ink: '#ffffff' },
  { name: '파랑', c: '#1565c0', ink: '#ffffff' },
  { name: '남색', c: '#283593', ink: '#ffffff' },
  { name: '보라', c: '#7b1fa2', ink: '#ffffff' },
  { name: '분홍', c: '#c2185b', ink: '#ffffff' },
  { name: '청록', c: '#00838f', ink: '#ffffff' },
  { name: '갈색', c: '#6d4c41', ink: '#ffffff' },
  { name: '회색', c: '#546e7a', ink: '#ffffff' },
  // 수업이 많아도 겹치지 않게 더한 색 (앞 번호는 그대로 두어 예전 데이터 색이 바뀌지 않게)
  { name: '연두', c: '#7cb342', ink: '#1f2421' },
  { name: '하늘', c: '#29b6f6', ink: '#1f2421' },
  { name: '연보라', c: '#9575cd', ink: '#1f2421' },
  { name: '살구', c: '#ff8a65', ink: '#1f2421' },
  { name: '민트', c: '#26a69a', ink: '#1f2421' },
  { name: '라임', c: '#c0ca33', ink: '#1f2421' },
  { name: '검정', c: '#263238', ink: '#ffffff' },
  { name: '연분홍', c: '#f48fb1', ink: '#1f2421' },
];

// 묶음 수업(웰빙댄스 초급·중급…)의 바탕색. 반마다의 색(color)은 [초급] 같은 반 표시에 쓴다.
export const GROUP_BG = { name: '베이지', c: '#f1e6d2', ink: '#3b3024' };

/** 다른 수업들이 쓰는 색: Map(색 번호 → 수업 이름) */
export function usedColors(except) {
  const used = new Map();
  for (const n of programNames()) if (n !== except) used.set(state.programs[n].color, n);
  return used;
}

/** 다른 수업이 아직 안 쓰는 색 중 첫 번째 (무지개 순서). extra: 함께 피할 색 */
export function freeColor(except, extra = new Set()) {
  const used = usedColors(except);
  const i = PALETTE.findIndex((_, k) => !used.has(k) && !extra.has(k));
  return i >= 0 ? i : programNames().length % PALETTE.length;
}

/** 색이 겹치는 수업이 있으면 뒤의 것을 안 쓰는 색으로 바꾼다 (반이 하나인 수업이 먼저 자기 색을 가짐) */
function fixDuplicateColors() {
  const names = programNames();
  const ordered = [...names.filter((n) => !state.programs[n].group), ...names.filter((n) => state.programs[n].group)];
  const taken = new Set();
  for (const n of ordered) {
    const p = state.programs[n];
    if (p.color == null || taken.has(p.color)) {
      const free = PALETTE.findIndex((_, k) => !taken.has(k));
      if (free >= 0) p.color = free;
    }
    taken.add(p.color);
  }
}

export function colorOf(name) {
  return PALETTE[state.programs[name]?.color ?? 0] || PALETTE[0];
}

export function ensureProgram(name, init = {}) {
  if (!state.programs[name] || state.programs[name].deleted) {
    state.programs[name] = { days: [], times: {}, teacher: '', off: [], color: freeColor(name), quarter: thisMonth(), ...init, u: Date.now() };
  }
  return state.programs[name];
}

/** 새 수업 만들기 (명단 없이) */
export function addProgram(name, init) {
  const p = ensureProgram(name, init);
  save();
  return p;
}

/**
 * 그날 그 수업이 쉬는 이유. 쉬지 않으면 null.
 * 담당자가 직접 정한 휴강일이 먼저, 그다음 공휴일.
 */
export function offReason(name, date) {
  const p = state.programs[name];
  if (!p) return null;
  if (makeupFor(name, date)) return null; // 보강일로 정한 날은 쉬는 날이 아니다
  if (p.off?.includes(date)) return '휴강';
  if (state.holidaysOff && !p.holidayClass) return holidayName(date);
  return null;
}

/* ---------- 휴강 조정 ----------
 * 수업이 빠진 날(강사 사정 휴강, 공휴일)마다 담당자가 어떻게 할지 고른다.
 * p.adjust = { '빠진 날': { type: 'makeup', date: '보강일' } | { type: 'skip' } }
 *   makeup: 다른 날에 보강 → 보강일이 수업일로 잡혀 횟수가 그대로 유지된다
 *   skip:   그냥 쉼 → 그 달 수업 횟수가 하나 줄어든다
 *   (없음): 아직 정하지 않음 → '조정 필요'로 표시
 */
export const adjustOf = (name, date) => state.programs[name]?.adjust?.[date] || null;

/** 그날이 이 수업의 보강일이면 원래(빠진) 날짜 */
export function makeupFor(name, date) {
  const adj = state.programs[name]?.adjust || {};
  return Object.keys(adj).find((k) => adj[k].type === 'makeup' && adj[k].date === date) || null;
}

export function setAdjust(name, offDate, value) {
  const adjust = { ...(state.programs[name]?.adjust || {}) };
  if (value) adjust[offDate] = value;
  else delete adjust[offDate];
  updateProgram(name, { adjust });
}

function hasRecordOn(name, date) {
  const day = state.records[date];
  if (!day) return false;
  return Object.entries(day).some(([id, r]) => !r.x && state.members[id]?.program === name);
}

/** 수업 요일인데 쉬게 된 날(출석 기록이 있으면 수업한 것으로 보고 뺀다) */
export function missedDates(name, from, to) {
  const p = state.programs[name];
  if (!p?.days?.length) return [];
  const out = [];
  for (let d = parseDate(from); dateKey(d) <= to; d.setDate(d.getDate() + 1)) {
    const key = dateKey(d);
    if (p.days.includes(d.getDay()) && offReason(name, key) && !hasRecordOn(name, key)) out.push(key);
  }
  return out;
}

/** 아직 어떻게 할지 정하지 않은 빠진 날: 이번 분기 시작 ~ (분기 끝과 다음 달 중 늦은 달) */
export function pendingAdjust(name) {
  const q = quarterOf(name);
  const last = [q.end, addMonths(thisMonth(), 1)].sort().pop();
  const [y, m] = last.split('-').map(Number);
  const to = dateKey(new Date(y, m, 0));
  return missedDates(name, `${q.start}-01`, to).filter((d) => !adjustOf(name, d));
}

/* ---------- 분기 ----------
 * 수업마다 분기 시작 달(quarter, 'YYYY-MM')이 있고, 그 달부터 3개월이 한 분기다.
 * 분기 안에서는 명단 파일을 불러올 때마다 사람이 누적되고,
 * 담당자가 [분기 완료]를 누르면 명단을 비우고 다음 분기로 넘어간다.
 */
export const thisMonth = () => dateKey().slice(0, 7);
export function addMonths(ym, k) {
  const [y, m] = ym.split('-').map(Number);
  return dateKey(new Date(y, m - 1 + k, 1)).slice(0, 7);
}
export const monthLabel = (ym) => `${Number(ym.slice(5, 7))}월`;

/** {start, months:[3개월], end, label:'12월~2월', index: 지금이 몇 번째 달(0~2, 밖이면 -1)} */
export function quarterOf(name) {
  const start = state.programs[name]?.quarter || thisMonth();
  const months = [0, 1, 2].map((k) => addMonths(start, k));
  const now = thisMonth();
  const yearOf = (ym) => ym.slice(0, 4);
  const label = `${yearOf(months[0]) !== yearOf(now) || yearOf(months[2]) !== yearOf(months[0]) ? `${yearOf(months[0]).slice(2)}년 ` : ''}${monthLabel(months[0])}~${yearOf(months[2]) !== yearOf(months[0]) ? `${yearOf(months[2]).slice(2)}년 ` : ''}${monthLabel(months[2])}`;
  return { start, months, end: months[2], label, index: months.indexOf(now), over: now > months[2] };
}

/** 그분이 등록한 달 (예전 데이터는 분기 시작 달로 본다) */
export const joinedOf = (m) => m.joined || state.programs[m.program]?.quarter || '0000-00';

/** 이번 분기 등록 현황: [{month, count}] 3개월 + 합계 */
export function registrationCounts(name) {
  const q = quarterOf(name);
  const counts = q.months.map((month) => ({ month, count: 0 }));
  for (const m of membersOf(name)) {
    let i = q.months.indexOf(joinedOf(m));
    if (i < 0) i = joinedOf(m) < q.start ? 0 : 2;
    counts[i].count++;
  }
  return { counts, total: counts.reduce((a, c) => a + c.count, 0) };
}

/** 분기 완료: 지금 명단을 비우고(출석 기록은 남김) 다음 분기로 */
export function completeQuarter(name) {
  const now = Date.now();
  const q = quarterOf(name);
  let n = 0;
  for (const m of Object.values(state.members)) {
    if (m.program === name && m.active) { Object.assign(m, { active: false, u: now }); n++; }
  }
  // 다음 분기: 원래 분기 다음 달부터. 분기가 한참 지났으면 이번 달부터
  let next = addMonths(q.start, 3);
  if (next < thisMonth() && !q.months.includes(thisMonth())) next = thisMonth();
  updateProgram(name, { quarter: next });
  return { members: n, next };
}

/* 요일별 수업 시간: times = {요일번호: '10:40-11:30'}. 예전 데이터의 time 은 모든 요일 공통 시간으로 본다. */
export function timeOn(p, weekday) {
  return p?.times?.[weekday] || p?.time || '';
}

export const sortDays = (days = []) => days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** '월·수 10:40-11:30' 또는 '월 10:40-11:30 · 수 14:00-15:30' */
export function scheduleText(p) {
  const days = sortDays(p?.days);
  if (!days.length) return '';
  const times = days.map((d) => timeOn(p, d));
  if (times.every((t) => t === times[0])) return `${days.map((d) => WEEKDAYS[d]).join('·')}${times[0] ? ' ' + times[0] : ''}`;
  return days.map((d, i) => `${WEEKDAYS[d]}${times[i] ? ' ' + times[i] : ''}`).join(' · ');
}

export function updateProgram(name, patch) {
  Object.assign(ensureProgram(name), patch, { u: Date.now() });
  save();
}

export function deleteProgram(name) {
  const now = Date.now();
  state.programs[name] = { ...state.programs[name], deleted: true, u: now };
  for (const m of Object.values(state.members)) if (m.program === name && m.active) Object.assign(m, { active: false, u: now });
  save();
}

/** 프로그램의 현재 명단 (가나다순) */
export function membersOf(program, { includeInactive = false } = {}) {
  return Object.values(state.members)
    .filter((m) => m.program === program && (includeInactive || m.active))
    .sort((a, b) => a.name.localeCompare(b.name, 'ko') || a.last4.localeCompare(b.last4));
}

/** 같은 프로그램 안에서 이름이 같은 사람이 있는지 */
export function duplicateNames(members) {
  const count = {};
  for (const m of members) count[m.name] = (count[m.name] || 0) + 1;
  return new Set(Object.keys(count).filter((n) => count[n] > 1));
}

export function addMember(program, name, last4, extra = false) {
  ensureProgram(program);
  const id = memberId(program, name, last4);
  state.members[id] = { id, program, name, last4, active: true, extra, joined: thisMonth(), u: Date.now() };
  save();
  return state.members[id];
}

/**
 * 이름·뒷자리 고치기. 출석 기록도 새 이름으로 옮긴다.
 * 예전 칸은 '지움'으로 남겨서 다른 태블릿과 합칠 때도 고친 내용이 이긴다.
 */
export function renameMember(id, name, last4) {
  const old = state.members[id];
  if (!old) return null;
  const newId = memberId(old.program, name, last4);
  if (newId === id) return old;
  if (state.members[newId]?.active) return false; // 같은 사람이 이미 있음
  const now = Date.now();
  state.members[newId] = { ...old, id: newId, name, last4, active: true, u: now };
  Object.assign(old, { active: false, u: now });
  for (const day of Object.values(state.records)) {
    const r = day[id];
    if (r && !r.x) {
      day[newId] = { ...r, u: now };
      day[id] = { x: 1, u: now };
    }
  }
  save();
  return state.members[newId];
}

export function removeMember(id) {
  const m = state.members[id];
  // removed: 담당자가 직접 뺀 분 (분기 완료로 끝난 분과 구분해 출석부에서 빼기 위함)
  if (m) Object.assign(m, { active: false, removed: true, u: Date.now() });
  save();
}

/**
 * 명단 적용.
 * - mode 'add' (기본): 이번 분기 명단에 새로 온 분만 더한다. 이미 있는 분은 그대로 (누적).
 * - mode 'replace': 파일에 없는 분은 명단에서 뺀다. 지난 출석 기록은 그대로 남긴다.
 * joined: {수업: 'YYYY-MM'} 새로 더해지는 분의 등록 달
 */
export function applyRoster(roster /* {program: [{name,last4,gender?,kind?,paid?}]} */, { mode = 'add', joined = {}, waitlists = {} } = {}) {
  const now = Date.now();
  // 성별·구분·납부: 파일에 있으면 담는다 (없으면 예전 값 유지)
  const extra = (p, prev) => ({
    gender: p.gender || prev?.gender || '',
    kind: p.kind || prev?.kind || '',
    paid: p.paid || prev?.paid || '',
  });
  let added = 0;
  let kept = 0;
  let removed = 0;
  for (const [program, people] of Object.entries(roster)) {
    ensureProgram(program);
    const keep = new Set();
    for (const p of people) {
      const id = memberId(program, p.name, p.last4);
      keep.add(id);
      const prev = state.members[id];
      if (prev?.active) {
        kept++;
        const ex = extra(p, prev);
        if (ex.gender !== (prev.gender || '') || ex.kind !== (prev.kind || '') || ex.paid !== (prev.paid || '')) Object.assign(prev, ex, { u: now });
        continue;
      }
      added++;
      state.members[id] = { id, program, name: p.name, last4: p.last4, active: true, extra: false, joined: joined[program] || thisMonth(), ...extra(p), u: now };
    }
    // 대기자 명단은 파일 내용으로 통째로 바꾼다
    if (waitlists[program]) updateProgram(program, { waitlist: waitlists[program].map(({ name, last4, gender, kind, order }) => ({ name, last4, gender, kind, order })) });
    if (mode !== 'replace') continue;
    for (const m of Object.values(state.members)) {
      if (m.program === program && m.active && !keep.has(m.id)) {
        Object.assign(m, { active: false, removed: true, u: now });
        removed++;
      }
    }
  }
  save();
  return { added, kept, removed };
}

/* ---------- 출석 ---------- */

export function getRecord(date, id) {
  const r = state.records[date]?.[id];
  return r && !r.x ? r : null;
}

export function setAttendance(date, id, present) {
  const day = (state.records[date] ||= {});
  day[id] = present ? { t: timeStr(), u: Date.now(), by: state.device || '' } : { x: 1, u: Date.now() };
  save();
}

export function countPresent(date, members) {
  return members.filter((m) => getRecord(date, m.id)).length;
}

/**
 * 그날 있는(또는 있었던) 수업과 출석 현황.
 * 수업 요일이거나 실제 출석 기록이 있으면 그날 수업으로 본다.
 * @returns {{name:string, off:boolean, present:number, total:number}[]}
 */
export function daySummary(date) {
  const weekday = parseDate(date).getDay();
  const day = state.records[date] || {};
  const out = [];
  for (const name of programNames()) {
    const p = state.programs[name];
    const all = membersOf(name, { includeInactive: true });
    const present = all.filter((m) => day[m.id] && !day[m.id].x).length;
    const scheduled = p.days?.includes(weekday);
    const makeupOf = makeupFor(name, date);
    if (!scheduled && !present && !makeupOf) continue;
    // 총 인원: 지금 명단 + 그날 출석했지만 지금은 명단에서 빠진 분
    const total = all.filter((m) => m.active || (day[m.id] && !day[m.id].x)).length;
    const reason = offReason(name, date);
    const adjust = reason ? adjustOf(name, date) : null;
    out.push({ name, off: !!reason, reason, adjust, makeupOf, present, total, time: timeOn(p, weekday) });
  }
  // 그날 수업 시간 순서로 (시간이 없으면 뒤로)
  return out.sort((a, b) => (a.time || '99').localeCompare(b.time || '99') || a.name.localeCompare(b.name, 'ko'));
}

/* ---------- 다른 기기 기록 합치기 ---------- */

/** 나중에 바뀐 쪽이 이긴다 (u = 수정 시각) */
export function mergeData(other) {
  let records = 0;
  for (const [name, p] of Object.entries(other.programs || {})) {
    const mine = state.programs[name];
    if (!mine || (p.u || 0) > (mine.u || 0)) state.programs[name] = p;
  }
  for (const [id, m] of Object.entries(other.members || {})) {
    const mine = state.members[id];
    if (!mine || (m.u || 0) > (mine.u || 0)) state.members[id] = m;
  }
  for (const [date, day] of Object.entries(other.records || {})) {
    const mineDay = (state.records[date] ||= {});
    for (const [id, r] of Object.entries(day)) {
      const mine = mineDay[id];
      if (!mine || (r.u || 0) > (mine.u || 0)) {
        if (!r.x && (!mine || mine.x)) records++;
        mineDay[id] = r;
      }
    }
  }
  save();
  return { records };
}

/** 백업에 들어갈 데이터 (PIN 제외) */
export function exportData() {
  const { pin, ...rest } = state;
  return { ...rest, exportedAt: Date.now(), ...(isDemo ? { demo: true } : {}) };
}

export function markExported() {
  state.lastExport = Date.now();
  save();
}
