import { describe, expect, it } from "vitest";
import type { InstructionMessage } from "../src/db/schema";
import { noRemovedResources, removedAny, withoutProjectResources } from "../src/lib/agent-copy-tools";

const strip = (tools: Record<string, unknown>[], instructions: InstructionMessage[] = []) => withoutProjectResources({ tools, instructions });
const names = { _studio_attachment_names: { file_a: ["notes.pdf"], vs_one: ["a.txt", "b.txt"] } };

describe("withoutProjectResources", () => {
  it("leaves tools that carry nothing project-owned exactly as they are", () => {
    const tools = [{ type: "web_search" }, { type: "code_interpreter", container: { type: "auto" } }, { type: "shell" }, { type: "function", name: "x" }];
    const result = strip(tools);
    expect(result.tools).toEqual(tools);
    expect(removedAny(result.removed)).toBe(false);
  });

  it("removes file IDs and their recorded names from code interpreter and shell", () => {
    const result = strip([
      { type: "code_interpreter", container: { type: "auto", file_ids: ["file_a", "file_b"], memory_limit: "1g" }, ...names },
      { type: "shell", environment: { type: "container_auto", file_ids: ["file_a"] }, ...names },
    ]);
    expect(result.tools).toEqual([
      { type: "code_interpreter", container: { type: "auto", memory_limit: "1g" } },
      { type: "shell", environment: { type: "container_auto" } },
    ]);
    expect(result.removed.files).toEqual(["notes.pdf", "file_b"]);
    expect(result.removed.tools).toEqual([]);
  });

  it("drops file search tools, which cannot work without their vector stores", () => {
    const result = strip([{ type: "web_search" }, { type: "file_search", vector_store_ids: ["vs_one"], ...names }]);
    expect(result.tools).toEqual([{ type: "web_search" }]);
    expect(result.removed).toMatchObject({ searches: ["a.txt, b.txt"], tools: ["file_search"] });
  });

  it("reports a vector store by ID when no names were recorded", () => {
    expect(strip([{ type: "file_search", vector_store_ids: ["vs_x"] }]).removed.searches).toEqual(["vs_x"]);
  });

  it("removes skill references, pinned ones included, and keeps inline skills and other settings", () => {
    const inline = { type: "inline", name: "x", description: "y", source: {} };
    const result = strip([{
      type: "shell",
      environment: {
        type: "container_auto", memory_limit: "1g",
        skills: [{ type: "skill_reference", skill_id: "skill_a" }, { type: "skill_reference", skill_id: "skill_b", version: "2" }, inline],
      },
    }]);
    expect(result.tools).toEqual([{ type: "shell", environment: { type: "container_auto", memory_limit: "1g", skills: [inline] } }]);
    expect(result.removed.skills).toEqual(["skill_a", "skill_b"]);
  });

  it("drops the skills field when nothing else is left in it, and handles files and skills in one tool", () => {
    const result = strip([{
      type: "shell",
      environment: { type: "container_auto", file_ids: ["file_a"], skills: [{ type: "skill_reference", skill_id: "skill_a" }] },
      ...names,
    }]);
    expect(result.tools).toEqual([{ type: "shell", environment: { type: "container_auto" } }]);
    expect(result.removed).toMatchObject({ files: ["notes.pdf"], skills: ["skill_a"] });
  });

  it("does not modify its input", () => {
    const tool = { type: "shell", environment: { type: "container_auto", file_ids: ["file_a"], skills: [{ type: "skill_reference", skill_id: "skill_a" }] } };
    const before = JSON.stringify(tool);
    strip([tool]);
    expect(JSON.stringify(tool)).toBe(before);
  });

  it("lists each removed item once", () => {
    const result = strip([
      { type: "shell", environment: { type: "container_auto", skills: [{ type: "skill_reference", skill_id: "skill_a" }] } },
      { type: "shell", environment: { type: "container_auto", skills: [{ type: "skill_reference", skill_id: "skill_a" }] } },
    ]);
    expect(result.removed.skills).toEqual(["skill_a"]);
    expect(noRemovedResources()).toEqual({ files: [], searches: [], skills: [], containers: [], tools: [] });
  });

  it("replaces a container ID of the source project with an automatic container", () => {
    const result = strip([
      { type: "code_interpreter", container: "cntr_abc" },
      { type: "shell", environment: { type: "container_reference", container_id: "cntr_def" } },
    ]);
    expect(result.tools).toEqual([
      { type: "code_interpreter", container: { type: "auto" } },
      { type: "shell", environment: { type: "container_auto" } },
    ]);
    expect(result.removed.containers).toEqual(["cntr_abc", "cntr_def"]);
    expect(removedAny(result.removed)).toBe(true);
  });

  it("removes uploaded file parts from instructions and keeps parts that carry their own data", () => {
    const instructions = [
      { role: "developer", content: [
        { type: "input_text", text: "hi" },
        { type: "input_file", file_id: "file_x", filename: "guide.pdf" },
        { type: "input_image", file_id: "file_y", image_url: "https://example.test/a.png" },
      ] },
      { role: "user", content: [{ type: "input_file", file_id: "file_z" }] },
      { role: "user", content: "plain" },
    ] as InstructionMessage[];
    const result = strip([], instructions);
    expect(result.instructions).toEqual([
      { role: "developer", content: [{ type: "input_text", text: "hi" }, { type: "input_image", image_url: "https://example.test/a.png" }] },
      { role: "user", content: "plain" },
    ]);
    expect(result.removed.files).toEqual(["guide.pdf", "file_y", "file_z"]);
    expect(JSON.stringify(instructions)).toContain("file_x");
  });
});
