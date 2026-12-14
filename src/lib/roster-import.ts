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
  badName: "姓名含有不能使用的字元",
  repeated: "這個學號在貼上的內容中重複",
  exists: "這個班級已有這個學號",
  badEmail: "電子郵件的格式不正確",
  emailTaken: "班上已有學生使用這個電子郵件",
  alreadyBound: "這位學生已經綁定帳號，要換帳號請先重置綁定",
  notFound: "找不到這位學生",
} as const;

export type Problem = (typeof PROBLEMS)[keyof typeof PROBLEMS];

export type ParsedRow = { line: number; studentNo: string; name: string };

export type PlannedRow = ParsedRow & {
  /** add: a new student; rename: an existing student whose name changes; same: nothing to do; error: see reason. */
  action: "add" | "rename" | "same" | "error";
  reason?: Problem;
  previousName?: string;
};

/**
 * The form in which a student number is stored and compared. A spreadsheet typed with an East Asian input method
 * produces full-width digits ("１２３"), which look the same as "123" and must not be a different student. Case is
 * kept: "a1" and "A1" are different numbers.
 */
export function normalizeStudentNo(value: string): string {
  return value.normalize("NFKC").trim();
}

// A first line that only names the columns is not a student. Every non-empty cell must be such a word, so a student
// whose number happens to be "id" or "no" is kept.
const HEADER_WORDS = new Set([
  "學號", "學生學號", "學生編號", "編號", "座號", "姓名", "名字", "學生姓名",
  "student id", "student no", "student number", "student name", "studentid", "student_id", "id", "no", "no.", "name",
]);

const isHeader = (cells: readonly string[]) => {
  const filled = cells.filter(Boolean);
  return filled.length > 0 && filled.every((cell) => HEADER_WORDS.has(cell.toLowerCase()));
};

type SourceRecord = { line: number; cells: string[] };

/**
 * Splits pasted text into records and cells the way a spreadsheet export does: a cell that starts with a quote runs to
 * the closing quote and may hold separators, line breaks and doubled quotes. The separator is a tab if the text has
 * one outside quotes (what a spreadsheet copies), otherwise a comma. A record's line is where it starts.
 */
function records(text: string): SourceRecord[] {
  const source = text.replace(/^﻿/, "");
  let delimiter = ",";
  for (let i = 0, inQuotes = false, cellEmpty = true; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') i++;
        else inQuotes = false;
      }
    } else if (ch === '"' && cellEmpty) inQuotes = true;
    else if (ch === "\t") {
      delimiter = "\t";
      break;
    } else cellEmpty = ch === "," || ch === "\n" || ch === "\r" || (cellEmpty && ch === " ");
  }

  const out: SourceRecord[] = [];
  let cells: string[] = [];
  let cell = "";
  let inQuotes = false;
  let quoted = false;
  let line = 1;
  let startLine = 1;
  const endCell = () => {
    cells.push(cell.trim());
    cell = "";
    quoted = false;
  };
  const endRecord = () => {
    endCell();
    if (cells.some(Boolean)) out.push({ line: startLine, cells });
    cells = [];
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === "\n") line++;
        cell += ch;
      }
    } else if (ch === '"' && !quoted && cell.trim() === "") {
      inQuotes = true;
      quoted = true;
      cell = "";
    } else if (ch === delimiter) endCell();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      endRecord();
      line++;
      startLine = line;
    } else cell += ch;
  }
  endRecord();
  return out;
}

/**
 * Reads pasted text: one student per record, the student number first and the name second. Further columns are
 * ignored. At most MAX_IMPORT_ROWS rows are returned; `tooMany` says there were more.
 */
export function parseRosterText(text: string): { rows: ParsedRow[]; tooMany: boolean } {
  const rows: ParsedRow[] = [];
  let tooMany = false;
  records(text).forEach((record, index) => {
    if (index === 0 && isHeader(record.cells)) return;
    if (rows.length >= MAX_IMPORT_ROWS) {
      tooMany = true;
      return;
    }
    rows.push({ line: record.line, studentNo: record.cells[0], name: record.cells[1] ?? "" });
  });
  return { rows, tooMany };
}

export function studentProblem(row: ParsedRow): Problem | null {
  if (!row.studentNo) return PROBLEMS.noStudentNo;
  if (row.studentNo.length > MAX_STUDENT_NO) return PROBLEMS.studentNoTooLong;
  // Format characters (zero-width spaces and the like) are invisible, so two numbers that look equal would differ.
  if (/[\s\p{Cc}\p{Cf}]/u.test(row.studentNo)) return PROBLEMS.badStudentNo;
  if (!row.name) return PROBLEMS.noName;
  if (row.name.length > MAX_NAME) return PROBLEMS.nameTooLong;
  // A NUL cannot be stored by the database; other control characters are never part of a name.
  if (/\p{Cc}/u.test(row.name)) return PROBLEMS.badName;
  return null;
}

/**
 * What importing `rows` into a class whose current students are `existing` (student number to name) would do. A
 * student number that is already there only has its name updated, because the student's binding belongs to the row
 * and must survive a re-import. With `existingIsError` (adding one student by hand) it is refused instead. Student
 * numbers are normalized first (see normalizeStudentNo), and the planned rows carry the normalized form.
 */
export function planRoster(rows: ParsedRow[], existing: ReadonlyMap<string, string>, options: { existingIsError?: boolean } = {}): PlannedRow[] {
  const seen = new Set<string>();
  return rows.map((raw): PlannedRow => {
    const row = { ...raw, studentNo: normalizeStudentNo(raw.studentNo) };
    const problem = studentProblem(row);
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

const MAX_EMAIL = 254;

/**
 * The address a teacher typed for a student, as the accounts are keyed: lower case and trimmed. Empty means none. Only the
 * shape is checked; whether it is a real Google account is learned when the student signs in.
 */
export function parseEmail(value: string): { email: string | null; problem?: Problem } {
  const email = value.normalize("NFKC").trim().toLowerCase();
  if (!email) return { email: null };
  if (email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\p{Cc}\p{Cf}]/u.test(email)) return { email: null, problem: PROBLEMS.badEmail };
  return { email };
}
