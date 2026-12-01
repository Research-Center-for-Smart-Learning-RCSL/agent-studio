import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSkill, createSkillVersion, deleteSkill, deleteSkillVersion, listProjectSkills, listSkillVersions, setDefaultVersion, skillArchive,
} from "../src/lib/openai-skills";

vi.mock("server-only", () => ({}));

const access = { projectId: "proj_example", key: "test-only" };
const reply = (data: unknown, init: { status?: number; project?: string } = {}) =>
  Response.json(data, { status: init.status, headers: { "openai-project": init.project ?? access.projectId } });
const skill = { id: "skill_one", name: "one", description: "d", default_version: "1", latest_version: "1", created_at: 1_700_000_000 };
const zip = new Uint8Array([80, 75, 3, 4]);

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("listing", () => {
  it("follows the cursor and keeps only valid identifiers", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ data: [skill, { id: "bad id" }], has_more: true, last_id: "skill_one" }))
      .mockResolvedValueOnce(reply({ data: [{ ...skill, id: "skill_two", default_version: "3", latest_version: "4" }], has_more: false }));
    vi.stubGlobal("fetch", upstream);
    const skills = await listProjectSkills(access);
    expect(skills.map(({ id, defaultVersion, latestVersion }) => [id, defaultVersion, latestVersion])).toEqual([["skill_one", "1", "1"], ["skill_two", "3", "4"]]);
    expect(upstream.mock.calls[1][0]).toContain("after=skill_one");
    expect(upstream.mock.calls[0][0]).toContain("limit=100");
  });

  it("lists versions newest first and accepts numeric version values", async () => {
    const upstream = vi.fn().mockResolvedValueOnce(reply({ data: [{ version: 2, created_at: 5 }, { version: "1" }, { version: "x" }] }));
    vi.stubGlobal("fetch", upstream);
    expect((await listSkillVersions(access, "skill_one")).map(({ version }) => version)).toEqual(["2", "1"]);
    expect(upstream.mock.calls[0][0]).toBe("https://api.openai.com/v1/skills/skill_one/versions?limit=100&order=desc");
  });
});

describe("uploading", () => {
  it("sends the zip as multipart and waits until the new skill can be read", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply(skill))
      .mockResolvedValueOnce(reply({ error: { code: "not_found" } }, { status: 404 }))
      .mockResolvedValueOnce(reply({ version: "1" }));
    vi.stubGlobal("fetch", upstream);
    const pending = createSkill(access, zip, "one.zip");
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result).toMatchObject({ ready: true, skill: { id: "skill_one" } });
    const body = upstream.mock.calls[0][1].body as FormData;
    const part = body.get("files") as File;
    expect([part.name, part.type, part.size]).toEqual(["one.zip", "application/zip", 4]);
    expect(upstream.mock.calls[0][1].headers.get("OpenAI-Project")).toBe(access.projectId);
    expect(upstream.mock.calls[2][0]).toBe("https://api.openai.com/v1/skills/skill_one/versions/1");
  });

  it("reports an upload that is not readable yet as not ready, and does not switch the default", async () => {
    const upstream = vi.fn(async (...[url]: [string, RequestInit?]) => (url.endsWith("/versions") && !url.includes("/versions/")
      ? reply({ version: "2" })
      : reply({}, { status: 404 })));
    vi.stubGlobal("fetch", upstream);
    const pending = createSkillVersion(access, "skill_one", zip, "v2.zip", true);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ready: false, madeDefault: false });
    expect(upstream.mock.calls.some(([, init]) => init?.method === "POST" && String(init.body).includes("default_version"))).toBe(false);
  });

  it("makes a ready version the default with a separate call", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(reply({ ...skill, default_version: "2", latest_version: "2" }));
    vi.stubGlobal("fetch", upstream);
    const result = await createSkillVersion(access, "skill_one", zip, "v2.zip", true);
    expect(result).toMatchObject({ ready: true, madeDefault: true, version: { version: "2" } });
    expect(upstream.mock.calls[2][0]).toBe("https://api.openai.com/v1/skills/skill_one");
    expect(JSON.parse(upstream.mock.calls[2][1].body)).toEqual({ default_version: "2" });
  });

  it("leaves the default alone when it was not asked to", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "3" }))
      .mockResolvedValueOnce(reply({ version: "3" }));
    vi.stubGlobal("fetch", upstream);
    expect(await createSkillVersion(access, "skill_one", zip, "v3.zip", false)).toMatchObject({ ready: true, madeDefault: false });
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("keeps the upload when the readiness check or the default switch fails afterwards", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(reply({ error: { code: "rate_limit" } }, { status: 429 }));
    vi.stubGlobal("fetch", upstream);
    expect(await createSkillVersion(access, "skill_one", zip, "v2.zip", true)).toMatchObject({ ready: false, madeDefault: false });

    const second = vi.fn()
      .mockResolvedValueOnce(reply({ version: "3" }))
      .mockResolvedValueOnce(reply({ version: "3" }))
      .mockResolvedValueOnce(reply({ error: { code: "server_error" } }, { status: 500 }));
    vi.stubGlobal("fetch", second);
    expect(await createSkillVersion(access, "skill_one", zip, "v3.zip", true)).toMatchObject({ ready: true, madeDefault: false });
  });

  it("still raises a project mismatch found after the upload", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }, { project: "proj_other" }));
    vi.stubGlobal("fetch", upstream);
    await expect(createSkillVersion(access, "skill_one", zip, "v2.zip", false)).rejects.toMatchObject({ code: "project_mismatch" });
  });

  it("rejects an answer that is not a skill", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(reply({ id: "file-123" })));
    await expect(createSkill(access, zip, "x.zip")).rejects.toThrow("invalid skill");
  });
});

