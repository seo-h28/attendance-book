// 출석부 엑셀 만들기 (월별 또는 분기별)
import { S, DXF, colName, writeXlsx } from './xlsx.js';
import { state, membersOf, duplicateNames, getRecord, dateKey, parseDate, WEEKDAYS, exportData, scheduleText, offReason, joinedOf, monthLabel, quarterOf, addMonths, adjustOf, makeupFor } from './store.js';
import { backupSheet } from './roster.js';

/** 기간 안의 수업 날짜: 수업 요일 + 실제 출석 기록이 있는 날 */
export function classDates(program, startMonth, months) {
  const p = state.programs[program] || { days: [] };
  const [y, m] = startMonth.split('-').map(Number);
  const start = new Date(y, m - 1, 1);
  const end = new Date(y, m - 1 + months, 1);
  const ids = new Set(membersOf(program, { includeInactive: true }).map((x) => x.id));
  const dates = new Set();
  for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
    if (p.days.includes(d.getDay())) dates.add(dateKey(d));
  }
  for (const [date, day] of Object.entries(state.records)) {
    const d = parseDate(date);
    if (d >= start && d < end && Object.entries(day).some(([id, r]) => ids.has(id) && !r.x)) dates.add(date);
  }
  // 보강일
  for (const a of Object.values(p.adjust || {})) {
    if (a.type !== 'makeup') continue;
    const d = parseDate(a.date);
    if (d >= start && d < end) dates.add(a.date);
  }
  return [...dates].sort();
}

/**
 * 실제 수업 횟수: 수업 날짜 중 휴강·공휴일을 뺀 날.
 * 단, 쉬는 날이어도 출석 기록이 있으면 수업을 한 것으로 센다.
 */
export function sessions(program, startMonth, months) {
  const dates = classDates(program, startMonth, months);
  const ids = membersOf(program, { includeInactive: true }).map((m) => m.id);
  const heldOn = (d) => !offReason(program, d) || ids.some((id) => getRecord(d, id));
  const held = dates.filter(heldOn);
  const missed = dates.filter((d) => !heldOn(d));
  const p = state.programs[program] || { days: [] };
  return {
    dates,
    held,
    offCount: missed.length,
    // 원래 요일 수업 수 (보강·임시 수업 제외)
    regular: dates.filter((d) => p.days.includes(parseDate(d).getDay()) && !makeupFor(program, d)).length,
    makeups: held.filter((d) => makeupFor(program, d)),
    skipped: missed.filter((d) => adjustOf(program, d)?.type === 'skip'),
    movedOut: missed.filter((d) => adjustOf(program, d)?.type === 'makeup'),
    pending: missed.filter((d) => !adjustOf(program, d)),
  };
}

/** '수업 4회 (정규 4회 · 휴강 1회 · 보강 1회)' */
export function sessionText(s) {
  const parts = [`정규 ${s.regular}회`];
  if (s.offCount) parts.push(`휴강 ${s.offCount}회`);
  if (s.makeups.length) parts.push(`보강 ${s.makeups.length}회`);
  const extra = s.held.length - (s.regular - s.offCount) - s.makeups.length;
  if (extra > 0) parts.push(`추가 ${extra}회`);
  return `수업 ${s.held.length}회` + (parts.length > 1 ? ` (${parts.join(' · ')})` : '');
}

/** '등록 16명 (12월 10 · 1월 2 · 2월 4)' */
function registrationText(members, startMonth, months) {
  const byMonth = {};
  for (const mb of members) {
    let j = joinedOf(mb);
    if (j < startMonth) j = startMonth; // 기간 전에 등록한 분은 첫 달로
    byMonth[j] = (byMonth[j] || 0) + 1;
  }
  const parts = [...Array(months).keys()]
    .map((k) => addMonths(startMonth, k))
    .filter((m) => byMonth[m])
    .map((m) => `${monthLabel(m)} ${byMonth[m]}`);
  return `등록 ${members.length}명` + (months > 1 && parts.length > 1 ? ` (${parts.join(' · ')})` : '');
}

const genderRank = (m) => (m.gender === '남' ? 0 : m.gender === '여' ? 1 : 2);

/** 남/여 따로 매긴 번호: Map(사람 → '남1', '여3' …). 성별이 없으면 그냥 숫자 */
export function genderNumbers(list) {
  const count = {};
  return new Map(list.map((m) => {
    const g = m.gender || '';
    count[g] = (count[g] || 0) + 1;
    return [m, `${g}${count[g]}`];
  }));
}

