import { z } from "zod";
import { AGENT_PROBLEMS } from "./class-agent-input";

export const STUDENT_AGENT_PROBLEMS = {
  noStudents: "請先選擇學生",
  tooMany: "一次最多選 500 位學生",
  // One message for "no such student", "removed" and "in another class", so the ids cannot be used to probe other classes.
  notFound: "找不到選取的學生，名單可能已經變更",
  archived: AGENT_PROBLEMS.archived,
} as const;

/** The same ceiling as one import, which is more than any class has. */
export const MAX_STUDENTS_PER_CHANGE = 500;

/** Student ids, each once and in the order given. */
export const studentIdsSchema = z
  .array(z.string().uuid(STUDENT_AGENT_PROBLEMS.notFound), STUDENT_AGENT_PROBLEMS.noStudents)
  .min(1, STUDENT_AGENT_PROBLEMS.noStudents)
  .max(MAX_STUDENTS_PER_CHANGE, STUDENT_AGENT_PROBLEMS.tooMany)
  .transform((ids) => [...new Set(ids)]);
