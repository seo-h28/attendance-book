// 엑셀 명단 → {프로그램: [{name, last4}]}
// 접수 명단(이름/전화번호/프로그램명/생년월일/금액/결제)에서 이름·전화번호·프로그램명만 읽는다.
import { readXlsx, readCsv } from './xlsx.js';

export const BACKUP_SHEET = '_data';
const BACKUP_MARK = 'CHULSEOKBU-BACKUP-V1';

const clean = (v) => String(v ?? '').replace(/\s+/g, '');
const NAME_RE = /^(이름|성명|성함|회원명|이용자명|참가자명|수강생명?|대상자명?)$/;
const PHONE_RE = /(전화|연락처|핸드폰|휴대폰|휴대전화|폰번호)/;
const PROGRAM_RE = /^(프로그램명?|강좌명?|수업명?|과목명?|신청프로그램)$/;
const SKIP_NAME_RE = /^(합계|소계|총계|계|비고|이름|성명|번호|no\.?)$/i;
// 웰빙댄스처럼 '한 사람 한 줄 + 반마다 칸' 양식: 반 칸에 수강 / 대기N / 취소
const STATUS_RE = /^(수강|대기\s*\d*|취소)$/;
const GENDER_RE = /^(성별|남녀|남\/여)$/;
const KIND_RE = /^(구분|신청구분|신규\/기존)$/;
const PAY_RE = /^(납부|결제|수납|납부여부|결제여부|수납여부)$/;
const normGender = (v) => (/^(남|남자|남성|m)$/i.test(clean(v)) ? '남' : /^(여|여자|여성|f)$/i.test(clean(v)) ? '여' : '');
const normPaid = (v) => {
  const c = clean(v);
  if (!c) return '';
  return /^(완료|납부|o|y|yes|ㅇ|완납|수납)$/i.test(c) ? '완료' : /^(미납|x|n|no|ㄴ)$/i.test(c) ? '미납' : c;
};

export async function readFile(file) {
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) return readCsv(buf, file.name);
  if (/\.xls$/i.test(file.name)) throw new Error('예전 엑셀 형식(.xls)입니다. 엑셀에서 "다른 이름으로 저장 → Excel 통합 문서(.xlsx)"로 저장한 뒤 다시 불러와 주세요.');
  return readXlsx(buf);
}

/** 이 앱이 내보낸 출석부 파일이면 안에 든 백업 데이터를 꺼낸다 */
export function findBackup(sheets) {
  const sh = sheets.find((s) => s.name === BACKUP_SHEET);
  if (!sh || sh.rows[0]?.[0] !== BACKUP_MARK) return null;
  const json = sh.rows.slice(1).map((r) => r[0] ?? '').join('');
  return JSON.parse(json);
}

export function backupSheet(data) {
  const json = JSON.stringify(data);
  const rows = [[BACKUP_MARK]];
  for (let i = 0; i < json.length; i += 30000) rows.push([json.slice(i, i + 30000)]);
  return { name: BACKUP_SHEET, rows, hidden: true };
}

function programFromSheetName(name) {
  return name.replace(/\s*\([^)]*\)\s*$/, '').trim() || name.trim();
}

function last4Of(phone) {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : '';
}

function findHeader(rows) {
  for (let r = 0; r < Math.min(rows.length, 20); r++) {
    const row = rows[r] || [];
    const cells = row.map(clean);
    let name = cells.findIndex((c) => NAME_RE.test(c));
    if (name < 0) name = cells.findIndex((c) => c.includes('이름') || c.includes('성명'));
    const phone = cells.findIndex((c) => PHONE_RE.test(c));
    const program = cells.findIndex((c) => PROGRAM_RE.test(c));
    if (name >= 0 || phone >= 0) {
      // 이름 칸 제목이 비어 있는 출석부 양식: 전화번호 바로 왼쪽 칸을 이름으로 본다
      if (name < 0) name = phone - 1;
      if (name < 0) continue;
      return { row: r, name, phone, program };
    }
  }
  return null;
}

/** 제목 줄에서 반 칸(값이 대부분 수강/대기N/취소인 칸)을 찾는다 */
function findClassColumns(rows, h) {
  const header = rows[h.row] || [];
  const body = rows.slice(h.row + 1);
  const cols = [];
  header.forEach((title, c) => {
    const t = String(title ?? '').trim();
    if (!t || c === h.name || c === h.phone) return;
    const vals = body.map((r) => clean(r[c])).filter(Boolean);
    if (vals.length && vals.filter((v) => STATUS_RE.test(v)).length / vals.length >= 0.6) cols.push({ c, name: t });
  });
  return cols;
}