/** 성별이 있으면 남 → 여 → 나머지, 같은 성별은 가나다순 */
export function sortByGender(list) {
  return [...list].sort((a, b) => genderRank(a) - genderRank(b) || a.name.localeCompare(b.name, 'ko') || (a.last4 || '').localeCompare(b.last4 || ''));
}

function programSheet(program, startMonth, months) {
  const p = state.programs[program] || { days: [], off: [] };
  const dates = classDates(program, startMonth, months);
  // 담당자가 정한 휴강일 + 공휴일
  const why = Object.fromEntries(dates.map((d) => [d, offReason(program, d)]));
  const off = new Set(dates.filter((d) => why[d]));
  const heldCount = sessions(program, startMonth, months).held.length;
  // 현재 명단 + 기간 안에 출석 기록이 있는 예전 명단
  // 이 기간의 명단: 출석 기록이 있는 분 + 기간 안에 등록한 분(분기 완료로 끝난 분 포함)
  // 담당자가 직접 뺀 분은 출석 기록이 있을 때만 남긴다. 등록한 달 순서, 같은 달은 가나다순.
  const endMonth = addMonths(startMonth, months - 1);
  const members = membersOf(program, { includeInactive: true })
    .filter((mb) => {
      if (dates.some((d) => getRecord(d, mb.id))) return true;
      if (mb.removed) return false;
      const j = joinedOf(mb);
      return j <= endMonth && (mb.active || j >= startMonth);
    })
    .sort((a, b) => genderRank(a) - genderRank(b) || joinedOf(a).localeCompare(joinedOf(b)) || a.name.localeCompare(b.name, 'ko') || a.last4.localeCompare(b.last4));
  // 성별 정보가 있으면 성별 칸을 넣고 남 → 여 순서로
  const hasGender = members.some((m) => m.gender);
  const hasKind = members.some((m) => m.kind);
  const dup = duplicateNames(members);

  const [y, m] = startMonth.split('-').map(Number);
  const lastMonth = new Date(y, m - 1 + months - 1, 1);
  const period =
    months === 1
      ? `${y}년 ${m}월`
      : `${y}년 ${m}월 ~ ${lastMonth.getFullYear() !== y ? lastMonth.getFullYear() + '년 ' : ''}${lastMonth.getMonth() + 1}월`;

  // 번호, 이름, (성별), 뒷자리(동명이인만), (신규/기존), 등록
  const FIRST = 4 + (hasGender ? 1 : 0) + (hasKind ? 1 : 0);
  const totalCol = FIRST + dates.length;
  const rows = [];
  const merges = [];
  const lastColName = colName(Math.max(totalCol, 5));

  rows[0] = [{ v: `${program} 출석부 (${period})`, s: S.title }];
  merges.push(`A1:${lastColName}1`);
  const info = [
    scheduleText(p),
    p.teacher ? `${p.teacher} 강사` : '',
    registrationText(members, startMonth, months),
    hasGender && `남 ${members.filter((m) => m.gender === '남').length}명 · 여 ${members.filter((m) => m.gender === '여').length}명`,
    sessionText(sessions(program, startMonth, months)),
  ].filter(Boolean);
  rows[1] = [{ v: info.join('  /  '), s: S.info }];
  merges.push(`A2:${lastColName}2`);

  // 3행: 월, 4행: 일(요일)
  const lead = ['번호', '이름', ...(hasGender ? ['성별'] : []), '뒷자리', ...(hasKind ? ['구분'] : []), '등록'];
  const head1 = lead.map((v) => ({ v, s: S.header }));
  const head2 = lead.map(() => ({ v: '', s: S.header }));
  lead.forEach((_, i) => merges.push(`${colName(i)}3:${colName(i)}4`));
  let i = 0;
  while (i < dates.length) {
    const month = dates[i].slice(0, 7);
    let j = i;
    while (j < dates.length && dates[j].startsWith(month)) j++;
    for (let k = i; k < j; k++) {
      head1[FIRST + k] = { v: k === i ? `${Number(month.slice(5))}월` : '', s: S.header };
      const d = parseDate(dates[k]);
      head2[FIRST + k] = { v: `${d.getDate()}\n${off.has(dates[k]) ? (why[dates[k]] === '휴강' ? '휴강' : '공휴') : makeupFor(program, dates[k]) ? '보강' : WEEKDAYS[d.getDay()]}`, s: off.has(dates[k]) ? S.off : S.header };
    }
    if (j - i > 1) merges.push(`${colName(FIRST + i)}3:${colName(FIRST + j - 1)}3`);
    i = j;
  }
  head1[totalCol] = { v: '출석', s: S.header };
  head2[totalCol] = { v: `/ ${heldCount}회`, s: S.header };
  rows[2] = head1;
  rows[3] = head2;

  const genderNo = genderNumbers(members);
  members.forEach((mb, n) => {
    const row = [
      { v: hasGender ? genderNo.get(mb) : n + 1, s: S.center },
      { v: mb.name + (mb.removed ? ' (취소)' : '') + (mb.paid === '미납' ? ' (미납)' : '') + (mb.extra ? ' *' : ''), s: S.left },
      ...(hasGender ? [{ v: mb.gender || '', s: S.center }] : []),
      { v: dup.has(mb.name) ? mb.last4 : '', s: S.center },
      ...(hasKind ? [{ v: mb.kind || '', s: S.center }] : []),
      { v: monthLabel(joinedOf(mb)), s: S.center },
    ];
    let total = 0;
    dates.forEach((d, k) => {
      const present = !!getRecord(d, mb.id);
      if (present) total++;
      row[FIRST + k] = off.has(d) && !present ? { v: '', s: S.off } : { v: present ? '○' : '', s: S.mark };
    });
    row[totalCol] = { v: total, s: S.total };
    rows.push(row);
  });

  const sum = lead.map((_, i) => ({ v: i === 1 ? '출석 인원' : '', s: S.header }));
  dates.forEach((d, k) => {
    sum[FIRST + k] = { v: members.filter((mb) => getRecord(d, mb.id)).length, s: S.total };
  });
  sum[totalCol] = { v: '', s: S.header };
  rows.push(sum);

  if (members.some((x) => x.extra)) rows.push([], [{ v: '* 표시: 명단에 없어 출석 체크 화면에서 추가된 분', s: S.info }]);
  // 대기자 목록 (명단 엑셀에서 불러온 것)
  const waits = p.waitlist || [];
  if (waits.length) {
    rows.push([], [{ v: `대기자 ${waits.length}명 — 빈자리가 생기면 같은 성별 순번대로`, s: S.title }]);
    rows.push(['순번', '이름', ...(hasGender ? ['성별'] : []), '구분'].map((v) => ({ v, s: S.header })));
    for (const w of waits) rows.push([
      { v: w.order === 999 ? '' : `대기${w.order}`, s: S.center },
      { v: w.name, s: S.left },
      ...(hasGender ? [{ v: w.gender || '', s: S.center }] : []),
      { v: w.kind || '', s: S.center },
    ]);
  }
  if (!dates.length) rows.push([], [{ v: '※ 수업 요일이 설정되지 않았습니다. 관리 > 프로그램에서 요일을 선택하면 날짜 칸이 만들어집니다.', s: S.info }]);

  const heights = [];
  heights[0] = 28;
  heights[3] = 32;
  return {
    name: program,
    rows,
    merges,
    heights,
    cols: [5, 11, ...(hasGender ? [5] : []), 6, ...(hasKind ? [6] : []), 6, ...dates.map(() => 4.5), 6],
    freeze: [FIRST, 4],
    print: true,
    printTitleRows: 4,
  };
}

