/**
 * Turning what a teacher pastes from a spreadsheet into roster rows, and deciding what an import would do. Pure, so
 * the preview and the real import run exactly the same code, and the server never trusts what the browser computed.
 */
export const MAX_IMPORT_ROWS = 500;
export const MAX_STUDENT_NO = 32;
export const MAX_NAME = 80;

/** Messages shown to the teacher. They are keys of the translation dictionary, so they are fixed strings. */
export const PROBLEMS = {
  noStudentNo: "學號是空的",
  noName: "姓名是空的",
  studentNoTooLong: "學號太長（最多 32 個字）",
  nameTooLong: "姓名太長（最多 80 個字）",
  badStudentNo: "學號含有空白或不能使用的字元",
  repeated: "這個學號在貼上的內容中重複",
  exists: "這個班級已有這個學號",
} as const;

export type Problem = (typeof PROBLEMS)[keyof typeof PROBLEMS];

export type ParsedRow = { line: number; studentNo: string; name: string };

export type PlannedRow = ParsedRow & {
  /** add: a new student; rename: an existing student whose name changes; same: nothing to do; error: see reason. */
  action: "add" | "rename" | "same" | "error";
  reason?: Problem;
  previousName?: string;
};

// A first line that only names the columns is not a student.
const HEADER_WORDS = new Set(["學號", "學生編號", "編號", "student id", "student no", "student number", "studentid", "student_id", "id", "no", "no."]);

const unquote = (cell: string) => {
  const trimmed = cell.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1).replace(/""/g, '"').trim() : trimmed;
};

/**
 * Reads pasted text: one student per line, the student number first and the name second, separated by a tab (what a
 * spreadsheet copies) or, when the line has no tab, a comma. Further columns are ignored. At most MAX_IMPORT_ROWS rows
 * are returned; `tooMany` says there were more.
 */
export function parseRosterText(text: string): { rows: ParsedRow[]; tooMany: boolean } {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const rows: ParsedRow[] = [];
  let tooMany = false;
  let first = true;
  lines.forEach((raw, index) => {
    if (!raw.trim()) return;
    const cells = (raw.includes("\t") ? raw.split("\t") : raw.split(",")).map(unquote);
    if (first) {
      first = false;
      if (HEADER_WORDS.has(cells[0].toLowerCase())) return;
    }
    if (rows.length >= MAX_IMPORT_ROWS) {
      tooMany = true;
      return;
    }
    rows.push({ line: index + 1, studentNo: cells[0], name: cells[1] ?? "" });
  });
  return { rows, tooMany };
}

function problemOf(row: ParsedRow): Problem | null {
  if (!row.studentNo) return PROBLEMS.noStudentNo;
  if (row.studentNo.length > MAX_STUDENT_NO) return PROBLEMS.studentNoTooLong;
  if (/[\s\p{Cc}]/u.test(row.studentNo)) return PROBLEMS.badStudentNo;
  if (!row.name) return PROBLEMS.noName;
  if (row.name.length > MAX_NAME) return PROBLEMS.nameTooLong;
  return null;
}

/**
 * What importing `rows` into a class whose current students are `existing` (student number to name) would do. A
 * student number that is already there only has its name updated, because the student's binding belongs to the row
 * and must survive a re-import. With `existingIsError` (adding one student by hand) it is refused instead.
 */
export function planRoster(rows: ParsedRow[], existing: ReadonlyMap<string, string>, options: { existingIsError?: boolean } = {}): PlannedRow[] {
  const seen = new Set<string>();
  return rows.map((row): PlannedRow => {
    const problem = problemOf(row);
    if (problem) return { ...row, action: "error", reason: problem };
    if (seen.has(row.studentNo)) return { ...row, action: "error", reason: PROBLEMS.repeated };
    seen.add(row.studentNo);
    const current = existing.get(row.studentNo);
    if (current === undefined) return { ...row, action: "add" };
    if (options.existingIsError) return { ...row, action: "error", reason: PROBLEMS.exists };
    return current === row.name ? { ...row, action: "same" } : { ...row, action: "rename", previousName: current };
  });
}

export type PlanCounts = { add: number; rename: number; same: number; error: number };

export function countPlan(plan: readonly PlannedRow[]): PlanCounts {
  const counts: PlanCounts = { add: 0, rename: 0, same: 0, error: 0 };
  for (const row of plan) counts[row.action]++;
  return counts;
}
