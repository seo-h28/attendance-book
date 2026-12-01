// 웰빙댄스 예시 파일 2개를 만든다 (가짜 이름·가짜 번호).
//   1) 웰빙댄스_명단양식_예시.xlsx  : 담당자가 입력하는 '한 사람 한 줄' 명단 양식
//   2) 웰빙댄스_반별출석부_예시.xlsx : 위 명단에서 뽑은 반별 출석부 (전화번호 뒷 4자리)
// 실행: node tools/make_wellbeing_example.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { writeXlsx, S, DXF, colName } from '../js/xlsx.js';
import { holidayName } from '../js/holidays.js';

const outDir = fileURLToPath(new URL('../예시/', import.meta.url));
mkdirSync(outDir, { recursive: true });

/* ---------- 가짜 명단 ---------- */
const CLASSES = [
  { name: '초급', days: [1, 3], time: '10:00-11:30', teacher: '김하늘' },
  { name: '중급', days: [2, 4], time: '10:00-11:30', teacher: '김하늘' },
  { name: '고급', days: [1, 5], time: '13:30-15:00', teacher: '이바다' },
  { name: '종합', days: [3], time: '14:00-15:30', teacher: '이바다' },
  { name: '동아리', days: [6], time: '10:00-12:00', teacher: '동아리 자율' },
];
const CAP = { 남: 40, 여: 40 };

let seed = 20261201;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rand() * a.length)];
const SUR = [...'김이박최정강조윤장임한오서신권황안송류홍'];
const MALE = ['철수', '영수', '만수', '광호', '상철', '정기', '용호', '병기', '동수', '재원'];
const FEMALE = ['미자', '영희', '순자', '옥순', '정숙', '영자', '말순', '춘자', '경자', '명숙'];

const people = [];
const seen = new Set();
while (people.length < 176) {
  const g = people.length % 2 ? '여' : '남';
  const name = pick(SUR) + pick(g === '남' ? MALE : FEMALE);
  if (seen.has(name)) continue;
  seen.add(name);
  const n = 1001 + people.length;
  people.push({ name, phone: `010-0000-${n}`, gender: g, kind: rand() < 0.35 ? '신규' : '기존', classes: {}, paid: rand() < 0.94 ? '완료' : '미납', note: '' });
}
// 반 칸: 수강 / 대기N / 취소 / 빈칸. 한 사람이 여러 반을 들을 수 있다.
// 추첨처럼: 반·성별마다 정원(40)까지만 수강, 넘치면 대기 순번
const waitNo = {};
const taken = {};
const toWait = (c, p) => {
  const k = `${c.name}|${p.gender}`;
  waitNo[k] = (waitNo[k] || 0) + 1;
  return `대기${waitNo[k]}`;
};
for (const p of people) {
  for (const c of CLASSES) {
    const k = `${c.name}|${p.gender}`;
    const r = p === people[2] ? 0 : rand(); // people[2]: 다섯 반 모두 수강하는 분 예시
    let v = '';
    if (r < 0.5) {
      if ((taken[k] || 0) < CAP[p.gender] - (c.name === '종합' ? 3 : 0)) { taken[k] = (taken[k] || 0) + 1; v = '수강'; }
      else v = toWait(c, p);
    } else if (r < 0.53) v = '취소';
    p.classes[c.name] = v;
  }
}
// 다섯 반을 모두 듣는 분 예시
people[2].note = '5개 반 모두 수강';
people[5].note = '초급만 당첨 · 결석 많음';

/* ---------- 1) 명단 양식 ---------- */
const H = (v) => ({ v, s: S.header });
const C = (v) => ({ v, s: S.center });
const L = (v) => ({ v, s: S.left });
const MAXROW = 400; // 300명까지 서식·목록이 미리 들어감
const classCols = CLASSES.map((_, i) => colName(5 + i)); // F~J
const K = colName(5 + CLASSES.length); // 수강 반 수
const PAY = colName(6 + CLASSES.length); // 납부
const NOTE = colName(7 + CLASSES.length); // 비고

const header = [H('번호'), H('이름'), H('연락처'), H('성별'), H('구분'), ...CLASSES.map((c) => H(c.name)), H('수강 반 수'), H('납부'), H('비고')];
const body = people.map((p, i) => [
  C(i + 1), L(p.name), L(p.phone), C(p.gender), C(p.kind),
  ...CLASSES.map((c) => C(p.classes[c.name])),
  { f: `COUNTIF(${classCols[0]}${i + 2}:${classCols.at(-1)}${i + 2},"수강")`, s: S.total },
  C(p.paid), L(p.note),
]);
// 빈 줄에도 '수강 반 수' 수식을 미리 넣어 둔다
for (let r = people.length + 2; r <= people.length + 41; r++) {
  body.push([C(r - 1), L(''), L(''), C(''), C(''), ...CLASSES.map(() => C('')), { f: `IF(B${r}="","",COUNTIF(${classCols[0]}${r}:${classCols.at(-1)}${r},"수강"))`, s: S.total }, C(''), L('')]);
}