/** 출석부 엑셀 Blob. 숨김 시트에 이 기기의 전체 기록이 백업으로 함께 들어간다. */
/**
 * startMonth 가 'quarter' 이면 수업마다 자기 분기(3개월)로 만든다.
 * (수업마다 분기가 다를 수 있음: 1~3월, 12~2월 …)
 */
export function buildBook(programs, startMonth, months) {
  const sheets = programs.map((p) =>
    startMonth === 'quarter' ? programSheet(p, quarterOf(p).start, 3) : programSheet(p, startMonth, months));
  sheets.push(backupSheet(exportData()));
  return writeXlsx(sheets);
}

/**
 * 웰빙댄스처럼 반이 여러 개인 수업의 명단 양식 ('한 사람 한 줄').
 * 반 칸: 수강 / 대기N / 취소 (목록에서 고름), 성별·구분·납부, 반별현황 시트는 자동 계산.
 * @param {string[]} levels  반 이름 (초급, 중급 …)
 * @param {{name,phone,gender,kind,paid,note,cls:Object<string,string>}[]} people  채워 넣을 사람 (빈 양식이면 [])
 */
export function groupTemplate(levels, people = [], { cap = 40, title = '웰빙댄스' } = {}) {
  const H = (v) => ({ v, s: S.header });
  const C = (v) => ({ v, s: S.center });
  const L = (v) => ({ v, s: S.left });
  const MAXROW = 400;
  const classCols = levels.map((_, i) => colName(5 + i));
  const PAY = colName(6 + levels.length);
  const NOTE = colName(7 + levels.length);
  const countCell = (r) => ({ f: `IF(B${r}="","",COUNTIF(${classCols[0]}${r}:${classCols.at(-1)}${r},"수강"))`, s: S.total });
  const body = people.map((p, i) => [C(i + 1), L(p.name), L(p.phone), C(p.gender), C(p.kind),
    ...levels.map((lv) => C(p.cls[lv] || '')), countCell(i + 2), C(p.paid), L(p.note || '')]);
  // 빈 줄도 미리 만들어 둔다 (번호·수강 반 수 수식)
  for (let r = people.length + 2; r <= Math.max(people.length + 41, 200); r++) {
    body.push([C(r - 1), L(''), L(''), C(''), C(''), ...levels.map(() => C('')), countCell(r), C(''), L('')]);
  }
  const listSheet = {
    name: '전체명단',
    rows: [[H('번호'), H('이름'), H('연락처'), H('성별'), H('구분'), ...levels.map(H), H('수강 반 수'), H('납부'), H('비고')], ...body],
    cols: [6, 10, 16, 6, 7, ...levels.map(() => 8), 10, 7, 24],
    freeze: [2, 1],
    autoFilter: `A1:${NOTE}${MAXROW}`,
    validations: [
      { sqref: `D2:D${MAXROW}`, list: ['남', '여'], strict: true },
      { sqref: `E2:E${MAXROW}`, list: ['신규', '기존'] },
      { sqref: `${classCols[0]}2:${classCols.at(-1)}${MAXROW}`, list: ['수강', '대기1', '대기2', '대기3', '대기4', '대기5', '취소'] },
      { sqref: `${PAY}2:${PAY}${MAXROW}`, list: ['완료', '미납'], strict: true },
    ],
    conditional: [
      // 신규 회원은 초급반만: 초급(첫 반) 말고 다른 반에 무엇이든 적으면 빨간 칸 (가장 먼저 검사)
      ...(levels.length > 1 ? [{ sqref: `${classCols[1]}2:${classCols.at(-1)}${MAXROW}`, rules: [{ expression: `AND($E2="신규",${classCols[1]}2<>"")`, dxf: DXF.redFill }] }] : []),
      { sqref: `${classCols[0]}2:${classCols.at(-1)}${MAXROW}`, rules: [{ equal: '수강', dxf: DXF.green }, { beginsWith: '대기', dxf: DXF.yellow }, { equal: '취소', dxf: DXF.gray }] },
      { sqref: `${PAY}2:${PAY}${MAXROW}`, rules: [{ equal: '미납', dxf: DXF.red }] },
    ],
  };
  const rng = (col) => `'전체명단'!$${col}$2:$${col}$${MAXROW}`;
  const statusSheet = {
    name: '반별현황',
    rows: [
      [H('정원 →'), H('남'), H('여'), { v: '← 정원을 바꾸려면 아래 숫자를 고치세요', s: S.info }],
      [H('정원'), C(cap), C(cap)],
      [],
      ['반', '수강 남', '수강 여', '빈자리 남', '빈자리 여', '대기 남', '대기 여', '미납', '취소'].map(H),
      ...levels.map((lv, i) => {
        const col = classCols[i];
        const r = i + 5;
        return [H(lv),
          { f: `COUNTIFS(${rng('D')},"남",${rng(col)},"수강")`, s: S.center },
          { f: `COUNTIFS(${rng('D')},"여",${rng(col)},"수강")`, s: S.center },
          { f: `MAX(0,$B$2-B${r})`, s: S.total },
          { f: `MAX(0,$C$2-C${r})`, s: S.total },
          { f: `COUNTIFS(${rng('D')},"남",${rng(col)},"대기*")`, s: S.center },
          { f: `COUNTIFS(${rng('D')},"여",${rng(col)},"대기*")`, s: S.center },
          { f: `COUNTIFS(${rng(col)},"수강",${rng(PAY)},"미납")`, s: S.center },
          { f: `COUNTIF(${rng(col)},"취소")`, s: S.center }];
      }),
      [],
      [{ v: '※ 이 시트는 [전체명단]을 보고 자동으로 계산됩니다. 정원 숫자만 고칠 수 있어요.', s: S.info }],
    ],
    cols: [10, 9, 9, 10, 10, 9, 9, 8, 8],
  };
  const guideSheet = {
    name: '안내',
    rows: [
      [{ v: `${title} 명단 양식`, s: S.title }],
      [],
      ...[
        '1. [전체명단]에 한 분당 한 줄씩 적습니다. 여러 반을 들어도 한 줄입니다.',
        `2. 반 칸(${levels.join('·')})은 칸을 눌러 목록에서 고릅니다: 수강 / 대기1, 대기2… / 취소`,
        '   - 대기 순번은 남녀 따로 매깁니다. 5번보다 크면 "대기12"처럼 직접 적어도 됩니다.',
        '   - 칸 색이 자동으로 바뀝니다: 수강 = 초록, 대기 = 노랑, 취소 = 회색',
        `3. 신규 회원은 ${levels[0]}반에만 적습니다. 신규인데 다른 반 칸에 적으면 칸이 빨갛게 표시됩니다.`,
        '   성별(남/여)과 납부(완료/미납)도 목록에서 고릅니다. 미납은 빨간 글씨로 보입니다.',
        '4. "수강 반 수"는 자동으로 세어집니다. 직접 적지 마세요.',
        '5. [반별현황] 시트에서 반마다 수강 인원, 빈자리, 대기, 미납을 바로 볼 수 있습니다.',
        '6. 다 적었으면 출석부 앱 [관리] → [명단 엑셀 불러오기]로 이 파일을 넣습니다.',
        '   - 취소하신 분이 있으면 불러올 때 "이 파일로 명단 바꾸기"를 고르세요.',
      ].map((t) => [L(t)]),
    ],
    cols: [95],
  };
  return writeXlsx([guideSheet, listSheet, statusSheet]);
}

