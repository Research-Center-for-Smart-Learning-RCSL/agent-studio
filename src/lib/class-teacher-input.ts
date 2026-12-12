import { z } from "zod";

export const TEACHER_PROBLEMS = {
  badEmail: "請輸入有效的電子郵件",
  // One message for "no such account" and "not allowed to teach": telling them apart would let a teacher probe who has an account.
  notEligible: "找不到這個帳號，或對方還不能使用班級功能",
  lastTeacher: "班級至少要有一位老師",
  archived: "班級已封存，不能修改老師",
} as const;

/** Emails are stored in lower case, so a person is the same person however it was typed. */
export const teacherEmailSchema = z.string().trim().toLowerCase().max(254, TEACHER_PROBLEMS.badEmail).email(TEACHER_PROBLEMS.badEmail);