const listSheet = {
  name: '전체명단',
  rows: [header, ...body],
  cols: [6, 10, 16, 6, 7, ...CLASSES.map(() => 8), 10, 7, 24],
  freeze: [2, 1],
  autoFilter: `A1:${NOTE}${MAXROW}`,
  validations: [
    { sqref: `D2:D${MAXROW}`, list: ['남', '여'], strict: true },
    { sqref: `E2:E${MAXROW}`, list: ['신규', '기존'] },
    { sqref: `${classCols[0]}2:${classCols.at(-1)}${MAXROW}`, list: ['수강', '대기1', '대기2', '대기3', '대기4', '대기5', '취소'] },
    { sqref: `${PAY}2:${PAY}${MAXROW}`, list: ['완료', '미납'], strict: true },
  ],
  conditional: [
    { sqref: `${classCols[0]}2:${classCols.at(-1)}${MAXROW}`, rules: [{ equal: '수강', dxf: DXF.green }, { beginsWith: '대기', dxf: DXF.yellow }, { equal: '취소', dxf: DXF.gray }] },
    { sqref: `${PAY}2:${PAY}${MAXROW}`, rules: [{ equal: '미납', dxf: DXF.red }] },
  ],
};

const R = `'전체명단'!`;
const rng = (col) => `${R}$${col}$2:$${col}$${MAXROW}`;
const statusRows = CLASSES.map((c, i) => {
  const col = classCols[i];
  const r = i + 4; // 4행부터
  return [
    { v: c.name, s: S.header },
    { f: `COUNTIFS(${rng('D')},"남",${rng(col)},"수강")`, s: S.center },
    { f: `COUNTIFS(${rng('D')},"여",${rng(col)},"수강")`, s: S.center },
    { f: `MAX(0,$B$2-B${r})`, s: S.total },
    { f: `MAX(0,$C$2-C${r})`, s: S.total },
    { f: `COUNTIFS(${rng('D')},"남",${rng(col)},"대기*")`, s: S.center },
    { f: `COUNTIFS(${rng('D')},"여",${rng(col)},"대기*")`, s: S.center },
    { f: `COUNTIFS(${rng(col)},"수강",${rng(PAY)},"미납")`, s: S.center },
    { f: `COUNTIF(${rng(col)},"취소")`, s: S.center },
  ];
});
const statusSheet = {
  name: '반별현황',
  rows: [
    [{ v: '정원 →', s: S.header }, { v: '남', s: S.header }, { v: '여', s: S.header }, { v: '← 정원을 바꾸려면 아래 숫자를 고치세요', s: S.info }],
    [{ v: '정원', s: S.header }, C(CAP.남), C(CAP.여)],
    [],
    ['반', '수강 남', '수강 여', '빈자리 남', '빈자리 여', '대기 남', '대기 여', '미납', '취소'].map(H),
  ].concat(statusRows).concat([
    [],
    [{ v: '※ 이 시트는 [전체명단]을 보고 자동으로 계산됩니다. 직접 입력하지 마세요. (정원 숫자만 고칠 수 있어요)', s: S.info }],
  ]),
  cols: [10, 9, 9, 10, 10, 9, 9, 8, 8],
};
// 수식 행 번호 보정: statusRows 는 5행부터 (0:정원→ 1:정원 2:빈줄 3:제목)
statusSheet.rows.slice(4, 4 + CLASSES.length).forEach((row, i) => {
  const r = i + 5;
  row[3] = { f: `MAX(0,$B$2-B${r})`, s: S.total };
  row[4] = { f: `MAX(0,$C$2-C${r})`, s: S.total };
});
statusSheet.conditional = [{ sqref: 'D5:E9', rules: [{ equal: 0, dxf: DXF.gray }] }];