describe("changes", () => {
  it("sets the default and deletes with the documented calls", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ ...skill, default_version: "2" }))
      .mockResolvedValueOnce(reply({ deleted: true }))
      .mockResolvedValueOnce(reply({ deleted: true }));
    vi.stubGlobal("fetch", upstream);
    expect((await setDefaultVersion(access, "skill_one", "2")).defaultVersion).toBe("2");
    await deleteSkillVersion(access, "skill_one", "1");
    await deleteSkill(access, "skill_one");
    expect(upstream.mock.calls.map(([url, init]) => [init.method, url])).toEqual([
      ["POST", "https://api.openai.com/v1/skills/skill_one"],
      ["DELETE", "https://api.openai.com/v1/skills/skill_one/versions/1"],
      ["DELETE", "https://api.openai.com/v1/skills/skill_one"],
    ]);
  });

  it("leaves a skill of another project alone", async () => {
    const upstream = vi.fn().mockResolvedValueOnce(reply({ deleted: true }, { project: "proj_other" }));
    vi.stubGlobal("fetch", upstream);
    await expect(deleteSkill(access, "skill_one")).rejects.toMatchObject({ code: "project_mismatch" });
  });
});

describe("skillArchive", () => {
  it("proves ownership with a checked call before it fetches the archive", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(new Response(zip, { headers: { "content-length": "4" } }));
    vi.stubGlobal("fetch", upstream);
    expect([...await skillArchive(access, "skill_one", "2")]).toEqual([...zip]);
    expect(upstream.mock.calls[0][0]).toBe("https://api.openai.com/v1/skills/skill_one/versions/2");
    expect(upstream.mock.calls[1][0]).toBe("https://api.openai.com/v1/skills/skill_one/versions/2/content");
  });

  it("does not fetch the archive of a skill the project does not own", async () => {
    const upstream = vi.fn().mockResolvedValueOnce(reply({ version: "2" }, { project: "proj_other" }));
    vi.stubGlobal("fetch", upstream);
    await expect(skillArchive(access, "skill_one", "2")).rejects.toMatchObject({ code: "project_mismatch" });
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("refuses an archive larger than the documented limit", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(new Response(zip, { headers: { "content-length": String(60 * 1024 * 1024) } }));
    vi.stubGlobal("fetch", upstream);
    await expect(skillArchive(access, "skill_one", "2")).rejects.toThrow("larger than");
  });

  it("reports a rejected download by status only", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(reply({ version: "2" }))
      .mockResolvedValueOnce(Response.json({ error: { message: "secret sk-abc", code: "x" } }, { status: 404 }));
    vi.stubGlobal("fetch", upstream);
    const error = await skillArchive(access, "skill_one", "2").catch((issue: unknown) => issue);
    expect(error).toMatchObject({ status: 404, code: "x" });
    expect(JSON.stringify(error) + String((error as Error).message)).not.toContain("sk-abc");
  });
});
