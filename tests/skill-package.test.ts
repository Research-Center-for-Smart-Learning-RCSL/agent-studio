import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { exampleSkillZip, inspectSkillZip, parseFrontmatter, readSkillBundle } from "../src/lib/skill-package";

const md = (name: string, description = "Does something useful.") => `---\nname: ${name}\ndescription: ${description}\n---\n\n# Body\n`;
const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, data]) => [path, typeof data === "string" ? strToU8(data) : data])));
const problem = (bytes: Uint8Array) => { try { inspectSkillZip(bytes); return null; } catch (error) { return (error as Error).message; } };

describe("inspectSkillZip", () => {
  it("accepts the example package and reports what it holds", () => {
    expect(inspectSkillZip(exampleSkillZip())).toMatchObject({ folder: "example-skill", name: "example-skill", files: 3 });
  });

  it("accepts a case-insensitive file name and extra folders", () => {
    expect(inspectSkillZip(zip({ "a-b/skill.md": md("a-b"), "a-b/scripts/run.sh": "echo", "a-b/assets/x.png": "x" })).files).toBe(3);
  });

  it("requires one top-level folder that holds everything", () => {
    expect(problem(zip({ "SKILL.md": md("a") }))).toMatch(/同一個資料夾/);
    expect(problem(zip({ "a/SKILL.md": md("a"), "b/x.txt": "x" }))).toMatch(/同一個資料夾/);
    expect(problem(zip({ "a/SKILL.md": md("a"), "readme.txt": "x" }))).toMatch(/同一個資料夾/);
  });

  it("requires exactly one SKILL.md directly in the folder", () => {
    expect(problem(zip({ "a/x.txt": "x" }))).toMatch(/找不到 SKILL.md/);
    expect(problem(zip({ "a/SKILL.md": md("a"), "a/sub/SKILL.md": md("a") }))).toMatch(/只能有一個/);
    expect(problem(zip({ "a/sub/SKILL.md": md("a") }))).toMatch(/直接放在資料夾/);
  });

  it("checks the front matter against the Agent Skills format", () => {
    expect(problem(zip({ "a/SKILL.md": "# no front matter" }))).toMatch(/YAML/);
    expect(problem(zip({ "a/SKILL.md": md("A") }))).toMatch(/小寫/);
    expect(problem(zip({ "a--b/SKILL.md": md("a--b") }))).toMatch(/小寫/);
    expect(problem(zip({ "-a/SKILL.md": md("-a") }))).toMatch(/小寫/);
    expect(problem(zip({ "a/SKILL.md": md("b") }))).toMatch(/資料夾名稱相同/);
    expect(problem(zip({ "a/SKILL.md": "---\nname: a\n---\n" }))).toMatch(/缺少 description/);
    expect(problem(zip({ "a/SKILL.md": md("a", "x".repeat(1025)) }))).toMatch(/1024/);
    expect(problem(zip({ [`${"a".repeat(65)}/SKILL.md`]: md("a".repeat(65)) }))).toMatch(/64/);
  });

  it("reads a folded or quoted description", () => {
    const folded = "---\nname: a\ndescription: >\n  Counts words\n  in a file.\nlicense: MIT\n---\n";
    expect(parseFrontmatter(folded)).toMatchObject({ name: "a", description: "Counts words in a file.", license: "MIT" });
    expect(parseFrontmatter("---\r\nname: \"a\"\r\ndescription: 'It works'\r\n---\r\n")).toMatchObject({ name: "a", description: "It works" });
    expect(parseFrontmatter("---\nname: a\nmetadata:\n  author: me\n---\n")).toMatchObject({ name: "a" });
    const commented = ["---", "name: a # why", 'description: "say \\"hi\\" # kept" # note', "---", ""].join("\n");
    expect(parseFrontmatter(commented)).toMatchObject({ name: "a", description: 'say "hi" # kept' });
    expect(parseFrontmatter(["---", "name: a", "description: 'it''s'", "---", ""].join("\n"))).toMatchObject({ description: "it's" });
    expect(parseFrontmatter("name: a")).toBeNull();
    expect(parseFrontmatter("---\nname: a\n")).toBeNull();
    expect(inspectSkillZip(zip({ "a/SKILL.md": folded }))).toMatchObject({ description: "Counts words in a file." });
  });

  it("rejects what is not a zip, is empty, or carries system files", () => {
    expect(problem(new Uint8Array(0))).toMatch(/空的/);
    expect(problem(strToU8("not a zip at all"))).toMatch(/不是有效的 ZIP/);
    expect(problem(zip({ "a/SKILL.md": md("a"), "__MACOSX/a/._SKILL.md": "x" }))).toMatch(/__MACOSX/);
    expect(problem(zip({ "a/SKILL.md": md("a"), "a/.DS_Store": "x" }))).toMatch(/\.DS_Store/);
  });

  it("rejects unsafe paths and too many or too large files", () => {
    expect(problem(zip({ "a/SKILL.md": md("a"), "a/../../evil": "x" }))).toMatch(/不安全/);
    expect(problem(zip({ "a/SKILL.md": md("a"), ...Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`a/f${index}.txt`, "x"])) }))).toMatch(/500/);
    // Declared sizes come from the archive directory, so a bomb is refused without being inflated.
    expect(problem(zip({ "a/SKILL.md": md("a"), "a/big.bin": new Uint8Array(26 * 1024 * 1024) }))).toMatch(/25 MB/);
  });
});

describe("readSkillBundle", () => {
  it("lists the files and reads the shallowest SKILL.md", () => {
    const bundle = readSkillBundle(zip({ "a/SKILL.md": md("a"), "a/scripts/run.py": "print(1)", "a/refs/SKILL.md": "nested" }));
    expect(bundle.files.map(({ path }) => path)).toEqual(["a/refs/SKILL.md", "a/SKILL.md", "a/scripts/run.py"].sort((x, y) => x.localeCompare(y)));
    expect(bundle.skillMd).toContain("name: a");
    expect(bundle.truncated).toBe(false);
  });

  it("reports a SKILL.md that is too large to preview instead of inflating it", () => {
    const bundle = readSkillBundle(zip({ "a/SKILL.md": new Uint8Array(2 * 1024 * 1024) }));
    expect(bundle).toMatchObject({ skillMd: null, truncated: true });
  });
});
