import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/app/(app)/classes/new-class-button", () => ({ NewClassButton: () => <button>new</button> }));
let signedIn: { email: string; isAdmin: boolean; isMember: boolean };
vi.mock("../src/lib/authz", () => ({ requireUser: async () => signedIn }));
vi.mock("../src/lib/i18n-server", () => ({ getTranslator: async () => (key: string, values: unknown[] = []) => key.replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)])) }));
vi.mock("../src/app/(app)/classes/[id]/roster-panel", () => ({ RosterPanel: ({ classId, students }: { classId: string; students: unknown[] }) => <div data-roster={classId}>{students.length}</div> }));
const listRoster = vi.fn();
vi.mock("../src/lib/roster", () => ({ listRoster: (...args: unknown[]) => listRoster(...args) }));
const listClasses = vi.fn();
const getClass = vi.fn();
vi.mock("../src/lib/classes", () => ({ listClasses: (...args: unknown[]) => listClasses(...args), getClass: (...args: unknown[]) => getClass(...args) }));

const { default: ClassesPage } = await import("../src/app/(app)/classes/page");
const { default: ClassPage } = await import("../src/app/(app)/classes/[id]/page");

const row = { id: "11111111-1111-1111-1111-111111111111", name: "Section A", classCode: "ABC234", createdAt: new Date(), students: 12, bound: 8 };
const render = async (searchParams: Record<string, string> = {}) => renderToStaticMarkup(await ClassesPage({ searchParams: Promise.resolve(searchParams) } as never));
const notFound = { digest: expect.stringContaining("404") };

beforeEach(() => {
  signedIn = { email: "t@example.test", isAdmin: false, isMember: true };
  listClasses.mockReset().mockResolvedValue([row]);
  getClass.mockReset().mockResolvedValue(row);
  listRoster.mockReset().mockResolvedValue([{ id: "s1", studentNo: "1", name: "A", bound: false }]);
});

describe("classes page", () => {
  it("is not found for an account nobody has added anywhere, and does not read any class", async () => {
    signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
    await expect(render()).rejects.toMatchObject(notFound);
    expect(listClasses).not.toHaveBeenCalled();
  });

  it("lists each class as a link with its student counts and its code", async () => {
    const html = await render();
    expect(html).toContain(`href="/classes/${row.id}"`);
    expect(html).toContain("Section A");
    expect(html).toContain("12 位學生，已綁定 8 位");
    expect(html).toContain("ABC234");
  });

  it("offers a teacher no choice of scope, and ignores a request for all classes", async () => {
    const html = await render({ all: "1" });
    expect(html).not.toContain("全部班級");
    expect(listClasses).toHaveBeenCalledWith(signedIn, "mine");
  });

  it("lets an administrator switch between their own and all classes", async () => {
    signedIn = { email: "a@example.test", isAdmin: true, isMember: false };
    expect(await render()).toMatch(/aria-current="page"[^>]*>我的班級/);
    expect(listClasses).toHaveBeenLastCalledWith(signedIn, "mine");
    expect(await render({ all: "1" })).toMatch(/aria-current="page"[^>]*>全部班級/);
    expect(listClasses).toHaveBeenLastCalledWith(signedIn, "all");
  });

  it("says so when there are no classes, differently for a teacher and for all classes", async () => {
    listClasses.mockResolvedValue([]);
    expect(await render()).toContain("你還沒有班級");
    signedIn = { email: "a@example.test", isAdmin: true, isMember: true };
    expect(await render({ all: "1" })).toContain("還沒有任何班級");
  });
});

describe("class page", () => {
  const open = async (id = row.id) => renderToStaticMarkup(await ClassPage({ params: Promise.resolve({ id }) } as never));

  it("shows the name, the code and the counts", async () => {
    const html = await open();
    expect(html).toContain("Section A");
    expect(html).toContain("ABC234");
    expect(html).toContain("12 位學生，已綁定 8 位");
  });

  it("hands the roster of this class to the roster panel", async () => {
    const html = await open();
    expect(listRoster).toHaveBeenCalledWith(signedIn, row.id);
    expect(html).toContain(`data-roster="${row.id}">1<`);
  });

  it("is not found when the person may not see the class, the same as when it does not exist", async () => {
    getClass.mockResolvedValue(null);
    await expect(open()).rejects.toMatchObject(notFound);
  });

  it("is not found for an account nobody has added anywhere, without looking the class up", async () => {
    signedIn = { email: "student@example.test", isAdmin: false, isMember: false };
    await expect(open()).rejects.toMatchObject(notFound);
    expect(getClass).not.toHaveBeenCalled();
    expect(listRoster).not.toHaveBeenCalled();
  });
});
