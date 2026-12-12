/**
 * The two files a teacher can download from the roster: an empty template and the current list. Both are what the
 * paste import reads back (student number, then name), so a downloaded list can be edited in a spreadsheet and pasted.
 * Pure and free of server code, because the browser builds the file from what the page already shows.
 */
export const ROSTER_CSV_HEADER = ["學號", "姓名"] as const;

// A cell a spreadsheet would run as a formula. A teacher pastes the names, so they are not trusted.
const FORMULA_START = /^[=+\-@\t\r]/;

function cell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * CSV for a spreadsheet: a byte order mark, so Excel reads the Chinese as UTF-8, and CRLF line ends. The template is the
 * header alone, because an example row would be imported as a student if the file were pasted as it is.
 */
export function rosterCsv(students: readonly { studentNo: string; name: string }[] = []): string {
  const lines = [ROSTER_CSV_HEADER.join(","), ...students.map((s) => `${cell(s.studentNo)},${cell(s.name)}`)];
  return `﻿${lines.join("\r\n")}\r\n`;
}

export const INVITE_CSV_HEADER = ["學號", "姓名", "邀請連結"] as const;

/** What a teacher sends out: each student with their own link. Only made when the links are issued, because the codes exist nowhere else. */
export function inviteCsv(invites: readonly { studentNo: string; name: string; code: string }[], origin: string): string {
  const lines = [INVITE_CSV_HEADER.join(","), ...invites.map((i) => `${cell(i.studentNo)},${cell(i.name)},${cell(`${origin}/join/${i.code}`)}`)];
  return `﻿${lines.join("\r\n")}\r\n`;
}