/** 담당자용 빈 명단 양식 */
export function rosterTemplate() {
  return writeXlsx([
    {
      name: '명단',
      rows: [
        [{ v: '이름', s: S.header }, { v: '전화번호', s: S.header }, { v: '프로그램명', s: S.header }],
        [{ v: '홍길동', s: S.left }, { v: '010-0000-1234', s: S.left }, { v: '노래교실', s: S.left }],
        [{ v: '김영희', s: S.left }, { v: '010-0000-5678', s: S.left }, { v: '줌바댄스', s: S.left }],
        [],
        [{ v: '※ 예시 두 줄은 지우고 입력하세요. 한 분이 여러 프로그램을 들으면 프로그램마다 한 줄씩 적습니다.', s: S.info }],
        [{ v: '※ 생년월일·금액·결제 칸이 있어도 괜찮습니다. 출석부는 이름·전화번호·프로그램명만 읽습니다.', s: S.info }],
      ],
      cols: [14, 18, 18],
    },
  ]);
}

/** 수업 하나의 현재 명단 (명단 양식과 같은 모양) */
export function rosterSheet(program) {
  const members = membersOf(program);
  const dup = duplicateNames(members);
  const waits = state.programs[program]?.waitlist || [];
  const hasGender = members.some((m) => m.gender);
  const ordered = hasGender ? sortByGender(members) : members;
  const no = genderNumbers(ordered);
  const head = (cells) => cells.map((v) => ({ v, s: S.header }));
  return writeXlsx([
    {
      name: program,
      rows: [
        head(['번호', '이름', '전화번호 뒷자리', '프로그램명', '비고']),
        ...ordered.map((m, i) => [
          { v: hasGender ? no.get(m) : i + 1, s: S.center },
          { v: m.name, s: S.left },
          { v: m.last4, s: S.center },
          { v: program, s: S.left },
          { v: [m.gender, m.kind, m.paid === '미납' && '미납', m.extra && '명단 외 추가', dup.has(m.name) && '동명이인'].filter(Boolean).join(' · '), s: S.left },
        ]),
        // 같은 파일 아래쪽에 대기자 명단
        ...(waits.length ? [
          [],
          [{ v: `대기자 ${waits.length}명`, s: S.title }],
          head(['순번', '이름', '전화번호 뒷자리', '프로그램명', '비고']),
          ...waits.map((w) => [
            { v: w.order === 999 ? '' : `대기${w.order}`, s: S.center },
            { v: w.name, s: S.left },
            { v: w.last4, s: S.center },
            { v: program, s: S.left },
            { v: [w.gender, w.kind].filter(Boolean).join(' · '), s: S.left },
          ]),
        ] : []),
      ],
      cols: [6, 14, 16, 18, 18],
      freeze: [0, 1],
    },
  ]);
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
