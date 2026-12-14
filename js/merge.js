// 국가 사이트(서비스 입금관리) 자료 합치기
//   엑셀2 '서비스접수및입금목록' (프로그램마다 한 파일, 전화번호 없음)
// + 엑셀3 '대상자목록'           (전화번호 있음, 프로그램 없음)
// → 이름(동명이인은 성별·생일)으로 맞춰 한 장으로.
// 이 도구는 파일을 합쳐 내려주기만 하고, 앱(기기)에는 아무것도 저장하지 않는다.
import { S, writeXlsx } from './xlsx.js';

const clean = (v) => String(v ?? '').replace(/\s+/g, '');

/** 엑셀 날짜 번호(46000 등)나 '2026.12.3' 같은 글자를 '2026-12-03' 으로 */
export function toDate(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v))) {
    const n = Number(v);
    if (n > 20000 && n < 80000) {
      const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 864e5);
      return d.toISOString().slice(0, 10);
    }
  }
  const s = String(v).trim();
  const m = s.match(/^(\d{4})[-./년\s]*(\d{1,2})[-./월\s]*(\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  const m8 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m8) return `${m8[1]}-${m8[2]}-${m8[3]}`;
  return s;
}

const normGender = (v) => {
  const c = clean(v);
  if (/^(남|남자|남성|m)$/i.test(c)) return '남';
  if (/^(여|여자|여성|f)$/i.test(c)) return '여';
  return c;
};

