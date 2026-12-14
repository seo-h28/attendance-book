import { KEYPAD, matchName } from './hangul.js';
import * as store from './store.js';
import { state, WEEKDAYS, dateKey, dateLabel } from './store.js';
import { readFile, parseRoster, findBackup } from './roster.js';
import { buildBook, rosterTemplate, groupTemplate, rosterSheet, download, classDates, sessions, sessionText, genderNumbers, sortByGender } from './book.js';
import { makeDemoData, DEMO_PIN, DEMO_VERSION } from './demo.js';
import { holidayName, HOLIDAYS, HOLIDAYS_UNTIL } from './holidays.js';
import * as merge from './merge.js';

// 코드를 고쳐 배포할 때마다 올린다 (sw.js 의 VERSION 과 같이)
const APP_VERSION = '1.9.0';

/* ---------- 작은 도우미 ---------- */

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}

let toastTimer;
function toast(text, { undo, info } = {}) {
  const t = document.getElementById('toast');
  t.replaceChildren(...[h('span', {}, text), undo && h('button', { onclick: () => { undo(); hideToast(); } }, '취소')].filter(Boolean));
  t.className = 'show' + (info ? ' info' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 4000 : Math.max(2500, String(text).length * 90)); // 긴 안내는 오래
}
function hideToast() {
  document.getElementById('toast').className = '';
}

/** 큰 버튼 대화상자. 누른 버튼의 value를 돌려준다. */
// 버튼 value 함수가 이 값을 돌려주면 창을 닫지 않는다 (입력 확인용)
const KEEP_OPEN = Symbol('keep');

function modal(title, body, buttons = [{ label: '확인', value: true, primary: true }], { wide = false, compact = false } = {}) {
  return new Promise((resolve) => {
    const root = document.getElementById('modal-root');
    const close = (v) => { overlay.remove(); resolve(v); };
    const overlay = h('div', { class: 'overlay', onclick: (e) => e.target === overlay && close(null) },
      h('div', { class: 'modal' + (wide ? ' wide' : '') + (compact ? ' compact' : ''), role: 'dialog', 'aria-modal': 'true' },
        title && h('h2', {}, title),
        typeof body === 'string' ? h('div', { class: 'msg' }, body) : body,
        h('div', { class: 'actions' },
          buttons.map((b) => h('button', {
            class: 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : ''),
            onclick: () => {
              const v = typeof b.value === 'function' ? b.value() : b.value;
              if (v !== KEEP_OPEN) close(v);
            },
          }, b.label)))));
    root.append(overlay);
  });
}
const confirmBox = (title, msg, yes = '예', danger = false) =>
  modal(title, msg, [{ label: '아니요', value: false }, { label: yes, value: true, primary: !danger, danger }]);

/** 숫자 4자리 PIN 입력 */
function askPin(title, hint = '') {
  return new Promise((resolve) => {
    let pin = '';
    const dots = h('div', { class: 'pin-dots' });
    const err = h('div', { class: 'pin-err' }, hint);
    const draw = () => dots.replaceChildren(...[0, 1, 2, 3].map((i) => h('span', { class: i < pin.length ? 'on' : '' })));
    const done = (v) => { overlay.remove(); resolve(v); };
    const press = (k) => {
      if (k === '⌫') pin = pin.slice(0, -1);
      else if (pin.length < 4) pin += k;
      draw();
      if (pin.length === 4) setTimeout(() => done(pin), 120);
    };
    draw();
    const overlay = h('div', { class: 'overlay' },
      h('div', { class: 'modal', style: 'width:min(400px,100%)' },
        h('h2', { style: 'text-align:center' }, title), dots, err,
        h('div', { class: 'pinpad' },
          ['1', '2', '3', '4', '5', '6', '7', '8', '9', '닫기', '0', '⌫'].map((k) =>
            h('button', { onclick: () => (k === '닫기' ? done(null) : press(k)) }, k)))));
    document.getElementById('modal-root').append(overlay);
  });
}