const guideSheet = {
  name: '안내',
  rows: [
    [{ v: '웰빙댄스 명단 양식 (예시)', s: S.title }],
    [],
    [L('1. [전체명단]에 한 분당 한 줄씩 적습니다. 여러 반을 들어도 한 줄입니다.')],
    [L('2. 반 칸(초급~동아리)은 칸을 눌러 목록에서 고릅니다: 수강 / 대기1, 대기2… / 취소')],
    [L('   - 대기 순번이 5번보다 크면 "대기12"처럼 직접 적어도 됩니다.')],
    [L('   - 칸 색이 자동으로 바뀝니다: 수강 = 초록, 대기 = 노랑, 취소 = 회색')],
    [L('3. 성별(남/여)과 납부(완료/미납)도 목록에서 고릅니다. 미납은 빨간 글씨로 보입니다.')],
    [L('4. "수강 반 수"는 자동으로 세어집니다. 직접 적지 마세요.')],
    [L('5. [반별현황] 시트에서 반마다 수강 인원, 빈자리, 대기 인원, 미납을 바로 볼 수 있습니다.')],
    [L('6. 한 반만 보고 싶으면: 제목 줄의 ▼ 단추(필터) → 예) 초급 → "수강"만 체크')],
    [],
    [L('※ 반별 출석부는 출석부 앱에서 이 파일을 불러오면 자동으로 만들어집니다.')],
    [L('※ 예시의 이름과 전화번호는 모두 가짜입니다.')],
  ],
  cols: [90],
};

writeFileSync(outDir + '웰빙댄스_명단양식_예시.xlsx', Buffer.from(await writeXlsx([guideSheet, listSheet, statusSheet]).arrayBuffer()));

/* ---------- 2) 반별 출석부 (명단에서 뽑은 결과 예시) ---------- */
const MONTH = '2026-12';
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const datesOf = (c) => {
  const out = [];
  for (let d = 1; d <= 31; d++) {
    const dt = new Date(2026, 11, d);
    if (dt.getMonth() !== 11) break;
    if (c.days.includes(dt.getDay())) out.push(dt);
  }
  return out;
};
const key = (dt) => `${MONTH}-${String(dt.getDate()).padStart(2, '0')}`;

function bookSheet(c) {
  const dates = datesOf(c);
  const off = dates.map((d) => holidayName(key(d)));
  const held = off.filter((x) => !x).length;
  const enrolled = people.filter((p) => p.classes[c.name] === '수강');
  const waiting = people
    .filter((p) => p.classes[c.name].startsWith('대기'))
    .sort((a, b) => a.gender.localeCompare(b.gender) || Number(a.classes[c.name].slice(2)) - Number(b.classes[c.name].slice(2)));
  const FIRST = 5; // 번호, 이름, 성별, 연락처, 구분
  const last = colName(FIRST + dates.length);
  const rows = [];
  rows.push([{ v: `웰빙댄스 ${c.name}반 출석부 (2026년 12월)`, s: S.title }]);
  const men = enrolled.filter((p) => p.gender === '남').length;
  rows.push([{ v: `${c.days.map((d) => WD[d]).join('·')} ${c.time}  /  ${c.teacher} 강사  /  수강 ${enrolled.length}명 (남 ${men} · 여 ${enrolled.length - men})  /  수업 ${held}회` + (dates.length - held ? ` (공휴일 ${dates.length - held}회 제외)` : ''), s: S.info }]);
  rows.push([H('번호'), H('이름'), H('성별'), H('연락처'), H('구분'),
    ...dates.map((d, i) => ({ v: `${d.getDate()}\n${off[i] ? '공휴' : WD[d.getDay()]}`, s: off[i] ? S.off : S.header })), H('출석')]);
  let n = 0;
  for (const g of ['남', '여']) {
    for (const p of enrolled.filter((x) => x.gender === g).sort((a, b) => a.name.localeCompare(b.name, 'ko'))) {
      n++;
      const r = rows.length + 1;
      rows.push([C(n), L(p.name + (p.paid === '미납' ? ' (미납)' : '')), C(p.gender), C(p.phone.slice(-4)), C(p.kind),
        ...dates.map((_, i) => (off[i] ? { v: '', s: S.off } : { v: '', s: S.mark })),
        { f: `COUNTIF(${colName(FIRST)}${r}:${colName(FIRST + dates.length - 1)}${r},"○")`, s: S.total }]);
    }
  }
  rows.push([]);
  rows.push([{ v: `대기자 (${waiting.length}명) — 빈자리가 생기면 같은 성별 순번대로`, s: S.title }]);
  rows.push([H('순번'), H('이름'), H('성별'), H('연락처'), H('구분')]);
  for (const p of waiting) rows.push([C(p.classes[c.name]), L(p.name), C(p.gender), C(p.phone.slice(-4)), C(p.kind)]);
  return {
    name: c.name,
    rows,
    merges: [`A1:${last}1`, `A2:${last}2`],
    heights: [28, undefined, 32],
    cols: [5, 12, 5, 7, 6, ...dates.map(() => 4.5), 6],
    freeze: [2, 3],
    print: true,
    printTitleRows: 3,
  };
}

writeFileSync(outDir + '웰빙댄스_반별출석부_예시.xlsx', Buffer.from(await writeXlsx(CLASSES.map(bookSheet)).arrayBuffer()));
console.log('만듦:', outDir);