/** '한 사람 한 줄' 양식 읽기: 반마다 수강자 명단과 대기자 명단 */
function parseWide(sh, h, classCols, roster, waitlists, notes, newbies) {
  const header = (sh.rows[h.row] || []).map(clean);
  const g = header.findIndex((c) => GENDER_RE.test(c));
  const k = header.findIndex((c) => KIND_RE.test(c));
  const pay = header.findIndex((c) => PAY_RE.test(c));
  let people = 0;
  // 반 순서를 엑셀 칸 순서대로 (초급, 중급, …)
  for (const { name: cls } of classCols) {
    roster[cls] ||= [];
    waitlists[cls] ||= []; // 대기자를 모두 지운 반도 '대기 없음'으로 반영되게
  }
  // 신규 회원은 초급반만 (초급이 없으면 첫 번째 반)
  const entry = (classCols.find((x) => clean(x.name) === '초급') || classCols[0]).name;
  for (const row of sh.rows.slice(h.row + 1)) {
    const name = String(row[h.name] ?? '').trim().replace(/\s+/g, ' ');
    if (!name || SKIP_NAME_RE.test(clean(name)) || name.length > 20 || !/[가-힣A-Za-z]/.test(name)) continue;
    const info = {
      name,
      last4: h.phone >= 0 ? last4Of(row[h.phone]) : '',
      gender: g >= 0 ? normGender(row[g]) : '',
      kind: k >= 0 ? String(row[k] ?? '').trim() : '',
      paid: pay >= 0 ? normPaid(row[pay]) : '',
    };
    people++;
    for (const { c, name: cls } of classCols) {
      const v = clean(row[c]);
      if (info.kind === '신규' && cls !== entry && (v === '수강' || v.startsWith('대기'))) {
        newbies.push({ name: info.name, last4: info.last4, cls, status: v, entry });
      }
      if (v === '수강') {
        const list = (roster[cls] ||= []);
        if (!list.some((p) => p.name === info.name && p.last4 === info.last4)) list.push({ ...info });
      } else if (v.startsWith('대기')) {
        (waitlists[cls] ||= []).push({ ...info, order: Number(v.replace(/\D/g, '')) || 999 });
      }
    }
  }
  for (const list of Object.values(waitlists)) list.sort((a, b) => (a.gender || '').localeCompare(b.gender || '') || a.order - b.order);
  if (g < 0) notes.push(`'${sh.name}' 시트: 성별 칸이 없어 남녀 구분을 못 합니다`);
  notes.push(`'${sh.name}' 시트: ${people}명, 반 ${classCols.length}개(${classCols.map((x) => x.name).join(', ')})`);
}

/**
 * @returns {{roster: Object<string, {name:string,last4:string}[]>, notes: string[],
 *            waitlists: Object<string, object[]>, wide: boolean}}
 */
export function parseRoster(sheets) {
  const roster = {};
  const waitlists = {};
  const notes = [];
  let wide = false;
  const newbies = []; // 신규인데 초급 말고 다른 반에 적힌 분
  for (const sh of sheets) {
    if (sh.hidden || sh.name === BACKUP_SHEET) continue;
    const h = findHeader(sh.rows);
    if (!h) {
      if (sh.rows.some((r) => r.some((c) => clean(c)))) notes.push(`'${sh.name}' 시트: 명단이 아니라서 건너뜀`);
      continue;
    }
    const classCols = h.program < 0 ? findClassColumns(sh.rows, h) : [];
    if (classCols.length) {
      wide = true;
      parseWide(sh, h, classCols, roster, waitlists, notes, newbies);
      continue;
    }
    let count = 0;
    let noPhone = 0;
    for (const row of sh.rows.slice(h.row + 1)) {
      let name = String(row[h.name] ?? '').trim();
      if (!name || SKIP_NAME_RE.test(clean(name)) || name.length > 20) continue;
      let last4 = h.phone >= 0 ? last4Of(row[h.phone]) : '';
      // '김미지1311' 처럼 이름 뒤에 뒷자리를 붙여 둔 경우
      const m = name.match(/^(.*?[^\d\s(])\s*\(?(\d{4})\)?$/);
      if (m) {
        name = m[1].trim();
        last4 ||= m[2];
      }
      name = name.replace(/\s+/g, ' ');
      if (!/[가-힣A-Za-z]/.test(name)) continue;
      const program = (h.program >= 0 && String(row[h.program] ?? '').trim()) || programFromSheetName(sh.name);
      const list = (roster[program] ||= []);
      if (list.some((p) => p.name === name && p.last4 === last4)) continue;
      list.push({ name, last4 });
      count++;
      if (!last4) noPhone++;
    }
    if (!count) continue; // 안내문 같은 시트
    else if (noPhone) notes.push(`'${sh.name}' 시트: ${noPhone}명은 전화번호가 없어 뒷자리 구분 불가`);
  }
  // 전화번호가 없는 동명이인은 구분할 수 없으니 알려 준다
  for (const [program, list] of Object.entries(roster)) {
    const sameNames = {};
    for (const p of list) sameNames[p.name] = (sameNames[p.name] || 0) + 1;
    for (const [n, c] of Object.entries(sameNames)) {
      if (c > 1 && list.filter((p) => p.name === n && !p.last4).length) notes.push(`${program}: 동명이인 '${n}' 중 전화번호 없는 분이 있음`);
    }
  }
  return { roster, notes, waitlists, wide, newbies };
}
