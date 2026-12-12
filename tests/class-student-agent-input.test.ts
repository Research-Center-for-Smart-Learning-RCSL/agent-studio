import { describe, expect, it } from "vitest";
import { MAX_STUDENTS_PER_CHANGE, STUDENT_AGENT_PROBLEMS, studentIdsSchema } from "@/lib/class-student-agent-input";

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;

describe("studentIdsSchema", () => {
  it("keeps each id once, in the order given", () => {
    expect(studentIdsSchema.parse([id(2), id(1), id(2)])).toEqual([id(2), id(1)]);
  });

  it("refuses none, and more than one change may hold", () => {
    expect(studentIdsSchema.safeParse([]).error?.issues[0].message).toBe(STUDENT_AGENT_PROBLEMS.noStudents);
    const many = Array.from({ length: MAX_STUDENTS_PER_CHANGE + 1 }, (_, n) => id(n));
    expect(studentIdsSchema.safeParse(many).error?.issues[0].message).toBe(STUDENT_AGENT_PROBLEMS.tooMany);
    expect(studentIdsSchema.safeParse(many.slice(0, MAX_STUDENTS_PER_CHANGE)).success).toBe(true);
  });

  it("answers anything that is not an id like a student who is not there", () => {
    expect(studentIdsSchema.safeParse(["nope"]).error?.issues[0].message).toBe(STUDENT_AGENT_PROBLEMS.notFound);
    expect(studentIdsSchema.safeParse([id(1), 5]).success).toBe(false);
    expect(studentIdsSchema.safeParse("x").success).toBe(false);
  });
});