function pickFile(accept = '.xlsx,.csv') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, style: 'display:none' });
    input.addEventListener('change', () => { resolve(input.files[0] || null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

const fmtTime = (ms) => {
  if (!ms) return '없음';
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${store.timeStr(d)}`;
};
const paletteVars = (c, lv = c) => `--pc:${c.c};--pc-ink:${c.ink};--lv:${lv.c};--lv-ink:${lv.ink}`;
/**
 * 수업 색. --pc = 바탕(칸) 색, --lv = 그 반의 색.
 * 묶음 수업은 바탕이 연한 베이지이고, 반 색은 [초급] 표시·카드 윗줄·달력 등에 쓰인다.
 */
const colorVars = (program) => {
  const own = store.colorOf(program);
  return state.programs[program]?.group ? paletteVars(store.GROUP_BG, own) : paletteVars(own);
};
const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}(${WEEKDAYS[store.parseDate(d).getDay()]})`;
/** 빠진 날을 어떻게 했는지: '→ 11/13(금) 보강' / '그냥 쉼' / '조정 필요' */
const adjustText = (a) => (!a ? '정하기 전' : a.type === 'makeup' ? `→ ${md(a.date)} 보강` : '그냥 쉼');
const offShort = (reason) => (reason === '휴강' ? '휴강' : '공휴일');
const offLong = (reason) => (reason === '휴강' ? '휴강' : `휴강 · ${reason}`);
const daysText = (days = []) => store.sortDays(days).map((d) => WEEKDAYS[d]).join('·');

/**
 * 수업 이름표. 묶음이 있으면 '웰빙댄스' + [초급] 처럼 반을 따로 표시한다.
 * plain: 색 바탕 없이 글자만 (이미 색 바탕 위에 놓일 때)
 */
function progLabel(name, { plain = false } = {}) {
  const p = state.programs[name] || {};
  if (!p.group || !p.level) return plain ? name : h('span', { class: 'name-tag' }, name);
  return h('span', { class: 'prog-label' + (plain ? ' plain' : '') },
    plain ? p.group : h('span', { class: 'name-tag' }, p.group),
    h('span', { class: 'lv' }, p.level));
}

/** 달력 칸에 쓰는 짧은 이름: 묶음 수업은 '초)웰빙'처럼 반 첫 글자 + 수업 앞 두 글자 */
function calName(name) {
  const p = state.programs[name] || {};
  if (!p.group || !p.level) return name;
  return `${[...p.level][0]})${[...p.group].slice(0, 2).join('')}`;
}

/** 무지개 색 고르기 동그라미. onPick(i) */
function swatches(selected, onPick, used = new Map()) {
  const wrap = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': '수업 색깔' });
  const draw = (sel) => wrap.replaceChildren(...store.PALETTE.map((c, i) => {
    const owner = i !== sel ? used.get(i) : null; // 다른 수업이 쓰는 색은 고를 수 없다
    return h('button', {
      type: 'button', class: 'swatch' + (owner ? ' taken' : ''), style: `--sw:${c.c};--sw-ink:${c.ink}`,
      title: owner ? `${c.name} · ${owner} 사용 중` : c.name, 'aria-label': owner ? `${c.name}색, ${owner} 사용 중` : `${c.name}색`,
      role: 'radio', 'aria-checked': String(sel === i), disabled: !!owner,
      onclick: () => { draw(i); onPick(i); },
    });
  }));
  draw(selected);
  return wrap;
}

/**
 * 요일 고르기 + 요일별 시간. 바뀔 때마다 onChange({days, times})
 * 새 요일을 고르면 앞서 정한 시간을 그대로 채워 준다.
 */
function scheduleEditor(init, onChange) {
  let days = [...(init.days || [])];
  const times = {};
  for (const d of days) times[d] = store.timeOn(init, d);
  const order = [1, 2, 3, 4, 5, 6, 0];
  const chips = h('div', { class: 'chips' });
  const rows = h('div', { class: 'time-rows' });
  const emit = () => onChange({ days: store.sortDays(days), times: Object.fromEntries(days.map((d) => [d, times[d] || ''])) });
  const timeInputs = (d) => {
    const [s = '', e = ''] = (times[d] || '').split('-');
    const start = h('input', { type: 'time', class: 'input', value: s, 'aria-label': `${WEEKDAYS[d]}요일 시작 시간` });
    const end = h('input', { type: 'time', class: 'input', value: e, 'aria-label': `${WEEKDAYS[d]}요일 끝 시간` });
    const update = () => { times[d] = start.value || end.value ? `${start.value}-${end.value}` : ''; emit(); };
    start.addEventListener('change', update);
    end.addEventListener('change', update);
    return h('div', { class: 'time-row' }, h('b', {}, `${WEEKDAYS[d]}요일`), start, h('span', {}, '~'), end);
  };
  const draw = () => {
    chips.replaceChildren(...order.map((d) => h('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(days.includes(d)),
      onclick: () => {
        if (days.includes(d)) days = days.filter((x) => x !== d);
        else {
          days.push(d);
          times[d] ||= Object.values(times).find(Boolean) || '';
        }
        draw();
        emit();
      },
    }, WEEKDAYS[d])));
    rows.replaceChildren(...store.sortDays(days).map(timeInputs));
    if (!days.length) rows.append(h('p', { class: 'help', style: 'margin:0' }, '수업 요일을 고르면 요일마다 시간을 정할 수 있습니다.'));
  };
  draw();
  return h('div', { class: 'schedule' }, chips, rows);
}

/* ---------- 화면 상태 ---------- */

const ui = {
  view: 'check', // check | pick | calendar | admin
  calMonth: dateKey().slice(0, 7),
  calDay: null,
  program: null,
  query: '',
  mode: 'cho', // cho | num
  padOpen: false, // 검색칸을 눌러야 키패드가 나온다 (처음엔 이름만)
  tab: 'roster',
  unlocked: false,
  gridProgram: null,
  gridMonth: dateKey().slice(0, 7),
  bookProgram: '',
  bookMonth: dateKey().slice(0, 7),
  bookMonths: 0, // 0 = 수업별 이번 분기
  countMonth: dateKey().slice(0, 7),
  groupMonths: 0, // 묶음 출석부 저장 기간: 0 = 이번 분기, 1 = 이번 달
};

const app = document.getElementById('app');
const mount = (...nodes) => app.replaceChildren(...[demoBanner(), nodes].flat(Infinity).filter((n) => n && n.nodeType));

/* ---------- 체험 모드 (?demo) ---------- */

function demoBanner() {
  if (!store.isDemo) return null;
  return h('div', { class: 'demo-banner' },
    h('span', {}, h('b', {}, '체험 모드'), ' · 가상 데이터입니다 · 관리 비밀번호 ', h('b', {}, DEMO_PIN)),
    h('button', { class: 'btn small', onclick: async () => {
      if (!(await confirmBox('가상 데이터 새로 만들기', '지금까지 체험하며 바꾼 내용을 지우고 가상 데이터를 새로 만들까요?', '새로 만들기'))) return;
      store.replaceState(makeDemoData());
      Object.assign(ui, { view: 'check', program: null, query: '', unlocked: false });
      render();
    } }, '가상 데이터 새로 만들기'),
    h('button', { class: 'btn small', onclick: () => { location.href = location.pathname; } }, '체험 끝내기'));
}

let lastScreen = '';
function render() {
  const today = dateKey();
  app.classList.remove('fit');
  app.style.cssText = '';
  // 같은 화면을 다시 그릴 때(요일 선택 등)는 스크롤 위치를 그대로 둔다
  const screen = `${ui.view}|${ui.tab}`;
  if (screen !== lastScreen) window.scrollTo(0, 0);
  lastScreen = screen;
  if (ui.view === 'admin') return renderAdmin();
  if (!store.programNames().length) return renderWelcome();
  if (ui.view === 'calendar') return renderCalendar(today);
  if (!ui.program || !state.programs[ui.program] || state.programs[ui.program].deleted || ui.view === 'pick') return renderPicker(today);
  renderCheck(today);
}

/* ---------- 처음 화면 ---------- */

function renderWelcome() {
  mount(
    h('div', { class: 'picker' },
      h('h1', {}, '출석부'),
      h('p', { class: 'help', style: 'font-size:19px' },
        '아직 명단이 없습니다.', h('br'),
        '[관리] → [명단 엑셀 불러오기]로 신청 명단을 넣어 주세요.', h('br'),
        '웰빙댄스는 [관리] → [수업 관리]의 "웰빙댄스 시작하기"를 보세요.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: openAdmin }, '관리 화면 열기'),
        !store.isDemo && h('button', { class: 'btn', onclick: () => { location.href = location.pathname + '?demo'; } }, '가상 데이터로 체험해 보기')),
      !store.isDemo && h('p', { class: 'help' }, '체험 모드는 실제 데이터와 따로 저장돼요.')));
}

/* ---------- 프로그램 고르기 ---------- */

function renderPicker(today) {
  const wd = new Date().getDay();
  const names = store.programNames();
  // 오늘 수업은 시작 시간 순서로
  const todays = names.filter((n) => state.programs[n].days?.includes(wd) || store.makeupFor(n, today))
    .sort((a, b) => store.timeOn(state.programs[a], wd).localeCompare(store.timeOn(state.programs[b], wd)));
  const others = names.filter((n) => !todays.includes(n));
  const summary = Object.fromEntries(store.daySummary(today).map((s) => [s.name, s]));
  const item = (n, isToday) => {
    const p = state.programs[n];
    const count = store.membersOf(n).length;
    const s = summary[n];
    return h('button', { class: 'item' + (isToday ? ' today' : ''), style: colorVars(n), onclick: () => { ui.program = n; ui.view = 'check'; ui.query = ''; render(); } },
      h('b', {}, progLabel(n, { plain: true })),
      h('span', {}, [isToday ? store.timeOn(p, wd) : store.scheduleText(p), p.teacher ? `${p.teacher} 강사` : '강사 미정', `${count}명`].filter(Boolean).join('  ·  ')),
      isToday && s && h('em', { class: 'item-status' + (s.off ? ' off' : '') }, s.off ? `오늘 ${offLong(s.reason)}` : `오늘 ${s.present} / ${s.total}명 출석`));
  };
  mount(
    h('header', { class: 'top' },
      h('div', { class: 'date', style: 'font-size:20px;color:var(--ink);font-weight:700' }, dateLabel(today)),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn gear', onclick: openCalendar }, '달력'),
      h('button', { class: 'btn gear', onclick: openAdmin }, '관리')),
    h('div', { class: 'picker' },
      h('h1', {}, '어떤 수업의 출석을 받을까요?'),
      todays.length ? [h('h2', {}, '오늘 수업'), h('div', { class: 'list' }, todays.map((n) => item(n, true)))] : null,
      others.length ? [h('h2', {}, todays.length ? '다른 수업' : '수업 목록'), h('div', { class: 'list' }, others.map((n) => item(n, false)))] : null));
}

/* ---------- 달력 ---------- */
// 이름 없이 수업별 인원수만 보여 주므로 비밀번호 없이 열 수 있다.

function openCalendar() {
  ui.calMonth = dateKey().slice(0, 7);
  ui.calDay = dateKey();
  ui.view = 'calendar';
  render();
}

function shiftMonth(delta) {
  const [y, m] = ui.calMonth.split('-').map(Number);
  ui.calMonth = dateKey(new Date(y, m - 1 + delta, 1)).slice(0, 7);
  ui.calDay = null;
  render();
}

/** '11월 수업 8회 중 3번째' */
function sessionLabel(program, date) {
  const { held } = sessions(program, date.slice(0, 7), 1);
  const i = held.indexOf(date);
  return i >= 0 ? `${Number(date.slice(5, 7))}월 수업 ${held.length}회 중 ${i + 1}번째` : '';
}

function renderCalendar(today) {
  const [y, m] = ui.calMonth.split('-').map(Number);
  const startPad = new Date(y, m - 1, 1).getDay();
  const lastDay = new Date(y, m, 0).getDate();
  if (!ui.calDay?.startsWith(ui.calMonth)) ui.calDay = today.startsWith(ui.calMonth) ? today : `${ui.calMonth}-01`;
  const sel = ui.calDay;

  const cells = WEEKDAYS.map((w, i) => h('div', { class: 'cal-wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '') }, w));
  for (let i = 0; i < startPad; i++) cells.push(h('div', { class: 'cal-cell blank' }));
  for (let d = 1; d <= lastDay; d++) {
    const key = `${ui.calMonth}-${String(d).padStart(2, '0')}`;
    const wd = (startPad + d - 1) % 7;
    const done = key <= today;
    const hol = holidayName(key);
    cells.push(h('button', {
      class: 'cal-cell' + (key === today ? ' today' : '') + (key === sel ? ' sel' : '') + (wd === 0 || hol ? ' sun' : wd === 6 ? ' sat' : ''),
      'aria-label': dateLabel(key),
      onclick: () => { ui.calDay = key; render(); },
    },
      h('span', { class: 'cal-d' }, d, hol && h('span', { class: 'cal-hol' }, hol)),
      store.daySummary(key).map((s) => h('span', { class: 'cal-pill' + (s.off ? ' off' : ''), style: colorVars(s.name) },
        h('span', { class: 'nm', title: s.name }, calName(s.name)),
        h('span', { class: 'st' }, s.off ? offShort(s.reason) : s.makeupOf ? '보강' : done ? `${s.present}/${s.total}` : '')))));
  }

  const list = store.daySummary(sel);
  const past = sel <= today;
  const held = list.filter((s) => !s.off);
  const detail = h('section', { class: 'cal-detail' },
    h('h2', {}, dateLabel(sel), sel === today && h('span', { class: 'today-badge' }, '오늘')),
    holidayName(sel) && h('p', { class: 'hol-note' }, `${holidayName(sel)} (공휴일)`),
    past && held.length > 0 && h('p', { class: 'help' }, `수업 ${held.length}개 · 모두 ${held.reduce((a, s) => a + s.present, 0)}명 출석`),
    list.length
      ? list.map((s) => {
        const p = state.programs[s.name];
        const rate = s.total ? Math.round((s.present / s.total) * 100) : 0;
        return h('div', { class: 'cal-item' + (s.off ? ' off' : ''), style: colorVars(s.name) },
          h('div', { class: 'ci-head' },
            h('b', {}, progLabel(s.name, { plain: true })),
            h('span', {}, [store.timeOn(p, store.parseDate(sel).getDay()), p.teacher ? `${p.teacher} 강사` : '강사 미정'].filter(Boolean).join(' · '))),
          s.makeupOf && h('div', { class: 'ci-makeup' }, `${md(s.makeupOf)} 수업의 보강`),
          s.off ? [h('div', { class: 'ci-status' }, offLong(s.reason)), h('div', { class: 'ci-adjust' + (s.adjust ? '' : ' pending') }, adjustText(s.adjust))]
            : past ? [
              h('div', { class: 'ci-status' }, h('strong', {}, s.present), ` / ${s.total}명 출석`, h('small', {}, ` (${rate}%)`)),
              h('div', { class: 'bar', role: 'img', 'aria-label': `출석률 ${rate}%` }, h('span', { style: `width:${rate}%` })),
            ]
            : h('div', { class: 'ci-status muted' }, `수업 예정 · ${s.total}명`),
          !s.off && h('div', { class: 'ci-count' }, sessionLabel(s.name, sel)),
          sel === today && !s.off && h('button', { class: 'btn small', onclick: () => { ui.program = s.name; ui.view = 'check'; ui.query = ''; render(); } }, '출석 받기'));
      })
      : h('p', { class: 'help' }, '이날은 수업이 없습니다.'));

  mount(
    h('header', { class: 'top' },
      h('button', { class: 'btn gear', onclick: () => { ui.view = ui.program ? 'check' : 'pick'; render(); } }, '← 돌아가기'),
      h('div', { class: 'cal-nav' },
        h('button', { class: 'btn small', 'aria-label': '이전 달', onclick: () => shiftMonth(-1) }, '‹'),
        h('b', {}, `${y}년 ${m}월`),
        h('button', { class: 'btn small', 'aria-label': '다음 달', onclick: () => shiftMonth(1) }, '›')),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn gear', onclick: openCalendar }, '오늘로')),
    h('main', { class: 'calendar' },
      h('div', { class: 'cal-grid' }, cells),
      detail));
}

/* ---------- 출석 체크 ---------- */

let resultsEl;
let queryEl;
let countEl;

function renderCheck(today) {
  const p = state.programs[ui.program];
  const members = store.membersOf(ui.program);
  const offWhy = store.offReason(ui.program, today);
  const isOff = !!offWhy;
  const makeupOf = store.makeupFor(ui.program, today);
  const notToday = !makeupOf && !!p.days?.length && !p.days.includes(new Date().getDay());
  const nth = sessionLabel(ui.program, today);

  countEl = h('div', { class: 'count' });
  queryEl = h('div', {
    class: 'querybar' + (ui.padOpen ? ' open' : ''), role: 'button', tabindex: '0', 'aria-expanded': String(ui.padOpen),
    onclick: () => { if (!ui.padOpen) { ui.padOpen = true; render(); } },
  });
  resultsEl = h('div', { class: 'grid' });
  app.classList.add('fit');
  app.style.cssText = colorVars(ui.program);

  mount(
    h('header', { class: 'top' },
      h('button', { class: 'prog-btn', onclick: () => { ui.view = 'pick'; render(); } }, progLabel(ui.program, { plain: true }), h('small', {}, '바꾸기 ▾')),
      h('div', { class: 'date' }, dateLabel(today),
        h('small', { class: 'nth' }, [p.teacher ? `${p.teacher} 강사` : '', nth].filter(Boolean).join(' · '))),
      h('div', { class: 'spacer' }),
      countEl,
      state.device && h('div', { class: 'device' }, state.device),
      h('button', { class: 'btn gear', onclick: openCalendar }, '달력'),
      h('button', { class: 'btn gear', onclick: openAdmin }, '관리')),
    isOff && h('div', { class: 'banner' }, offWhy === '휴강'
      ? '오늘은 휴강일로 등록되어 있습니다.'
      : `오늘은 ${offWhy}(공휴일)이라 휴강으로 표시됩니다. 수업을 했다면 그대로 출석을 받으면 됩니다.`),
    makeupOf && h('div', { class: 'banner info' }, `오늘은 ${md(makeupOf)} 수업의 보강일입니다.`),
    !isOff && notToday && h('div', { class: 'banner' }, `이 수업은 ${daysText(p.days)}요일 수업입니다. 오늘 출석이 맞는지 확인해 주세요.`),
    h('main', { class: 'check' + (ui.padOpen ? '' : ' no-pad') },
      h('section', { class: 'results' },
        queryEl,
        resultsEl,
        h('button', { class: 'btn add-extra', onclick: addExtra }, '+ 명단에 없는 분 출석')),
      ui.padOpen && renderPad()));
  updateResults(today, members);
  guardTaps();
  keepScreenOn();
}

function renderPad() {
  const modeBtn = (mode, label) =>
    h('button', { 'aria-pressed': String(ui.mode === mode), onclick: () => { ui.mode = mode; ui.query = ''; render(); } }, label);
  const type = (k) => { ui.query += k; updateResults(); };
  const keys = ui.mode === 'cho'
    ? KEYPAD.map((k) => h('button', { class: 'key', onclick: () => type(k) }, k))
    : ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].map((k) => h('button', { class: 'key', onclick: () => ui.query.length < 4 && type(k) }, k));
  return h('aside', { class: 'pad' },
    h('div', { class: 'modes' }, modeBtn('cho', '이름 초성'), modeBtn('num', '전화 뒷자리'),
      h('button', { class: 'close', 'aria-label': '키패드 닫기', onclick: () => { ui.padOpen = false; ui.query = ''; render(); } }, '닫기')),
    h('div', { class: 'keys' + (ui.mode === 'num' ? ' num' : '') },
      keys,
      h('button', { class: 'key fn icon', 'aria-label': '한 칸 지우기', onclick: () => { ui.query = [...ui.query].slice(0, -1).join(''); updateResults(); } }, '⌫'),
      h('button', { class: 'key fn', onclick: () => { ui.query = ''; updateResults(); } }, '초기화')));
}

function updateResults(today = dateKey(), members = store.membersOf(ui.program)) {
  const dup = store.duplicateNames(members);
  const q = ui.query;
  const hits = !q ? members
    : ui.mode === 'cho' ? members.filter((m) => matchName(m.name, q))
    : members.filter((m) => m.last4.startsWith(q));
  const present = store.countPresent(today, members);

  countEl.replaceChildren(h('b', {}, present), ` / ${members.length}명 출석`);
  queryEl.replaceChildren(
    q ? h('div', { class: 'q' }, q) : h('div', { class: 'q placeholder' },
      !ui.padOpen ? '🔍 여기를 눌러 이름 찾기' : ui.mode === 'cho' ? '초성을 누르세요 (김미자 → ㄱㅁㅈ)' : '전화번호 뒤 4자리를 누르세요'),
    q && h('div', { class: 'hits' }, `${hits.length}명`),
    q && h('button', { class: 'btn small', 'aria-label': '검색어 지우기', onclick: (e) => { e.stopPropagation(); ui.query = ''; updateResults(); } }, '✕'));

  if (!members.length) {
    resultsEl.replaceChildren(h('div', { class: 'empty', style: 'grid-column:1/-1' }, '이 수업의 명단이 비어 있습니다.'));
    return;
  }
  if (!hits.length) {
    resultsEl.replaceChildren(h('div', { class: 'empty', style: 'grid-column:1/-1' }, '찾는 분이 없습니다.', h('br'), '초성을 다시 확인하거나 [명단에 없는 분 출석]을 눌러 주세요.'));
    return;
  }
  resultsEl.replaceChildren(...hits.map((m) => {
    const rec = store.getRecord(today, m.id);
    const showTail = (dup.has(m.name) || ui.mode === 'num') && m.last4;
    const label = dup.has(m.name) && m.last4 ? `${m.name}(${m.last4})` : m.name;
    return h('button', { class: 'card' + (rec ? ' done' : ''), onclick: () => tapMember(m, label, today) },
      h('div', { class: 'nm' }, m.name),
      h('div', { class: 'sub' },
        showTail && h('span', { class: 'tail' }, `뒷자리 ${m.last4}`),
        showTail && rec && ' ',
        rec ? `${rec.t} 출석` : ''));
  }));
  resultsEl.scrollTop = 0;
}

// 화면이 바뀐 직후의 터치는 무시한다. 두 번 빠르게 누르면
// 바뀐 화면에서 같은 자리에 있던 다른 분이 출석되는 사고를 막는다.
let tapGuardUntil = 0;
const guardTaps = () => (tapGuardUntil = Date.now() + 700);

async function tapMember(m, label, today) {
  if (Date.now() < tapGuardUntil) return;
  if (store.getRecord(today, m.id)) {
    const ok = await confirmBox('출석 취소', `${label} 님의 오늘 출석을 취소할까요?`, '출석 취소', true);
    if (!ok) return;
    store.setAttendance(today, m.id, false);
    toast(`${label} 님 출석 취소됨`, { info: true });
  } else {
    store.setAttendance(today, m.id, true);
    toast(`${label} 님 출석!`, { undo: () => { store.setAttendance(today, m.id, false); updateResults(); } });
  }
  ui.query = '';
  updateResults();
  guardTaps();
}

async function addExtra() {
  const name = h('input', { class: 'input', placeholder: '이름', autocomplete: 'off', style: 'width:100%;font-size:24px' });
  const tail = h('input', { class: 'input', placeholder: '전화번호 뒤 4자리 (모르면 비워 두세요)', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', style: 'width:100%' });
  const body = h('div', { style: 'display:flex;flex-direction:column;gap:12px' },
    h('p', { class: 'help' }, `${ui.program} 명단에 없는 분을 오늘 출석으로 남깁니다.`),
    name, tail);
  setTimeout(() => name.focus(), 50);
  const ok = await modal('명단에 없는 분', body, [{ label: '닫기', value: false }, { label: '출석 기록', value: true, primary: true }]);
  const nm = name.value.trim().replace(/\s+/g, ' ');
  if (!ok || !nm) return;
  const last4 = tail.value.replace(/\D/g, '').slice(-4);
  const m = store.addMember(ui.program, nm, last4.length === 4 ? last4 : '', true);
  store.setAttendance(dateKey(), m.id, true);
  toast(`${m.name} 님 출석!`);
  ui.query = '';
  updateResults();
}

let wakeLock;
async function keepScreenOn() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {}
}

/* ---------- 관리 화면 ---------- */

async function openAdmin() {
  if (!ui.unlocked) {
    if (!state.pin) {
      const a = await askPin('관리 비밀번호 만들기', '담당자만 아는 숫자 4자리를 정해 주세요');
      if (!a) return;
      const b = await askPin('한 번 더 입력', '확인을 위해 같은 숫자를 다시 눌러 주세요');
      if (a !== b) return toast('두 번 입력한 숫자가 달라요. 다시 해 주세요.', { info: true });
      state.pin = a;
      store.save();
    } else {
      let hint = '';
      for (;;) {
        const p = await askPin('관리 비밀번호', hint);
        if (p == null) return;
        if (p === state.pin) break;
        hint = '비밀번호가 맞지 않습니다';
      }
    }
    ui.unlocked = true;
  }
  ui.view = 'admin';
  render();
}

function closeAdmin() {
  ui.unlocked = false;
  ui.view = 'check';
  render();
}

const TABS = [
  ['roster', '수업 관리'],
  ['grid', '출석 현황'],
  ['export', '엑셀 저장'],
  ['settings', '설정'],
];

/** 파일을 받은 뒤 어디에 저장됐는지 알려 준다 */
function saved(what) {
  toast(`${what} 저장 완료 — PC는 '다운로드' 폴더, 태블릿은 '내 파일' → '다운로드'`, { info: true });
}

const DEFAULT_LEVELS = ['초급', '중급', '고급', '종합', '동아리'];

/** 묶음 수업(웰빙댄스) 명단 양식. example 이면 지금 (체험) 명단을 채워서 */
function downloadGroupTemplate(group = '웰빙댄스', { example = false } = {}) {
  const names = store.programNames().filter((n) => state.programs[n].group === group);
  const levels = names.length ? names.map((n) => state.programs[n].level) : DEFAULT_LEVELS;
  let people = [];
  if (example) {
    const byKey = new Map();
    const person = (x) => {
      const k = `${x.name}|${x.last4}`;
      if (!byKey.has(k)) byKey.set(k, { name: x.name, phone: x.last4 ? `010-0000-${x.last4}` : '', gender: x.gender || '', kind: x.kind || '', paid: x.paid || '', cls: {} });
      return byKey.get(k);
    };
    for (const n of names) {
      const lv = state.programs[n].level;
      for (const m of store.membersOf(n)) person(m).cls[lv] = '수강';
      for (const w of state.programs[n].waitlist || []) person(w).cls[lv] = w.order === 999 ? '대기' : `대기${w.order}`;
    }
    people = [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }
  download(groupTemplate(levels, people, { title: group }), `${store.isDemo && example ? '체험_' : ''}${group}_명단${example ? '_예시' : '양식'}.xlsx`);
  saved(example ? `${group} 예시 명단` : `${group} 명단 양식`);
}

/** 명단 양식 고르기: 일반 수업 / 반이 여러 개인 수업 */
async function templateDialog() {
  const choice = await modal('명단 양식 받기', h('div', { class: 'mode-box' },
    h('p', { class: 'help', style: 'margin:0' }, '어떤 양식이 필요하세요?')),
  [
    { label: '닫기', value: null },
    { label: '일반 수업', value: 'plain' },
    { label: '웰빙댄스 (반 여러 개)', value: 'group', primary: true },
  ]);
  if (choice === 'plain') { download(rosterTemplate(), '출석부_명단양식.xlsx'); saved('명단 양식'); }
  if (choice === 'group') downloadGroupTemplate(groupNames()[0] || '웰빙댄스');
}

/** 묶음 수업 이름들 (예: ['웰빙댄스']) */
const groupNames = () => [...new Set(store.programNames().map((n) => state.programs[n].group).filter(Boolean))];

function renderAdmin() {
  const panel = h('div', { class: 'panel' });
  const groups = groupNames();
  if (ui.tab.startsWith('group:') && !groups.includes(ui.tab.slice(6))) ui.tab = 'roster';
  // 수업 관리 다음에 묶음 수업 탭 (웰빙댄스 등)
  const tabs = [TABS[0], ...groups.map((g) => [`group:${g}`, g]), ...TABS.slice(1)];
  mount(
    h('header', { class: 'top' },
      h('div', { class: 'prog-btn' }, '관리'),
      state.device && h('div', { class: 'device' }, state.device),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn primary', onclick: closeAdmin }, '← 출석 체크')),
    h('div', { class: 'admin' },
      h('nav', { class: 'tabs', role: 'tablist' },
        tabs.map(([id, label]) => h('button', { role: 'tab', class: id.startsWith('group:') ? 'group-tab' : '', 'aria-selected': String(ui.tab === id), onclick: () => { ui.tab = id; render(); } }, label))),
      panel));
  if (ui.tab.startsWith('group:')) return tabGroup(panel, ui.tab.slice(6));
  ({ roster: tabRoster, grid: tabGrid, export: tabExport, settings: tabSettings })[ui.tab](panel);
}

/* 파일 불러오기: 이 앱이 저장한 출석부면 합치기, 아니면 명단 */
async function importFile() {
  const file = await pickFile();
  if (!file) return;
  let sheets;
  try {
    sheets = await readFile(file);
  } catch (e) {
    return modal('파일을 읽지 못했습니다', e.message || String(e));
  }
  let backup = null;
  try { backup = findBackup(sheets); } catch {}
  if (backup) return mergeBackup(backup, file.name);

  let { roster, notes, waitlists, wide, newbies } = parseRoster(sheets);
  let prefixName = '';
  const groupInfo = {}; // 수업 → { group, level, order }
  if (wide) {
    // '한 사람 한 줄' 양식: 반 이름(초급, 중급…) 앞에 붙일 수업 이름을 한 번 묻는다
    const guess = file.name.replace(/\.[^.]+$/, '').split(/[_\s]/)[0] || '';
    const input = h('input', { class: 'input', value: guess, placeholder: '예: 웰빙댄스', style: 'width:100%;font-size:20px' });
    const classes = Object.keys(roster).concat(Object.keys(waitlists).filter((c) => !(c in roster)));
    // 반마다 다른 수업이 안 쓰는 색을 무지개 순서로 (아래 nextColor 와 같은 순서)
    const previewUsed = new Set(store.programNames().map((n) => state.programs[n].color));
    const sample = h('div', { class: 'level-preview', style: paletteVars(store.GROUP_BG) },
      classes.map((c) => {
        const i = store.PALETTE.findIndex((_, k) => !previewUsed.has(k));
        previewUsed.add(i);
        const col = store.PALETTE[i >= 0 ? i : 0];
        return h('span', { class: 'lv', style: `--lv:${col.c};--lv-ink:${col.ink}` }, c);
      }));
    const prefix = await modal('수업 이름 정하기', h('div', { class: 'form' },
      h('p', { class: 'msg' }, `반 ${classes.length}개를 찾았어요: ${classes.join(', ')}`),
      h('label', { class: 'field' }, '수업 이름', input),
      h('div', { class: 'field' }, '반 표시 색 (나중에 반마다 [설정]에서 바꿀 수 있어요)', sample)),
    [{ label: '취소', value: null }, { label: '다음', primary: true, value: () => input.value.trim() }]);
    if (prefix == null) return;
    prefixName = prefix;
    const rename = (obj) => Object.fromEntries(Object.entries(obj).map(([k, v]) => [prefix ? `${prefix} ${k}` : k, v]));
    if (prefix) classes.forEach((c, i) => (groupInfo[`${prefix} ${c}`] = { group: prefix, level: c, order: i }));
    roster = rename(roster);
    waitlists = rename(waitlists);
  }
  const programs = Object.keys(roster);
  if (!programs.length) return modal('명단을 찾지 못했습니다', '엑셀 첫 부분에 "이름"과 "전화번호" 제목 칸이 있는지 확인해 주세요.\n[빈 명단 양식 받기]로 받은 양식을 쓰면 가장 확실합니다.' + (notes.length ? '\n\n' + notes.join('\n') : ''));

  // 신규 회원은 초급반만: 다른 반에 적힌 분은 (기본으로) 그 반에서 뺀다
  const newbieCb = h('input', { type: 'checkbox', checked: true, style: 'width:22px;height:22px' });
  const newbieCheck = newbies?.length > 0 && h('div', { class: 'notes', style: 'background:#fdecea;color:#9c0006' },
    h('b', {}, `신규인데 ${newbies[0].entry} 말고 다른 반에 적힌 분 ${newbies.length}명`),
    h('div', { style: 'margin:4px 0' }, newbies.slice(0, 12).map((x) => `${x.name}(${x.cls} ${x.status})`).join(', ') + (newbies.length > 12 ? ' …' : '')),
    h('label', { class: 'check-line', style: 'font-size:16px' }, newbieCb, `신규 회원은 ${newbies[0].entry}반에만 넣기 (위 분들은 그 반에서 뺌)`));
  const checks = {};
  const colors = {};
  // 새 수업에는 아직 안 쓴 색을 무지개 순서로 미리 골라 둔다 (바꿀 수 있음)
  const used = new Set(store.programNames().map((n) => state.programs[n].color));
  const nextColor = () => {
    const i = store.PALETTE.findIndex((_, k) => !used.has(k));
    const c = i >= 0 ? i : used.size % store.PALETTE.length;
    used.add(c);
    return c;
  };
  const quarters = {}; // 새 수업의 분기 시작 달
  const joined = {}; // 이번 파일로 새로 들어오는 분의 등록 달
  let mode = 'add';
  const modeBox = h('div', { class: 'mode-box' },
    [['add', '새로 온 분만 추가 (추천)', '이미 있는 분은 그대로 둡니다.'],
      ['replace', '이 파일로 명단 바꾸기', '파일에 없는 분은 명단에서 빠집니다.']]
      .map(([v, title, desc]) => h('label', { class: 'mode-opt' },
        h('input', { type: 'radio', name: 'import-mode', value: v, checked: v === mode, onchange: () => (mode = v) }),
        h('span', {}, h('b', {}, title), h('small', {}, desc)))));

  // 분기 3개월 중 몇 월 등록분인지 고르는 칸
  const joinSelect = (p, start) => {
    const months = [0, 1, 2].map((k) => store.addMonths(start, k));
    const now = store.thisMonth();
    joined[p] = months.includes(now) ? now : now < months[0] ? months[0] : months[2];
    return h('select', { class: 'input', onchange: (e) => (joined[p] = e.target.value) },
      months.map((m, k) => h('option', { value: m, selected: m === joined[p] }, `${store.monthLabel(m)} 등록 (${k + 1}개월차)`)));
  };

  const body = h('div', {},
    h('p', { class: 'help' }, `'${file.name}'`),
    modeBox,
    h('div', { style: 'display:flex;flex-direction:column;gap:8px;margin:12px 0' },
      programs.map((p) => {
        const exists = state.programs[p] && !state.programs[p].deleted;
        const current = exists ? store.membersOf(p) : [];
        const have = new Set(current.map((m) => m.id));
        const fresh = roster[p].filter((x) => !have.has(store.memberId(p, x.name, x.last4))).length;
        const cb = h('input', { type: 'checkbox', checked: true, style: 'width:24px;height:24px' });
        checks[p] = cb;
        // 묶음 수업의 반은 무지개 순서(빨·주·노·초·파…), 그 밖의 새 수업은 아직 안 쓴 색
        if (!exists) colors[p] = nextColor(); // 다른 수업과 겹치지 않는 색 (웰빙댄스 반도 각각)
        const q = exists ? store.quarterOf(p) : null;
        const joinWrap = h('span', {}, joinSelect(p, exists ? q.start : store.thisMonth()));
        if (!exists) quarters[p] = store.thisMonth();
        const men = roster[p].filter((x) => x.gender === '남').length;
        const women = roster[p].filter((x) => x.gender === '여').length;
        const waits = waitlists[p]?.length || 0;
        return h('div', { class: 'import-row' },
          h('label', { style: 'display:flex;gap:12px;align-items:center;font-size:19px;flex-wrap:wrap' },
            cb, h('b', {}, p),
            h('span', { class: 'help', style: 'margin:0' }, (exists
              ? `새로 ${fresh}명 (지금 ${current.length}명)`
              : `${roster[p].length}명 · 새 수업`)
              + (men + women ? ` · 남 ${men} · 여 ${women}` : '') + (waits ? ` · 대기 ${waits}명` : ''))),
          h('div', { class: 'row', style: 'margin:4px 0 0 36px' },
            exists
              ? h('span', { class: 'help', style: 'margin:0' }, `분기 ${q.label}`)
              : h('label', { class: 'help', style: 'margin:0;display:flex;gap:6px;align-items:center' }, '분기 시작',
                h('input', { type: 'month', class: 'input', value: quarters[p], onchange: (e) => {
                  if (!e.target.value) return;
                  quarters[p] = e.target.value;
                  joinWrap.replaceChildren(joinSelect(p, quarters[p]));
                } })),
            joinWrap),
          exists && q.over && h('p', { class: 'notes', style: 'margin:6px 0 0 36px' }, `분기(${q.label})가 끝났어요. 새 분기 명단이면 먼저 [설정] → [분기 완료]를 눌러 주세요.`),
          !exists && !groupInfo[p] && h('div', { class: 'row', style: 'margin:4px 0 0 36px' },
            h('span', { class: 'help', style: 'margin:0' }, '색깔'),
            swatches(colors[p], (i) => { used.delete(colors[p]); colors[p] = i; used.add(i); }, store.usedColors())));
      })),
    notes.length > 0 && h('div', { class: 'notes' }, notes.map((n) => h('div', {}, '• ' + n))),
    newbieCheck,
    h('p', { class: 'help' }, wide ? '이름, 전화 뒷 4자리, 성별·구분·납부만 저장합니다.' : '이름과 전화 뒷 4자리만 저장합니다.'));
  const ok = await modal('명단 불러오기', body, [{ label: '취소', value: false }, { label: '명단 적용', value: true, primary: true }]);
  if (!ok) return;
  if (newbies?.length && newbieCb.checked) {
    const full = (cls) => (prefixName ? `${prefixName} ${cls}` : cls);
    for (const x of newbies) {
      const p = full(x.cls);
      const same = (y) => y.name === x.name && y.last4 === x.last4;
      if (roster[p]) roster[p] = roster[p].filter((y) => !same(y));
      if (waitlists[p]) waitlists[p] = waitlists[p].filter((y) => !same(y));
    }
  }
  const chosen = Object.fromEntries(programs.filter((p) => checks[p].checked).map((p) => [p, roster[p]]));
  if (!Object.keys(chosen).length) return;
  for (const p of Object.keys(chosen)) if (p in colors) store.ensureProgram(p, { color: colors[p], quarter: quarters[p], ...groupInfo[p] });
  // 이미 있던 수업도 묶음 정보는 맞춰 둔다
  for (const p of Object.keys(chosen)) if (groupInfo[p] && !(p in colors)) store.updateProgram(p, groupInfo[p]);
  const r = store.applyRoster(chosen, { mode, joined, waitlists });
  toast(`새로 ${r.added}명 추가했어요` + (r.removed ? ` (빠짐 ${r.removed}명)` : ''), { info: true });
  render();
}

async function mergeBackup(data, filename) {
  if (!!data.demo !== store.isDemo) {
    return modal('합칠 수 없는 파일', data.demo
      ? `'${filename}'은 체험 모드에서 저장한 가상 데이터 파일입니다. 실제 출석부에는 합칠 수 없습니다.`
      : `'${filename}'은 실제 출석 기록 파일입니다. 체험 모드에는 합칠 수 없습니다.`);
  }
  const ok = await confirmBox('다른 기기 기록 합치기',
    `'${filename}'은 출석부 앱이 저장한 파일입니다.\n이 파일의 명단과 출석 기록을 이 기기에 합칠까요?\n(같은 칸은 더 나중에 수정된 쪽으로 맞춰집니다)`, '합치기');
  if (!ok) return;
  const r = store.mergeData(data);
  await modal('합치기 완료', `새로 들어온 출석 기록: ${r.records}건${data.device ? `\n(보낸 기기: ${data.device})` : ''}`);
  render();
}

function tabRoster(panel) {
  const names = store.programNames();
  panel.append(
    h('div', { class: 'action-bar' },
      h('button', { class: 'btn primary', onclick: importFile }, '명단 엑셀 불러오기'),
      h('button', { class: 'btn', onclick: addProgramDialog }, '+ 수업 추가'),
      h('button', { class: 'btn ghost', onclick: templateDialog }, '명단 양식 받기')),
    h('p', { class: 'help', style: 'margin:-4px 0 0' }, '신청 명단 엑셀에 "이름·전화번호·프로그램명" 칸이 있으면 수업별로 자동으로 나뉩니다.'));
  // 웰빙댄스(반 여러 개) 명단을 아직 안 넣었으면, 어디서 시작하는지 알려 준다
  if (!groupNames().length) {
    panel.append(h('div', { class: 'box group-start', style: paletteVars(store.GROUP_BG) },
      h('h3', {}, '웰빙댄스 (반 여러 개) 시작하기'),
      h('ol', { class: 'help', style: 'padding-left:22px;line-height:1.9;margin:6px 0' },
        h('li', {}, h('b', {}, '[웰빙댄스 양식 받기]'), '로 엑셀 양식을 받아요 (PC는 다운로드 폴더, 태블릿은 내 파일 → 다운로드)'),
        h('li', {}, '양식에 이름·연락처·성별을 적고, 반 칸(초급~동아리)에 수강·대기·취소를 골라요'),
        h('li', {}, h('b', {}, '[명단 엑셀 불러오기]'), '로 그 파일을 넣으면 위쪽 탭 줄에 ', h('b', {}, '[웰빙댄스]'), ' 탭이 생겨요')),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => downloadGroupTemplate('웰빙댄스') }, '웰빙댄스 양식 받기'),
        h('button', { class: 'btn primary', onclick: importFile }, '명단 엑셀 불러오기'))));
  }
  if (!names.length) return;

  // 보강 여부를 아직 정하지 않은 날: 여기서 바로 정한다
  const pending = names.flatMap((n) => store.pendingAdjust(n).map((d) => [n, d]));
  if (pending.length) {
    panel.append(h('div', { class: 'adjust-box' },
      h('b', {}, `⚠ 빠진 수업 ${pending.length}건, 보강할지 정해 주세요`),
      h('div', { class: 'chips', style: 'margin-top:8px' },
        pending.map(([n, d]) => h('button', { class: 'btn small', style: colorVars(n), onclick: () => adjustDialog(n, d).then((r) => r && render()) },
          h('span', { class: 'dot' }), `${n} ${md(d)}`)))));
  }

  panel.append(h('div', { class: 'card-grid' },
    groupNames().map(groupCard),
    names.filter((n) => !state.programs[n].group).map(programCard)));
}

/** 묶음 수업(웰빙댄스) 카드 하나: 누르면 그 묶음 관리 탭으로 */
function groupCard(group) {
  const names = store.programNames().filter((n) => state.programs[n].group === group);
  const all = names.flatMap((n) => store.membersOf(n));
  const people = new Set(all.map((m) => `${m.name}|${m.last4}`)).size;
  const pending = names.reduce((a, n) => a + store.pendingAdjust(n).length, 0);
  return h('div', { class: 'prog-card group-card', style: paletteVars(store.GROUP_BG, store.colorOf(names[0])) },
    h('div', { class: 'pc-head' },
      h('b', { class: 'name-tag' }, group),
      h('span', { class: 'pc-count' }, h('b', {}, people), '명')),
    h('div', { class: 'chips' }, names.map((n) => h('span', { style: colorVars(n) }, progLabel(n, { plain: true }).lastChild))),
    h('p', { class: 'help', style: 'margin:0' }, `반 ${names.length}개 · 반별 합계 ${all.length}명 (여러 반 듣는 분 포함)`),
    pending > 0 && h('p', { class: 'warn-text', style: 'margin:0' }, `⚠ 보강 여부 정할 날 ${pending}건`),
    h('div', { class: 'pc-actions', style: 'grid-template-columns:1fr' },
      h('button', { class: 'btn primary', onclick: () => { ui.tab = `group:${group}`; render(); } }, `${group} 관리 →`)));
}

/** 묶음 수업 관리 탭: 반별 한눈에 보기, 출석부 엑셀 한 번에 */
function tabGroup(panel, group) {
  const names = store.programNames().filter((n) => state.programs[n].group === group);
  const all = names.flatMap((n) => store.membersOf(n));
  const people = new Set(all.map((m) => `${m.name}|${m.last4}`)).size;
  const month = store.thisMonth();
  const save = () => {
    const quarterMode = ui.groupMonths === 0;
    const blob = quarterMode ? buildBook(names, 'quarter') : buildBook(names, month, 1);
    const now = new Date();
    const stamp = `${dateKey(now).replace(/-/g, '')}-${store.timeStr(now).replace(':', '')}`;
    const period = quarterMode ? '이번분기' : `${month.slice(0, 4)}년${Number(month.slice(5))}월`;
    download(blob, `${store.isDemo ? '체험_' : ''}출석부_${group}_${period}_${stamp}.xlsx`);
    store.markExported();
    saved(`${group} 출석부(반 ${names.length}개)`);
  };
  const rows = names.map((n) => {
    const p = state.programs[n];
    const ms = store.membersOf(n);
    const s = p.days?.length ? sessions(n, month, 1) : null;
    const pending = store.pendingAdjust(n).length;
    const waits = p.waitlist || [];
    return h('tr', { style: colorVars(n) },
      h('td', { class: 'lvcell' }, h('span', { class: 'lv' }, p.level)),
      h('td', { class: 'left' }, store.scheduleText(p) || h('span', { class: 'warn-text' }, '요일 미정')),
      h('td', {}, p.teacher || h('span', { class: 'muted' }, '미정')),
      h('td', {}, ms.filter((m) => m.gender === '남').length),
      h('td', {}, ms.filter((m) => m.gender === '여').length),
      h('td', {}, waits.length ? `${waits.filter((w) => w.gender === '남').length} / ${waits.filter((w) => w.gender === '여').length}` : ''),
      h('td', { class: ms.some((m) => m.paid === '미납') ? 'warn-text' : '' }, ms.filter((m) => m.paid === '미납').length || ''),
      h('td', {}, s ? `${s.held.length}회` : '', pending ? h('span', { class: 'warn-text' }, ` ⚠${pending}`) : ''),
      h('td', { class: 'acts' },
        h('button', { class: 'btn small', onclick: () => memberDialog(n) }, '명단'),
        h('button', { class: 'btn small', onclick: () => offAdjustDialog(n) }, '휴강·보강'),
        h('button', { class: 'btn small', onclick: () => programSettingsDialog(n) }, '설정')));
  });
  panel.append(
    h('div', { class: 'group-head', style: paletteVars(store.GROUP_BG) },
      h('h2', {}, group),
      h('span', {}, `반 ${names.length}개 · 수강생 ${people}명 · 반별 합계 ${all.length}명`)),
    h('div', { class: 'box' },
      h('h3', {}, `출석부 엑셀 한 번에 저장`),
      h('p', {}, `${names.map((n) => state.programs[n].level).join(' · ')} — 반마다 시트 하나씩, 파일 하나로 저장돼요.`),
      h('div', { class: 'row' },
        h('select', { class: 'input', onchange: (e) => (ui.groupMonths = Number(e.target.value)) },
          h('option', { value: '0', selected: ui.groupMonths === 0 }, '이번 분기'),
          h('option', { value: '1', selected: ui.groupMonths === 1 }, `이번 달 (${Number(month.slice(5))}월)`)),
        h('button', { class: 'btn primary', onclick: save }, `${group} 출석부 저장 (반 ${names.length}개)`),
        h('button', { class: 'btn', onclick: importFile }, '명단 엑셀 다시 불러오기'))),
    h('div', { class: 'box' },
      h('h3', {}, `${group} 명단 양식`),
      h('p', {}, '명단을 적는 엑셀 양식이에요. 반 칸에 수강·대기·취소를 고르면 반별 인원이 자동으로 계산돼요.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: () => downloadGroupTemplate(group) }, '빈 양식 받기'),
        store.isDemo && h('button', { class: 'btn', onclick: () => downloadGroupTemplate(group, { example: true }) }, '예시 명단 받기 (가짜 이름)'))),
    h('div', { class: 'sheet-wrap', style: 'max-height:none' },
      h('table', { class: 'sheet group-table' },
        h('thead', {}, h('tr', {}, ['반', '요일·시간', '강사', '남', '여', '대기 남/여', '미납', `${Number(month.slice(5))}월 수업`, ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows))),
    h('p', { class: 'help' }, '반마다 [명단]·[휴강·보강]·[설정]은 이 표에서 바로 열 수 있어요. 반 표시 색은 [설정]에서 바꿔요.'),
    waitlistTable(names));
}

/** 묶음 수업 대기자 표: 반마다 남·여 대기 순번 */
function waitlistTable(names) {
  const total = names.reduce((a, n) => a + (state.programs[n].waitlist?.length || 0), 0);
  const cell = (list) => list.length
    ? h('div', { class: 'wait-list' }, list.map((w) => h('span', { class: 'wait-item' },
      h('b', {}, w.order === 999 ? '-' : w.order), w.name, w.kind === '신규' ? h('small', {}, '신규') : null)))
    : h('span', { class: 'muted' }, '없음');
  return h('div', { class: 'box' },
    h('h3', {}, `대기자 명단 (${total}명)`),
    h('p', { class: 'help', style: 'margin-top:0' }, '빈자리가 생기면 같은 반·같은 성별에서 순번이 빠른 분부터 연락해요. 명단 엑셀을 다시 불러오면 바뀌어요.'),
    h('div', { class: 'sheet-wrap', style: 'max-height:none' },
      h('table', { class: 'sheet wait-table' },
        h('thead', {}, h('tr', {}, ['반', '남 대기', '여 대기'].map((t) => h('th', {}, t)))),
        h('tbody', {}, names.map((n) => {
          const list = state.programs[n].waitlist || [];
          return h('tr', { style: colorVars(n) },
            h('td', { class: 'lvcell' }, h('span', { class: 'lv' }, state.programs[n].level), h('small', { class: 'muted', style: 'display:block' }, `${list.length}명`)),
            h('td', {}, cell(list.filter((w) => w.gender === '남'))),
            h('td', {}, cell(list.filter((w) => w.gender !== '남'))));
        })))));
}

/** 수업 한 개 요약 카드: 꼭 필요한 정보만, 자세한 건 버튼으로 */
function programCard(name) {
  const p = state.programs[name];
  const members = store.membersOf(name);
  const q = store.quarterOf(name);
  const month = store.thisMonth();
  const s = p.days?.length ? sessions(name, month, 1) : null;
  const pending = store.pendingAdjust(name).length;
  return h('div', { class: 'prog-card', style: colorVars(name) },
    h('div', { class: 'pc-head' },
      h('b', {}, progLabel(name)),
      h('span', { class: 'pc-count' }, h('b', {}, members.length), '명')),
    genderLine(name, members),
    h('dl', { class: 'pc-info' },
      h('dt', {}, '요일'), h('dd', {}, store.scheduleText(p) || h('span', { class: 'warn-text' }, '요일을 정해 주세요')),
      h('dt', {}, '강사'), h('dd', {}, p.teacher || h('span', { class: 'warn-text' }, '[설정]에서 넣어 주세요')),
      h('dt', {}, '분기'), h('dd', {}, q.label, ' ',
        h('span', { class: q.over ? 'warn-text' : 'muted' }, q.index >= 0 ? `(${q.index + 1}개월차)` : q.over ? '(끝남 · 분기 완료 필요)' : '(시작 전)')),
      s && [h('dt', {}, `${store.monthLabel(month)} 수업`), h('dd', {}, `${s.held.length}회`,
        s.offCount || s.makeups.length ? h('span', { class: 'muted' }, ` (휴강 ${s.offCount}${s.makeups.length ? ` · 보강 ${s.makeups.length}` : ''})`) : null)]),
    pending > 0 && h('p', { class: 'warn-text', style: 'margin:0' }, `⚠ 보강 여부 정할 날 ${pending}건`),
    h('div', { class: 'pc-actions' },
      h('button', { class: 'btn small', onclick: () => memberDialog(name) }, '명단'),
      h('button', { class: 'btn small', onclick: () => offAdjustDialog(name) }, '휴강·보강'),
      h('button', { class: 'btn small', onclick: () => programSettingsDialog(name) }, '설정')));
}

/** '남 40 · 여 38 · 대기 12 · 미납 3' (성별 정보가 있는 수업만) */
function genderLine(name, members) {
  const men = members.filter((m) => m.gender === '남').length;
  const women = members.filter((m) => m.gender === '여').length;
  const wait = state.programs[name].waitlist?.length || 0;
  const unpaid = members.filter((m) => m.paid === '미납').length;
  if (!men && !women && !wait) return null;
  return h('div', { class: 'pc-gender' },
    h('span', {}, '남 ', h('b', {}, men)), h('span', {}, '여 ', h('b', {}, women)),
    wait > 0 && h('span', {}, '대기 ', h('b', {}, wait)),
    unpaid > 0 && h('span', { class: 'warn-text' }, `미납 ${unpaid}`));
}

/** 수업 설정: 색깔, 요일·시간, 강사, 분기, 공휴일, 삭제 (바로 저장) */
async function programSettingsDialog(name) {
  const p = state.programs[name];
  const body = h('div', { class: 'form' });
  const draw = () => {
    const q = store.quarterOf(name);
    const { counts, total } = store.registrationCounts(name);
    body.replaceChildren(
      h('div', { class: 'field' }, p.group ? `${p.level} 표시 색` : '색깔',
        swatches(p.color ?? 0, (i) => { store.updateProgram(name, { color: i }); draw(); }, store.usedColors(name)),
        p.group && h('div', { style: 'margin-top:6px' }, progLabel(name))),
      h('div', { class: 'field' }, '요일과 시간', scheduleEditor(p, (s) => store.updateProgram(name, { ...s, time: '' }))),
      h('label', { class: 'field' }, '강사',
        h('input', { class: 'input', value: p.teacher || '', placeholder: '강사 이름', onchange: (e) => store.updateProgram(name, { teacher: e.target.value.trim() }) })),
      h('div', { class: 'field' }, '분기',
        h('div', { class: 'row', style: 'margin:0' },
          h('b', { style: 'font-size:18px' }, q.label),
          h('label', { class: 'help', style: 'margin:0;display:flex;gap:6px;align-items:center' }, '시작 달',
            h('input', { type: 'month', class: 'input', value: q.start, onchange: (e) => { if (e.target.value) { store.updateProgram(name, { quarter: e.target.value }); draw(); } } }))),
        h('div', { class: 'reg-counts', style: 'margin-top:6px' },
          counts.map((c, k) => h('span', {}, `${k + 1}개월차(${store.monthLabel(c.month)}) `, h('b', {}, c.count), '명')),
          h('span', { class: 'reg-total' }, '총 ', h('b', {}, total), '명')),
        h('div', { class: 'row' },
          h('button', { class: 'btn small', onclick: async () => { overlayClose(); await completeQuarterDialog(name); } }, '분기 완료 (다음 분기 시작)'))),
      state.holidaysOff && h('label', { class: 'check-line' },
        h('input', { type: 'checkbox', checked: !!p.holidayClass, onchange: (e) => store.updateProgram(name, { holidayClass: e.target.checked }) }),
        '공휴일에도 이 수업을 함'),
      h('div', { class: 'danger-zone' },
        h('button', { class: 'btn small danger', onclick: async () => {
          if (await confirmBox('수업 삭제', `'${name}' 수업을 지울까요?\n지난 출석 기록은 남습니다.`, '삭제', true)) {
            store.deleteProgram(name);
            overlayClose();
          }
        } }, '이 수업 삭제')));
  };
  draw();
  let overlayClose = () => {};
  const done = modal(`${name} 설정`, body, [{ label: '닫기', value: true, primary: true }]);
  // 이 창을 코드에서 닫을 수 있게 (분기 완료·삭제 시)
  const overlay = document.getElementById('modal-root').lastElementChild;
  overlayClose = () => overlay.querySelector('.actions .btn.primary')?.click();
  await done;
  render();
}

/** 휴강·보강: 휴강일 고르기, 달별 수업 횟수, 보강 정하기 */
async function offAdjustDialog(name) {
  const p = state.programs[name];
  const body = h('div', { style: colorVars(name) });
  const draw = () => {
    const months = [0, 1, 2].map((k) => store.addMonths(store.thisMonth(), k));
    const pending = store.pendingAdjust(name);
    const q = store.quarterOf(name);
    const decided = Object.entries(p.adjust || {}).filter(([d]) => d >= `${q.start}-01`).sort(([a], [b]) => a.localeCompare(b));
    const upcomingOff = (p.off || []).filter((d) => d >= dateKey());
    const reopen = (fn) => async () => { await fn(); draw(); };
    body.replaceChildren(
      h('div', { class: 'row', style: 'margin:0' },
        h('button', { class: 'btn primary', onclick: reopen(() => offDaysDialog(name, { quiet: true })) }, '달력에서 휴강일 고르기')),
      h('p', { class: 'help' }, upcomingOff.length ? `다가오는 휴강: ${upcomingOff.map(md).join(', ')}` : '다가오는 휴강일이 없습니다. 공휴일은 자동으로 쉽니다.'),
      p.days?.length
        ? h('div', { class: 'sess-list box-soft' }, months.map((m) => h('div', {}, h('b', {}, store.monthLabel(m)), ' ', sessionText(sessions(name, m, 1)))))
        : h('p', { class: 'warn-text' }, '[설정]에서 수업 요일을 먼저 정해 주세요.'),
      pending.length > 0 && h('div', { class: 'adjust-box' },
        h('b', {}, '보강할지 정할 날'),
        h('div', { class: 'chips', style: 'margin-top:8px' },
          pending.map((d) => h('button', { class: 'btn small', onclick: reopen(() => adjustDialog(name, d)) },
            `${md(d)} ${store.offReason(name, d) === '휴강' ? '휴강' : store.offReason(name, d)}`)))),
      decided.length > 0 && h('div', { style: 'margin-top:12px' },
        h('b', {}, '정한 날'), h('span', { class: 'help' }, ' (눌러서 바꾸기)'),
        h('div', { class: 'chips', style: 'margin-top:6px' },
          decided.map(([d, a]) => h('button', { class: 'chip', onclick: reopen(() => adjustDialog(name, d)) }, `${md(d)} ${adjustText(a)}`)))));
  };
  draw();
  await modal(`${name} 휴강·보강`, body, [{ label: '닫기', value: true, primary: true }]);
  render();
}

/** 수업 직접 추가: 이름, 색깔, 요일별 시간, 강사 */
async function addProgramDialog() {
  let color = store.freeColor();
  let schedule = { days: [], times: {} };
  const nameInput = h('input', { class: 'input', placeholder: '예: 노래교실 수요반', maxlength: '30', style: 'width:100%' });
  const teacherInput = h('input', { class: 'input', placeholder: '강사 이름 (선택)', maxlength: '20' });
  const err = h('div', { class: 'pin-err', style: 'text-align:left' });
  const preview = h('div', { class: 'color-preview' });
  const drawPreview = () => {
    preview.style.cssText = paletteVars(store.PALETTE[color]);
    preview.textContent = nameInput.value.trim() || '수업 이름';
  };
  nameInput.addEventListener('input', drawPreview);
  drawPreview();
  const body = h('div', { class: 'form' },
    h('label', { class: 'field' }, '수업 이름', nameInput),
    h('div', { class: 'field' }, '수업 색깔', swatches(color, (i) => { color = i; drawPreview(); }, store.usedColors()), preview),
    h('div', { class: 'field' }, '수업 요일과 시간', scheduleEditor(schedule, (s) => (schedule = s))),
    h('label', { class: 'field' }, '강사', teacherInput),
    h('p', { class: 'help' }, '명단은 추가한 뒤 [명단]에서 넣거나 엑셀로 불러오세요.'),
    err);
  setTimeout(() => nameInput.focus(), 50);
  const ok = await modal('수업 추가', body, [
    { label: '취소', value: false },
    { label: '수업 추가', primary: true, value: () => {
      const name = nameInput.value.trim().replace(/\s+/g, ' ');
      if (!name) { err.textContent = '수업 이름을 적어 주세요.'; return KEEP_OPEN; }
      if (store.programNames().includes(name)) { err.textContent = '같은 이름의 수업이 이미 있습니다.'; return KEEP_OPEN; }
      store.addProgram(name, { color, ...schedule, teacher: teacherInput.value.trim() });
      return name;
    } },
  ]);
  if (ok) { toast(`'${ok}' 수업을 추가했습니다`, { info: true }); render(); }
}

async function completeQuarterDialog(name) {
  const q = store.quarterOf(name);
  const { total } = store.registrationCounts(name);
  const next = store.addMonths(q.start, 3);
  const body = h('div', {},
    h('p', { class: 'msg' }, `${name} 분기(${q.label})를 마칠까요?`),
    h('ul', { class: 'help', style: 'padding-left:20px;line-height:1.8' },
      h('li', {}, `명단 ${total}명이 비워지고 ${store.monthLabel(next)}부터 새 분기가 시작돼요.`),
      h('li', {}, '출석 기록은 그대로 남아요.')),
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: () => {
        download(buildBook([name], q.start, 3), `${store.isDemo ? '체험_' : ''}출석부_${name}_${q.start.replace('-', '년')}월부터3개월.xlsx`);
        store.markExported();
        toast('이번 분기 출석부를 저장했습니다', { info: true });
      } }, '이번 분기 출석부 먼저 저장')));
  const ok = await modal('분기 완료', body, [{ label: '취소', value: false }, { label: '분기 완료', value: true, danger: true }]);
  if (!ok) return;
  const r = store.completeQuarter(name);
  toast(`${name}: 다음 분기(${store.monthLabel(r.next)}부터)를 시작했습니다`, { info: true });
  render();
}

/**
 * 빠진 수업 하나를 어떻게 할지 묻는다: 보강일 잡기 / 횟수에서 빼기 / 나중에 정하기
 * @returns {Promise<boolean>} 저장했으면 true
 */
async function adjustDialog(name, date, { step = '' } = {}) {
  const p = state.programs[name];
  const reason = store.offReason(name, date) || '휴강';
  const cur = store.adjustOf(name, date);
  let choice = cur?.type || 'makeup';
  const month = date.slice(0, 7);
  const now = sessions(name, month, 1);
  const err = h('div', { class: 'pin-err', style: 'text-align:left' });
  const dateInput = h('input', { type: 'date', class: 'input', value: cur?.type === 'makeup' ? cur.date : '', 'aria-label': '보강 날짜' });
  const preview = h('p', { class: 'help', style: 'margin:4px 0 0' });
  // 고르면 그 달 수업 횟수가 어떻게 되는지 미리 보여 준다
  const base = now.held.length - (cur?.type === 'makeup' && cur.date.startsWith(month) ? 1 : 0);
  const drawPreview = () => {
    const after = choice === 'makeup' && dateInput.value.startsWith(month) ? base + 1 : base;
    preview.textContent = choice === 'later' ? '' : `${store.monthLabel(month)} 수업: 정규 ${now.regular}회 → ${after}회`;
  };
  dateInput.addEventListener('input', () => { choice = 'makeup'; radios.makeup.checked = true; drawPreview(); });
  const radios = {};
  const opt = (value, title, desc, extra) => {
    radios[value] = h('input', { type: 'radio', name: 'adjust', value, checked: choice === value, onchange: () => { choice = value; drawPreview(); } });
    return h('label', { class: 'mode-opt' }, radios[value], h('span', {}, h('b', {}, title), h('small', {}, desc), extra));
  };
  drawPreview();
  const body = h('div', { style: colorVars(name) },
    h('p', { class: 'msg' }, h('b', {}, `${name} ${md(date)}`), ` ${reason === '휴강' ? '휴강' : reason}`, h('br'), '보강할까요?'),
    h('div', { class: 'mode-box' },
      opt('makeup', '보강일 잡기', '다른 날에 수업해서 횟수를 맞춰요.',
        h('div', { class: 'row', style: 'margin:6px 0 0' }, dateInput)),
      opt('skip', '그냥 쉬기', '그 달 수업 횟수가 1회 줄어요.'),
      opt('later', '나중에 정하기', '[수업 관리]에 알림으로 남아요.')),
    preview,
    err);
  const ok = await modal(`빠진 수업${step}`, body, [
    { label: '닫기', value: false },
    { label: '저장', primary: true, value: () => {
      if (choice === 'makeup') {
        const d = dateInput.value;
        if (!d) { err.textContent = '보강할 날짜를 골라 주세요.'; return KEEP_OPEN; }
        if (d === date) { err.textContent = '빠진 날과 다른 날을 골라 주세요.'; return KEEP_OPEN; }
        const isClassDay = p.days?.includes(store.parseDate(d).getDay()) && !store.offReason(name, d);
        if (isClassDay) { err.textContent = '그날은 원래 수업이 있는 날입니다. 다른 날을 골라 주세요.'; return KEEP_OPEN; }
        const other = store.makeupFor(name, d);
        if (other && other !== date) { err.textContent = `그날은 이미 ${md(other)} 수업의 보강일입니다.`; return KEEP_OPEN; }
        store.setAdjust(name, date, { type: 'makeup', date: d });
      } else if (choice === 'skip') store.setAdjust(name, date, { type: 'skip' });
      else store.setAdjust(name, date, null);
      return true;
    } },
  ]);
  return !!ok;
}

/** 반별 수업 횟수 표 (달 하나) */
function sessionTable(month) {
  const names = store.programNames().filter((n) => state.programs[n].days?.length);
  if (!names.length) return null;
  const rows = names.map((n) => {
    const s = sessions(n, month, 1);
    return h('tr', { style: colorVars(n) },
      h('td', {}, progLabel(n)),
      h('td', {}, daysText(state.programs[n].days)),
      h('td', {}, s.regular),
      h('td', {}, s.offCount || ''),
      h('td', {}, s.makeups.length || ''),
      h('td', { class: 'total' }, s.held.length),
      h('td', { class: s.pending.length ? 'warn' : '' }, s.pending.length ? `${s.pending.length}건` : ''));
  });
  return h('div', { class: 'sheet-wrap', style: 'max-height:none' },
    h('table', { class: 'sheet sess-table' },
      h('thead', {}, h('tr', {}, ['수업', '요일', '정규', '휴강', '보강', '실제 수업', '조정 필요'].map((t) => h('th', {}, t)))),
      h('tbody', {}, rows)));
}

/** 달력에서 휴강일 여러 날을 한 번에 고르기 */
async function offDaysDialog(name) {
  const p = state.programs[name];
  const picked = new Set(p.off || []);
  const hasDays = p.days?.length > 0;
  let month = dateKey().slice(0, 7);
  const title = h('b', {});
  const grid = h('div', { class: 'off-grid' });
  const summary = h('p', { class: 'help' });
  const draw = () => {
    const [y, m] = month.split('-').map(Number);
    title.textContent = `${y}년 ${m}월`;
    const startPad = new Date(y, m - 1, 1).getDay();
    const last = new Date(y, m, 0).getDate();
    const cells = WEEKDAYS.map((w, i) => h('div', { class: 'cal-wd' + (i === 0 ? ' sun' : i === 6 ? ' sat' : '') }, w));
    for (let i = 0; i < startPad; i++) cells.push(h('div'));
    for (let d = 1; d <= last; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      const wd = (startPad + d - 1) % 7;
      const classDay = !hasDays || p.days.includes(wd);
      const hol = state.holidaysOff && !p.holidayClass ? holidayName(key) : null;
      if (hol && !picked.has(key)) {
        // 공휴일은 이미 자동으로 쉬므로 고를 필요가 없다
        cells.push(h('div', { class: 'off-day hol' + (classDay ? ' class-day' : ''), title: hol, 'aria-label': `${dateLabel(key)} ${hol} 공휴일 자동 휴강` },
          h('span', {}, d), h('small', {}, '공휴일')));
        continue;
      }
      cells.push(h('button', {
        type: 'button',
        class: 'off-day' + (classDay ? ' class-day' : '') + (picked.has(key) ? ' on' : '') + (key === dateKey() ? ' today' : ''),
        disabled: !classDay && !picked.has(key),
        'aria-pressed': String(picked.has(key)),
        'aria-label': `${dateLabel(key)}${picked.has(key) ? ' 휴강' : ''}`,
        onclick: () => { picked.has(key) ? picked.delete(key) : picked.add(key); draw(); },
      }, h('span', {}, d), picked.has(key) && h('small', {}, '휴강')));
    }
    grid.replaceChildren(...cells);
    const inMonth = [...picked].filter((k) => k.startsWith(month)).length;
    summary.textContent = `이 달 휴강 ${inMonth}일 · 전체 ${picked.size}일 선택됨`;
  };
  const shift = (delta) => {
    const [y, m] = month.split('-').map(Number);
    month = dateKey(new Date(y, m - 1 + delta, 1)).slice(0, 7);
    draw();
  };
  draw();
  const body = h('div', { style: colorVars(name) },
    h('p', { class: 'help' }, '쉬는 날을 모두 누르고 [저장]하세요. 다시 누르면 취소돼요.'),
    h('div', { class: 'cal-nav', style: 'justify-content:center;margin:8px 0' },
      h('button', { type: 'button', class: 'btn small', 'aria-label': '이전 달', onclick: () => shift(-1) }, '‹'),
      title,
      h('button', { type: 'button', class: 'btn small', 'aria-label': '다음 달', onclick: () => shift(1) }, '›')),
    grid,
    summary);
  const ok = await modal(`${name} 휴강일`, body, [{ label: '취소', value: false }, { label: '저장', value: true, primary: true }]);
  if (!ok) return;
  const before = new Set(p.off || []);
  store.updateProgram(name, { off: [...picked].sort() });
  // 휴강을 취소한 날의 조정(보강 등)은 지운다
  for (const d of before) if (!picked.has(d) && store.adjustOf(name, d)) store.setAdjust(name, d, null);
  // 새로 휴강이 된 날마다 보강할지 물어본다
  const added = [...picked].filter((d) => !before.has(d)).sort();
  for (let i = 0; i < added.length; i++) {
    await adjustDialog(name, added[i], { step: added.length > 1 ? ` (${i + 1}/${added.length})` : '' });
  }
  toast(`휴강일을 저장했습니다`, { info: true });
  render();
}

/** 대기자 목록 (명단 엑셀에서 불러온 그대로, 성별·순번 순) */
function waitlistBlock(program) {
  const list = state.programs[program]?.waitlist || [];
  if (!list.length) return null;
  // 위 명단과 같은 엑셀 모양 (읽기 전용: 명단 엑셀을 다시 불러오면 바뀜)
  return h('div', { style: 'margin-top:16px' },
    h('div', { class: 'row', style: 'margin:0 0 6px' },
      h('b', { style: 'font-size:18px' }, `대기자 ${list.length}명`),
      h('span', { class: 'help', style: 'margin:0' }, '명단 엑셀을 다시 불러오면 바뀌어요')),
    h('div', { class: 'xl-wrap', style: 'max-height:32vh' },
      h('table', { class: 'xl no-letters' },
        h('thead', {}, h('tr', {},
          h('th', { class: 'rn' }, ''),
          ['순번', '이름', '전화번호 뒷자리', '프로그램명', '비고'].map((t) => h('th', { class: 'hd' }, t)))),
        h('tbody', {}, list.map((w, i) => h('tr', {},
          h('th', { class: 'rn' }, i + 1),
          h('td', {}, w.order === 999 ? '' : `대기${w.order}`),
          h('td', {}, w.name),
          h('td', {}, w.last4),
          h('td', { class: 'ro' }, program),
          h('td', { class: 'ro' }, [w.gender, w.kind].filter(Boolean).join(' · '))))))));
}

/** 명단을 엑셀 화면처럼 보여 주고, 칸을 눌러 바로 고친다 */
function memberDialog(program) {
  const filter = h('input', { class: 'input', placeholder: '이름 찾기 (초성도 됨: ㄱㅁㅈ)', style: 'flex:1;min-width:160px' });
  const count = h('span', { class: 'help', style: 'margin:0' });
  const tbody = h('tbody');
  const err = h('div', { class: 'pin-err', style: 'text-align:left' });

  const cellInput = (value, attrs, commit) => {
    const input = h('input', { value, ...attrs });
    input.addEventListener('keydown', (e) => e.key === 'Enter' && input.blur());
    input.addEventListener('change', () => commit(input));
    return input;
  };

  const draw = () => {
    const plain = store.membersOf(program);
    const hasGender = plain.some((m) => m.gender);
    const all = hasGender ? sortByGender(plain) : plain;
    const no = genderNumbers(all);
    const gcount = hasGender ? ` (남 ${all.filter((m) => m.gender === '남').length} · 여 ${all.filter((m) => m.gender === '여').length})` : '';
    const dup = store.duplicateNames(all);
    const q = filter.value.trim();
    const rows = q ? all.filter((m) => matchName(m.name, q)) : all;
    count.textContent = q ? `${rows.length}명 / 전체 ${all.length}명` : `전체 ${all.length}명${gcount}`;
    tbody.replaceChildren(...rows.map((m) => {
      const n = all.indexOf(m) + 1;
      const save = (nameEl, tailEl) => {
        const name = nameEl.value.trim().replace(/\s+/g, ' ');
        const tail = tailEl.value.replace(/\D/g, '');
        if (!name || (tail && tail.length !== 4)) {
          err.textContent = !name ? '이름은 비울 수 없습니다.' : '전화번호 뒷자리는 숫자 4자리로 적어 주세요.';
          nameEl.value = m.name; tailEl.value = m.last4;
          return;
        }
        const r = store.renameMember(m.id, name, tail);
        if (r === false) {
          err.textContent = `${name}${tail ? `(${tail})` : ''} 님이 이미 명단에 있습니다.`;
          nameEl.value = m.name; tailEl.value = m.last4;
          return;
        }
        err.textContent = '';
        draw();
      };
      let nameEl;
      let tailEl;
      nameEl = cellInput(m.name, { 'aria-label': `${n}행 이름`, maxlength: '20' }, () => save(nameEl, tailEl));
      tailEl = cellInput(m.last4, { 'aria-label': `${n}행 전화번호 뒷자리`, inputmode: 'numeric', maxlength: '4' }, () => save(nameEl, tailEl));
      return h('tr', { class: dup.has(m.name) ? 'dup' : '' },
        h('th', { class: 'rn' }, n + 1),
        h('td', {}, hasGender ? no.get(m) : n),
        h('td', {}, nameEl),
        h('td', {}, tailEl),
        h('td', { class: 'ro' }, program),
        h('td', { class: 'ro' }, [m.gender, m.kind, m.paid === '미납' && '미납', m.extra && '명단 외 추가', dup.has(m.name) && '동명이인'].filter(Boolean).join(' · ')),
        h('td', { class: 'act' }, h('button', { type: 'button', 'aria-label': `${m.name} 명단에서 빼기`, onclick: async () => {
          if (await confirmBox('명단에서 빼기', `${m.name} 님을 ${program} 명단에서 뺄까요?\n지난 출석 기록은 남습니다.`, '빼기', true)) { store.removeMember(m.id); draw(); }
        } }, '빼기')));
    }));
    // 맨 아래 빈 줄: 새로 추가
    const nm = h('input', { placeholder: '새 이름', 'aria-label': '추가할 이름', maxlength: '20' });
    const tl = h('input', { placeholder: '뒷 4자리', 'aria-label': '추가할 분 전화번호 뒷자리', inputmode: 'numeric', maxlength: '4' });
    const add = () => {
      const name = nm.value.trim().replace(/\s+/g, ' ');
      const tail = tl.value.replace(/\D/g, '');
      if (!name) return;
      if (tail && tail.length !== 4) { err.textContent = '전화번호 뒷자리는 숫자 4자리로 적어 주세요.'; return; }
      if (state.members[store.memberId(program, name, tail)]?.active) { err.textContent = '이미 명단에 있는 분입니다.'; return; }
      store.addMember(program, name, tail);
      err.textContent = '';
      filter.value = '';
      draw();
      tbody.querySelector('tr.new input')?.focus();
    };
    [nm, tl].forEach((el) => el.addEventListener('keydown', (e) => e.key === 'Enter' && add()));
    tbody.append(h('tr', { class: 'new' },
      h('th', { class: 'rn' }, '+'),
      h('td', {}, ''),
      h('td', {}, nm),
      h('td', {}, tl),
      h('td', { class: 'ro' }, program),
      h('td', { class: 'ro' }, ''),
      h('td', { class: 'act' }, h('button', { type: 'button', class: 'add', onclick: add }, '추가'))));
  };
  filter.addEventListener('input', draw);
  draw();

  const cols = ['', 'A', 'B', 'C', 'D', 'E', ''];
  const body = h('div', {},
    h('p', { class: 'help' }, '칸을 눌러 바로 고치세요. 맨 아랫줄에서 추가해요.'),
    h('div', { class: 'row', style: 'margin:0 0 8px' }, filter, count,
      h('button', { type: 'button', class: 'btn small', onclick: () => download(rosterSheet(program), `${store.isDemo ? '체험_' : ''}명단_${program}.xlsx`) }, '엑셀로 받기')),
    h('div', { class: 'xl-wrap' },
      h('table', { class: 'xl' },
        h('thead', {},
          h('tr', { class: 'letters' }, cols.map((c) => h('th', {}, c))),
          h('tr', {},
            h('th', { class: 'rn' }, '1'),
            ['번호', '이름', '전화번호 뒷자리', '프로그램명', '비고'].map((t) => h('th', { class: 'hd' }, t)),
            h('th', { class: 'hd' }, ''))),
        tbody)),
    err,
    waitlistBlock(program),
    null);
  modal(`${program} 명단`, body, [{ label: '닫기', value: true, primary: true }], { wide: true }).then(render);
}

function tabGrid(panel) {
  const names = store.programNames();
  if (!names.length) return panel.append(h('div', { class: 'box' }, h('p', {}, '명단을 먼저 불러와 주세요.')));
  // 반별 수업 횟수 (모든 수업, 달 하나)
  const monthInput = h('input', { type: 'month', class: 'input', value: ui.countMonth, onchange: (e) => { if (e.target.value) { ui.countMonth = e.target.value; render(); } } });
  panel.append(h('div', { class: 'box' },
    h('div', { class: 'row', style: 'margin:0 0 10px;justify-content:space-between' },
      h('h3', { style: 'margin:0' }, '반별 수업 횟수'), monthInput),
    sessionTable(ui.countMonth) || h('p', {}, '수업 요일을 정하면 횟수가 나와요.'),
    h('p', { class: 'help' }, '실제 수업 = 정규 − 휴강 + 보강')));
  panel.append(h('h3', { style: 'margin:8px 0 0' }, '수업별 출석표'));
  if (!names.includes(ui.gridProgram)) ui.gridProgram = ui.program && names.includes(ui.program) ? ui.program : names[0];
  const program = ui.gridProgram;
  const p = state.programs[program];
  const dates = classDates(program, ui.gridMonth, 1);
  const why = Object.fromEntries(dates.map((d) => [d, store.offReason(program, d)]));
  const off = new Set(dates.filter((d) => why[d]));
  const heldCount = sessions(program, ui.gridMonth, 1).held.length;
  const members = store.membersOf(program, { includeInactive: true }).filter((m) => m.active || dates.some((d) => store.getRecord(d, m.id)));
  const dup = store.duplicateNames(members);

  panel.append(
    h('div', { class: 'row', style: 'margin:0' },
      h('label', { class: 'field' }, '수업',
        h('select', { onchange: (e) => { ui.gridProgram = e.target.value; render(); } },
          names.map((n) => h('option', { value: n, selected: n === program }, n)))),
      h('label', { class: 'field' }, '달',
        h('input', { type: 'month', value: ui.gridMonth, onchange: (e) => { if (e.target.value) { ui.gridMonth = e.target.value; render(); } } }))),
    dates.length > 0 && h('p', { class: 'count-note' }, `이 달 수업 ${heldCount}회` + (dates.length - heldCount ? ` (휴강 ${dates.length - heldCount}회 제외)` : '')),
    h('p', { class: 'help' }, '칸을 누르면 출석(○)과 결석이 바뀌어요.'));

  if (!dates.length) {
    panel.append(h('div', { class: 'box' }, h('p', {}, '이 달에는 수업 날짜가 없어요. [수업 관리] → [설정]에서 요일을 정해 주세요.')));
    return;
  }
  const footCells = {}; // 날짜별 '출석 인원' 칸 (고칠 때 그 칸만 바꿈)
  const today = dateKey();
  const dayClass = (d) => [off.has(d) && 'off', d === today && 'today'].filter(Boolean).join(' ');
  const table = h('table', { class: 'sheet att-table' },
    h('thead', {}, h('tr', {},
      h('th', { class: 'name' }, `이름 (${members.length})`),
      dates.map((d) => h('th', { class: dayClass(d), title: why[d] || '' }, `${Number(d.slice(8))}`, h('br'), off.has(d) ? offShort(why[d]) : store.makeupFor(program, d) ? '보강' : d === today ? '오늘' : WEEKDAYS[store.parseDate(d).getDay()])),
      h('th', { class: 'sum' }, '계', h('br'), `/${heldCount}`))),
    h('tbody', {}, members.map((m) => {
      const totalCell = h('td', {});
      const showTotal = () => (totalCell.textContent = dates.filter((d) => store.getRecord(d, m.id)).length);
      showTotal();
      const label = m.name + (dup.has(m.name) && m.last4 ? `(${m.last4})` : '');
      const cells = dates.map((d) => {
        const btn = h('button', {});
        const show = () => {
          const on = !!store.getRecord(d, m.id);
          btn.textContent = on ? '○' : '';
          btn.setAttribute('aria-label', `${m.name} ${d} ${on ? '출석' : '결석'}`);
        };
        show();
        // 잘못 누르는 일을 막으려고 한 번 묻고, 표는 다시 그리지 않고 그 칸만 바꾼다 (스크롤 위치 유지)
        btn.addEventListener('click', async () => {
          const on = !!store.getRecord(d, m.id);
          // 이름은 굵게(동명이인은 홍길동(1234)), 출석은 굵은 파랑, 결석은 굵은 빨강
          const word = (present) => h('b', { class: present ? 'st-in' : 'st-out' }, present ? '출석' : '결석');
          const ok = await modal('출석 고치기',
            h('div', { class: 'msg' }, h('b', {}, label), ` 님 ${md(d)}`, h('br'), word(on), '에서 ', word(!on), '으로 바꿀까요?'),
            [{ label: '취소', value: false }, { label: '확인', value: true, primary: true }], { compact: true });
          if (!ok) return;
          store.setAttendance(d, m.id, !on);
          show();
          showTotal();
          footCells[d].textContent = store.countPresent(d, members);
        });
        return h('td', { class: dayClass(d) }, btn);
      });
      totalCell.className = 'sum';
      return h('tr', { 'data-name': m.name },
        h('td', { class: 'name' + (m.active ? '' : ' inactive') }, m.name, dup.has(m.name) && m.last4 ? h('small', {}, ` ${m.last4}`) : '', m.extra ? ' *' : ''),
        cells,
        totalCell);
    })),
    h('tfoot', {}, h('tr', {},
      h('td', { class: 'name' }, '출석 인원'),
      dates.map((d) => (footCells[d] = h('td', { class: dayClass(d) }, store.countPresent(d, members)))),
      h('td', {}, ''))));
  // 이름 찾기 (초성도 됨): 표를 다시 그리지 않고 줄만 숨긴다
  const found = h('span', { class: 'help', style: 'margin:0' });
  const search = h('input', { class: 'input', type: 'search', placeholder: '🔍 이름 찾기 (초성도 돼요: ㄱㅁㅈ)', style: 'flex:1;min-width:200px' });
  const empty = h('p', { class: 'help', style: 'display:none;padding:12px' }, '찾는 이름이 없어요.');
  search.addEventListener('input', () => {
    const q = search.value.trim();
    let n = 0;
    for (const tr of table.tBodies[0].rows) {
      const show = !q || matchName(tr.dataset.name, q);
      tr.style.display = show ? '' : 'none';
      if (show) n++;
    }
    found.textContent = q ? `${n}명` : '';
    empty.style.display = n ? 'none' : '';
  });
  panel.append(h('div', { class: 'row', style: 'margin:0' }, search, found));
  panel.append(h('div', { class: 'sheet-wrap att-wrap' }, table, empty));
}

function tabExport(panel) {
  const names = store.programNames();
  const stale = !state.lastExport || Date.now() - state.lastExport > 14 * 864e5;
  panel.append(
    h('div', { class: 'box' },
      h('h3', {}, '출석부 엑셀 저장'),
      h('p', {}, '수업마다 시트가 나뉜 출석부가 다운로드 폴더에 저장돼요. 빈 출석부로 인쇄해도 돼요.'),
      h('div', { class: 'row' },
        h('label', { class: 'field' }, '수업',
          h('select', { onchange: (e) => (ui.bookProgram = e.target.value) },
            h('option', { value: '' }, '전체 수업'),
            groupNames().map((g) => h('option', { value: `group:${g}`, selected: ui.bookProgram === `group:${g}` }, `${g} (모든 반)`)),
            names.map((n) => h('option', { value: n, selected: n === ui.bookProgram }, n)))),
        h('label', { class: 'field' }, '기간',
          h('select', { onchange: (e) => { ui.bookMonths = Number(e.target.value); render(); } },
            h('option', { value: '0', selected: ui.bookMonths === 0 }, '이번 분기'),
            h('option', { value: '1', selected: ui.bookMonths === 1 }, '한 달'),
            h('option', { value: '3', selected: ui.bookMonths === 3 }, '석 달 (직접 고르기)'))),
        ui.bookMonths !== 0 && h('label', { class: 'field' }, '시작 달',
          h('input', { type: 'month', value: ui.bookMonth, onchange: (e) => e.target.value && (ui.bookMonth = e.target.value) }))),
      ui.bookMonths === 0 && h('p', { class: 'help' }, names.map((n) => `${n} ${store.quarterOf(n).label}`).join(' · ')),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', disabled: !names.length, onclick: saveBook }, '출석부 엑셀 저장')),
      h('p', { class: stale ? 'notes' : 'help' }, `마지막 저장: ${fmtTime(state.lastExport)}` + (stale ? ' — 2주에 한 번은 저장해 두세요.' : ''))),
    h('div', { class: 'box' },
      h('h3', {}, '여러 기기 기록 합치기'),
      h('ol', { class: 'help', style: 'padding-left:22px;line-height:1.8' },
        h('li', {}, '각 태블릿에서 [출석부 엑셀 저장]'),
        h('li', {}, '파일을 한 기기(담당자 PC 등)로 옮기기'),
        h('li', {}, '그 기기에서 아래 [다른 기기 파일 합치기]')),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: importFile }, '다른 기기 파일 합치기'))),
    h('div', { class: 'box' },
      h('h3', {}, '국가 사이트 자료 합치기'),
      h('p', {}, '서비스 입금관리에서 받은 입금목록(프로그램마다 한 파일)과 대상자목록을 이름으로 맞춰 엑셀 한 장으로 합쳐요. 전화번호가 입금목록 옆에 붙어요.'),
      h('p', { class: 'help', style: 'margin:0' }, '파일은 합쳐서 내려받기만 하고 이 앱에는 저장하지 않아요.'),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: mergeTool }, '자료 합치기 열기'))));
}