const normPhone = (v) => {
  const d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 10 && d.startsWith('10')) return normPhone('0' + d); // 엑셀이 앞 0 을 지운 경우
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return d.startsWith('02') ? `02-${d.slice(2, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return String(v ?? '').trim();
};

/** 위쪽 15줄에서 제목 줄 찾기: 필요한 칸 이름들이 들어 있는 줄 */
function findTable(sheets, wanted) {
  for (const sh of sheets) {
    if (sh.hidden) continue;
    for (let r = 0; r < Math.min(sh.rows.length, 15); r++) {
      const cells = (sh.rows[r] || []).map(clean);
      const cols = {};
      for (const [key, re] of Object.entries(wanted)) cols[key] = cells.findIndex((c) => re.test(c));
      if (cols.name >= 0) return { rows: sh.rows.slice(r + 1), cols };
    }
  }
  return null;
}

/** 엑셀3 대상자목록 → [{name, birth, gender, phone}] */
export function parsePeople(sheets) {
  const t = findTable(sheets, {
    name: /^(이용자명|대상자명|성명|이름)$/,
    birth: /^(생일|생년월일)$/,
    gender: /^성별$/,
    tel: /^(전화번호|전화|일반전화)$/,
    mobile: /^(휴대전화|휴대폰|핸드폰|휴대폰번호|연락처)$/,
  });
  if (!t) throw new Error('대상자목록에서 "이용자명" 칸을 찾지 못했어요.');
  const get = (row, k) => (t.cols[k] >= 0 ? row[t.cols[k]] : '');
  return t.rows
    .filter((row) => clean(get(row, 'name')))
    .map((row) => ({
      name: clean(get(row, 'name')),
      birth: toDate(get(row, 'birth')),
      gender: normGender(get(row, 'gender')),
      phone: normPhone(get(row, 'mobile')) || normPhone(get(row, 'tel')),
    }));
}

/** 엑셀2 입금목록 → [{name, birth, gender, applied, fee, paidDate, paidAmount, method, refundDate, refunded}] */
export function parsePayments(sheets) {
  const t = findTable(sheets, {
    name: /^(대상자명|이용자명|성명|이름)$/,
    birth: /^(생년월일|생일)$/,
    gender: /^성별$/,
    applied: /^(접수일자|접수일)$/,
    fee: /^(프로그램요금|요금)$/,
    paidDate: /^(입금일자|입금일)$/,
    paidAmount: /^(입금금액|입금액)$/,
    method: /^(결제구분|결제방법)$/,
    refundDate: /^(환불일자|환불일)$/,
    refunded: /^(환불여부)$/,
  });
  if (!t) throw new Error('입금목록에서 "대상자명" 칸을 찾지 못했어요.');
  const get = (row, k) => (t.cols[k] >= 0 ? row[t.cols[k]] : '');
  return t.rows
    .filter((row) => clean(get(row, 'name')))
    .map((row) => ({
      name: clean(get(row, 'name')),
      birth: toDate(get(row, 'birth')),
      gender: normGender(get(row, 'gender')),
      applied: toDate(get(row, 'applied')),
      fee: get(row, 'fee'),
      paidDate: toDate(get(row, 'paidDate')),
      paidAmount: get(row, 'paidAmount'),
      method: String(get(row, 'method') ?? '').trim(),
      refundDate: toDate(get(row, 'refundDate')),
      refunded: String(get(row, 'refunded') ?? '').trim(),
    }));
}

/** 엑셀1 프로그램목록 → ['노래교실 수요반(26.9~12)', …] */
export function parseProgramList(sheets) {
  const t = findTable(sheets, { name: /^(프로그램|프로그램명)$/ });
  if (!t) throw new Error('프로그램목록에서 "프로그램" 칸을 찾지 못했어요.');
  return t.rows.map((r) => String(r[t.cols.name] ?? '').trim()).filter(Boolean);
}

/** '노래교실 수요반(26.9~12)' → '노래교실 수요반' (기간 괄호를 뺀 이름) */
export const subjectOf = (program) => program.replace(/\s*\([^)]*\)\s*$/, '').trim() || program;

/**
 * 입금목록 한 줄에 맞는 대상자 찾기: 이름 → (여러 명이면) 성별 → 생일
 * @returns {{person, note}}
 */
function matchPerson(pay, byName) {
  let cands = byName.get(pay.name) || [];
  if (!cands.length) return { person: null, note: '대상자목록에 없음' };
  if (cands.length > 1 && pay.gender) {
    const g = cands.filter((p) => p.gender === pay.gender);
    if (g.length) cands = g;
  }
  if (cands.length > 1 && pay.birth) {
    const b = cands.filter((p) => p.birth === pay.birth);
    if (b.length) cands = b;
  }
  if (cands.length > 1) return { person: null, note: `동명이인 ${cands.length}명 — 확인 필요 (${cands.map((p) => p.phone.slice(-4)).join(', ')})` };
  return { person: cands[0], note: '' };
}

/**
 * @param {{program:string, subject:string, payments:object[]}[]} groups  입금목록 파일들
 * @param {object[]} people  대상자목록
 */
export function mergeRows(groups, people) {
  const byName = new Map();
  for (const p of people) {
    if (!byName.has(p.name)) byName.set(p.name, []);
    byName.get(p.name).push(p);
  }
  const rows = [];
  for (const g of groups) {
    for (const pay of g.payments) {
      const { person, note } = matchPerson(pay, byName);
      rows.push({
        subject: g.subject, program: g.program, name: pay.name,
        birth: pay.birth || person?.birth || '', gender: pay.gender || person?.gender || '',
        phone: person?.phone || '', applied: pay.applied, fee: pay.fee,
        paidDate: pay.paidDate, paidAmount: pay.paidAmount, method: pay.method,
        refundDate: pay.refundDate, refunded: pay.refunded, note,
      });
    }
  }
  return rows;
}

const COLUMNS = [
  ['번호', 5], ['과목명', 16], ['이름', 9], ['생년월일', 11], ['성별', 5], ['휴대전화', 14],
  ['프로그램명', 24], ['프로그램요금', 10], ['접수일자', 11], ['입금일자', 11], ['입금금액', 10],
  ['결제구분', 8], ['환불일자', 11], ['환불여부', 8], ['확인', 26],
];

export function mergedWorkbook(rows) {
  const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? v : Number(v));
  const body = rows.map((r, i) => [
    { v: i + 1, s: S.center }, { v: r.subject, s: S.left }, { v: r.name, s: S.left }, { v: r.birth, s: S.center },
    { v: r.gender, s: S.center }, { v: r.phone, s: S.center }, { v: r.program, s: S.left }, { v: num(r.fee), s: S.center },
    { v: r.applied, s: S.center }, { v: r.paidDate, s: S.center }, { v: num(r.paidAmount), s: S.center },
    { v: r.method, s: S.center }, { v: r.refundDate, s: S.center }, { v: r.refunded, s: S.center },
    { v: r.note, s: r.note ? S.off : S.left },
  ]);
  return writeXlsx([{
    name: '합친목록',
    rows: [COLUMNS.map(([t]) => ({ v: t, s: S.header })), ...body],
    cols: COLUMNS.map(([, w]) => w),
    freeze: [3, 1],
    autoFilter: `A1:O${rows.length + 1}`,
  }]);
}

/** 어떤 파일인지 칸 제목으로 알아낸다: 'payments' | 'people' | 'programs' | null */
export function detectKind(sheets) {
  for (const sh of sheets) {
    for (const row of sh.rows.slice(0, 15)) {
      const cells = (row || []).map(clean);
      const has = (re) => cells.some((c) => re.test(c));
      if (has(/^(대상자명|이용자명|성명|이름)$/) && has(/^(입금일자|입금금액|입금일|입금액|프로그램요금)$/)) return 'payments';
      if (has(/^(이용자명|대상자명|성명|이름)$/) && has(/^(휴대전화|휴대폰|핸드폰|전화번호|연락처)$/)) return 'people';
      if (has(/^(프로그램|프로그램명)$/) && has(/^(요금구분|기간)$/)) return 'programs';
    }
  }
  return null;
}