/** 여러 파일 고르기 */
function pickFiles(accept = '.xlsx,.csv') {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple: true, style: 'display:none' });
    input.addEventListener('change', () => { resolve([...input.files]); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

/**
 * 국가 사이트 자료 합치기: 입금목록(엑셀2, 여러 개) + 대상자목록(엑셀3) [+ 프로그램목록(엑셀1)]
 * 파일을 한꺼번에 넣으면 칸 제목을 보고 어떤 파일인지 알아서 나눈다. 앱에는 저장하지 않는다.
 */
async function mergeTool() {
  let people = null; // { file, list }
  let programs = []; // 엑셀1 프로그램 이름들
  const groups = []; // { file, payments, program, subject }
  const msgs = [];
  const body = h('div', { class: 'form' });
  const listId = 'merge-programs';

  const addFiles = async () => {
    const files = await pickFiles();
    for (const f of files) {
      try {
        const sheets = await readFile(f);
        const kind = merge.detectKind(sheets);
        if (kind === 'people') people = { file: f.name, list: merge.parsePeople(sheets) };
        else if (kind === 'programs') programs = merge.parseProgramList(sheets);
        else if (kind === 'payments') groups.push({ file: f.name, payments: merge.parsePayments(sheets), program: '', subject: '' });
        else msgs.push(`'${f.name}'은 어떤 파일인지 알 수 없어요 (입금목록·대상자목록·프로그램목록이 아님)`);
      } catch (e) {
        msgs.push(`'${f.name}': ${e.message || e}`);
      }
    }
    draw();
  };

  const draw = () => {
    const merged = people && groups.length ? merge.mergeRows(groups, people.list) : [];
    const found = merged.filter((r) => r.phone).length;
    const check = merged.filter((r) => r.note).length;
    body.replaceChildren(...[
      h('p', { class: 'help', style: 'margin:0' }, '세 가지 파일을 한꺼번에 골라도 돼요. 칸 제목을 보고 알아서 나눠요.'),
      h('div', { class: 'row', style: 'margin:0' }, h('button', { class: 'btn primary', onclick: addFiles }, '파일 넣기 (여러 개 가능)')),
      h('h3', { style: 'margin:6px 0 0' }, '1. 대상자목록 (전화번호)'),
      people ? h('p', { style: 'margin:0' }, `✓ ${people.file} · ${people.list.length}명`) : h('p', { class: 'warn-text', style: 'margin:0' }, '아직 없어요 — "대상자별 기준관리"에서 받은 파일을 넣어 주세요'),
      h('h3', { style: 'margin:6px 0 0' }, '2. 입금목록 (프로그램마다 한 파일)'),
      groups.length
        ? h('div', { class: 'merge-list' }, groups.map((g, i) => h('div', { class: 'merge-item' },
          h('div', {}, h('b', {}, g.file), h('span', { class: 'help', style: 'margin:0 0 0 8px' }, `${g.payments.length}명`),
            h('button', { class: 'btn small', style: 'margin-left:8px', onclick: () => { groups.splice(i, 1); draw(); } }, '빼기')),
          h('label', { class: 'field' }, '이 파일의 프로그램',
            h('input', { class: 'input', list: listId, value: g.program, placeholder: programs.length ? '목록에서 고르거나 적어 주세요' : '예: 노래교실 수요반(26.9~12)',
              onchange: (e) => { g.program = e.target.value.trim(); g.subject = merge.subjectOf(g.program); draw(); } })),
          h('label', { class: 'field' }, '과목명',
            h('input', { class: 'input', value: g.subject, placeholder: '프로그램을 고르면 자동으로 채워져요', onchange: (e) => { g.subject = e.target.value.trim(); } })))))
        : h('p', { class: 'warn-text', style: 'margin:0' }, '아직 없어요 — "프로그램별 기준관리"에서 프로그램마다 받은 파일을 넣어 주세요'),
      h('datalist', { id: listId }, programs.map((n) => h('option', { value: n }))),
      programs.length > 0 && h('p', { class: 'help', style: 'margin:0' }, `프로그램목록 ${programs.length}개를 불러왔어요 (프로그램 칸에서 고를 수 있어요)`),
      msgs.length > 0 && h('div', { class: 'notes' }, msgs.map((m) => h('div', {}, '• ' + m))),
      merged.length > 0 && h('div', { class: 'box-soft' },
        h('b', {}, `합친 줄 ${merged.length}개`), ` · 전화번호 찾음 ${found}개`,
        check ? h('span', { class: 'warn-text' }, ` · 확인 필요 ${check}개`) : '',
        check ? h('p', { class: 'help', style: 'margin:4px 0 0' }, '확인 필요: 대상자목록에 없거나 같은 이름이 여러 명인 경우예요. 받은 엑셀의 "확인" 칸에 이유가 적혀요.') : null),
    ].filter((n) => n && n.nodeType));
  };
  draw();
  await modal('국가 사이트 자료 합치기', body, [
    { label: '닫기', value: false },
    { label: '합친 엑셀 받기', primary: true, value: () => {
      if (!people || !groups.length) { msgs.splice(0, msgs.length, '대상자목록과 입금목록을 모두 넣어 주세요.'); draw(); return KEEP_OPEN; }
      if (groups.some((g) => !g.program)) { msgs.splice(0, msgs.length, '입금목록마다 어느 프로그램인지 적어 주세요.'); draw(); return KEEP_OPEN; }
      const rows = merge.mergeRows(groups, people.list);
      const d = dateKey().replace(/-/g, '');
      download(merge.mergedWorkbook(rows), `입금목록_합본_${d}.xlsx`);
      saved('합친 엑셀');
      return true;
    } },
  ], { wide: true });
}

function saveBook() {
  const names = store.programNames();
  const programs = ui.bookProgram.startsWith('group:')
    ? names.filter((n) => state.programs[n].group === ui.bookProgram.slice(6))
    : ui.bookProgram && names.includes(ui.bookProgram) ? [ui.bookProgram] : names;
  const quarterMode = ui.bookMonths === 0;
  const blob = quarterMode ? buildBook(programs, 'quarter') : buildBook(programs, ui.bookMonth, ui.bookMonths);
  const [y, m] = (quarterMode && programs.length === 1 ? store.quarterOf(programs[0]).start : ui.bookMonth).split('-');
  const period = quarterMode
    ? programs.length === 1 ? `${y}년${Number(m)}월부터분기` : '이번분기'
    : ui.bookMonths === 1 ? `${y}년${Number(m)}월` : `${y}년${Number(m)}월부터3개월`;
  const now = new Date();
  const stamp = `${dateKey(now).replace(/-/g, '')}-${store.timeStr(now).replace(':', '')}`;
  const who = state.device ? `_${state.device.replace(/[\\/:*?"<>|\s]/g, '')}` : '';
  download(blob, `${store.isDemo ? '체험_' : ''}출석부_${ui.bookProgram.replace('group:', '') || '전체'}_${period}${who}_${stamp}.xlsx`);
  store.markExported();
  saved('출석부');
  render();
}

function tabSettings(panel) {
  const device = h('input', { class: 'input', value: state.device, placeholder: '예: 태블릿1', maxlength: '20' });
  panel.append(
    h('div', { class: 'box' },
      h('h3', {}, '이 기기 이름'),
      h('p', {}, '기기가 여러 대일 때 구분용이에요.'),
      h('div', { class: 'row' }, device,
        h('button', { class: 'btn', onclick: () => { state.device = device.value.trim(); store.save(); toast('저장했습니다', { info: true }); render(); } }, '저장'))),
    h('div', { class: 'box' },
      h('h3', {}, '관리 비밀번호 바꾸기'),

      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: async () => {
          const a = await askPin('새 비밀번호');
          if (!a) return;
          const b = await askPin('한 번 더 입력');
          if (a !== b) return toast('두 번 입력한 숫자가 달라요', { info: true });
          state.pin = a; store.save(); toast('비밀번호를 바꿨습니다', { info: true });
        } }, '비밀번호 바꾸기'))),
    h('div', { class: 'box' },
      h('h3', {}, '이 기기의 모든 기록 지우기'),
      h('p', {}, '기기를 넘기거나 폐기할 때만 쓰세요. 되돌릴 수 없으니 먼저 엑셀 저장을 해 두세요.'),
      h('div', { class: 'row' },
        h('button', { class: 'btn danger', onclick: async () => {
          const input = h('input', { class: 'input', placeholder: '전체삭제', style: 'width:100%' });
          const ok = await modal('모든 기록 지우기', h('div', {}, h('p', { class: 'msg' }, '확인을 위해 아래 칸에 "전체삭제"라고 적어 주세요.'), input),
            [{ label: '취소', value: false }, { label: '지우기', value: () => input.value.trim() === '전체삭제', danger: true }]);
          if (!ok) return;
          store.resetAll();
          ui.unlocked = false; ui.view = 'check'; ui.program = null;
          render();
        } }, '모든 기록 지우기'))),
    holidayBox(),
    retentionBox(),
    diagnosticsBox(),
    h('p', { class: 'help' }, `버전 ${APP_VERSION} · 명단과 출석 기록은 이 기기 안에만 저장되고 밖으로 보내지 않아요.`));
}

function holidayBox() {
  const cb = h('input', { type: 'checkbox', checked: state.holidaysOff, style: 'width:24px;height:24px',
    onchange: (e) => { state.holidaysOff = e.target.checked; store.save(); render(); } });
  const today = dateKey();
  const lastYear = Number(HOLIDAYS_UNTIL.slice(0, 4));
  const soonEnd = today >= `${lastYear}-10-01`; // 마지막 해 10월부터 다음 해 정보가 필요하다고 알림
  const upcoming = Object.entries(HOLIDAYS).filter(([d]) => d >= today).slice(0, 8);
  return h('div', { class: 'box' },
    h('h3', {}, '공휴일 자동 휴강'),
    h('label', { style: 'display:flex;gap:10px;align-items:center;font-size:18px;margin:8px 0' }, cb, '공휴일·대체공휴일·선거일에는 모든 수업을 휴강으로 표시'),
    h('p', {}, `공휴일에도 하는 수업은 [수업 관리] → [설정]에서 따로 체크하세요. (${lastYear}년까지 들어 있음)`),
    soonEnd && h('p', { class: 'notes' }, `${lastYear + 1}년 공휴일 정보가 아직 없습니다. 개발자에게 앱 업데이트를 요청해 주세요. 그동안은 [달력에서 고르기]로 직접 휴강일을 넣으면 됩니다.`),
    upcoming.length > 0 && h('p', {}, '다가오는 공휴일: ' + upcoming.map(([d, n]) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))} ${n}`).join(', ')),
    h('p', {}, '임시공휴일은 [휴강·보강]에서 직접 넣어 주세요.'));
}

function retentionBox() {
  const now = new Date();
  const cutoff = dateKey(new Date(now.getFullYear() - 1, now.getMonth(), 1));
  const old = Object.keys(state.records).filter((d) => d < cutoff).length;
  return h('div', { class: 'box' },
    h('h3', {}, '오래된 기록 정리'),
    h('p', {}, `1년 지난 출석 기록(${cutoff.slice(0, 4)}년 ${Number(cutoff.slice(5, 7))}월 이전)을 지워요. 먼저 엑셀 저장을 해 두세요.`),
    h('div', { class: 'row' },
      h('button', { class: 'btn', disabled: !old, onclick: async () => {
        if (!(await confirmBox('오래된 기록 정리', `${cutoff} 이전 ${old}일치 출석 기록을 지울까요?\n되돌릴 수 없습니다.`, '지우기', true))) return;
        const r = store.pruneBefore(cutoff);
        toast(`${r.days}일치 기록을 지웠습니다`, { info: true });
        render();
      } }, old ? `1년 지난 기록 지우기 (${old}일치)` : '1년 지난 기록 없음')));
}

function diagnosticsBox() {
  const d = store.diagnostics();
  const text = [
    `출석부 앱 버전: ${APP_VERSION}${store.isDemo ? ' (체험 모드)' : ''}`,
    `기기 이름: ${state.device || '-'}`,
    `수업: ${d.programs}개 / 명단: ${d.activeMembers}명 (지난 명단 포함 ${d.allMembers}명)`,
    `출석 기록: ${d.records}건, ${d.recordDays}일 (${d.firstDate} ~ ${d.lastDate})`,
    `저장 용량: 약 ${d.storageKB}KB`,
    `마지막 엑셀 저장: ${fmtTime(state.lastExport)}`,
    `오프라인 사용 준비: ${navigator.serviceWorker?.controller ? '됨' : '안 됨'}`,
    `브라우저: ${navigator.userAgent}`,
  ].join('\n');
  const area = h('textarea', { class: 'input', readonly: true, rows: '8', style: 'width:100%;font-size:14px;font-family:monospace' });
  area.value = text;
  return h('div', { class: 'box' },
    h('h3', {}, '문제가 생겼을 때'),
    h('p', {}, '아래 내용을 복사해 개발자에게 보내 주세요. 개인정보는 들어 있지 않아요. (명단·엑셀 파일은 보내지 마세요)'),
    area,
    h('div', { class: 'row' },
      h('button', { class: 'btn', onclick: async () => {
        try { await navigator.clipboard.writeText(text); }
        catch { area.select(); document.execCommand('copy'); }
        toast('복사했습니다. 문자나 카톡에 붙여 넣어 보내 주세요.', { info: true });
      } }, '내용 복사')));
}

/* ---------- 시작 ---------- */

store.load();
// 체험 모드: 처음이거나 가상 데이터가 예전 판이면 새로 만든다 (실제 데이터와는 따로 저장됨)
if (store.isDemo && (!store.programNames().length || state.demoVersion !== DEMO_VERSION)) store.replaceState(makeDemoData());
render();

// 자정이 지나거나 화면이 다시 켜지면 날짜를 새로 그린다
let lastDay = dateKey();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  wakeLock = null;
  if (dateKey() !== lastDay) { lastDay = dateKey(); if (ui.view !== 'admin') render(); }
  if (ui.view === 'check') keepScreenOn();
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
