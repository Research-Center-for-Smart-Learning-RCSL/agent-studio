import { describe, expect, it } from "vitest";
import { fingerprintOf } from "../src/lib/project-key-rows";
import { composeRegistry, encodeForRegistry, previewOf, registryBody, type StudioKey } from "../src/lib/registry-overlay";
import { keyFromRegistry, parseRegistry } from "../src/lib/rcsl-registry";

const K1 = "sk-proj-aaaaaaaaaaaaaaaa11111";
const K2 = "sk-proj-bbbbbbbbbbbbbbbb22222";
const K3 = "sk-proj-cccccccccccccccc33333";
const K4 = "sk-proj-dddddddddddddddd44444";
const USER_KEY = "sk-abcdefghijklmnopqrstuvwx55555";

const held = (id: number, apiKey: string, projectId: string, over: Partial<StudioKey> = {}): StudioKey => ({
  id,
  fingerprint: fingerprintOf(apiKey),
  apiKey,
  projectId,
  projectName: `Studio ${projectId}`,
  organizationName: "Studio Lab",
  active: true,
  ...over,
});
const listed = (organization: string, project: string, apiKey: string) => ({ organization, project, apiKey });
const revokedOf = (...keys: string[]) => new Set(keys.map(fingerprintOf));
const none = new Set<string>();

describe("the registry with Studio's keys laid over it", () => {
  it("serves a registry key Studio does not hold exactly as the registry lists it", () => {
    const { served, dropped } = composeRegistry([], [listed("Lab", "One", K1), listed("Lab", "User", USER_KEY)], none);
    expect(served).toEqual([
      { organization: "Lab", project: "One", apiKey: K1, fingerprint: fingerprintOf(K1), kind: "passed" },
      { organization: "Lab", project: "User", apiKey: USER_KEY, fingerprint: fingerprintOf(USER_KEY), kind: "passed" },
    ]);
    expect(dropped).toEqual([]);
  });

  it("keeps the registry's names for a key Studio holds, because the devices remember those", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1")], [listed("Registry Lab", "Registry One", K1)], none);
    expect(served).toEqual([expect.objectContaining({ organization: "Registry Lab", project: "Registry One", apiKey: K1, kind: "same" })]);
  });

  it("serves the newest key of a project under the names of an older key the registry lists", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1"), held(2, K2, "proj_1")], [listed("Registry Lab", "Registry One", K1)], none);
    expect(served).toEqual([expect.objectContaining({ organization: "Registry Lab", project: "Registry One", apiKey: K2, fingerprint: fingerprintOf(K2), kind: "newer" })]);
  });

  it("does not choose the newest key by the order the keys are given in", () => {
    const keys = [held(7, K2, "proj_1"), held(3, K1, "proj_1"), held(5, K3, "proj_1")];
    expect(composeRegistry(keys, [listed("Lab", "One", K1)], none).served[0].apiKey).toBe(K2);
    expect(composeRegistry([...keys].reverse(), [listed("Lab", "One", K1)], none).served[0].apiKey).toBe(K2);
  });

  it("keeps every name the registry lists a project under, each with the project's newest key", () => {
    const { served } = composeRegistry(
      [held(1, K1, "proj_1"), held(2, K2, "proj_1")],
      [listed("Lab", "Group 1", K1), listed("Lab", "Group 2", K2)],
      none,
    );
    expect(served.map((entry) => [entry.project, entry.apiKey])).toEqual([["Group 1", K2], ["Group 2", K2]]);
  });

  it("lists a name once even when two keys of the project carry it", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1"), held(2, K2, "proj_1")], [listed("Lab", "One", K1), listed("Lab", "One", K2)], none);
    expect(served).toHaveLength(1);
  });

  it("stops serving a key revoked in Studio, however long the registry lists it", () => {
    const { served, dropped } = composeRegistry([], [listed("Lab", "One", K1), listed("Lab", "Two", K2)], revokedOf(K1));
    expect(served.map((entry) => entry.apiKey)).toEqual([K2]);
    expect(dropped).toEqual([{ organization: "Lab", project: "One", reason: "revoked" }]);
  });

  it("does not hand the name of a revoked key to another key of its project", () => {
    const { served, dropped } = composeRegistry([held(2, K2, "proj_1", { projectName: "Studio One", organizationName: "Studio Lab" })], [listed("Registry Lab", "Alias", K1)], revokedOf(K1));
    expect(dropped).toEqual([{ organization: "Registry Lab", project: "Alias", reason: "revoked" }]);
    expect(served).toEqual([expect.objectContaining({ organization: "Studio Lab", project: "Studio One", apiKey: K2, kind: "studio_only" })]);
  });

  it("does not serve the key of an inactive project or organization", () => {
    const { served, dropped } = composeRegistry([held(1, K1, "proj_1", { active: false }), held(2, K2, "proj_2")], [listed("Lab", "One", K1), listed("Lab", "Two", K2)], none);
    expect(served.map((entry) => entry.apiKey)).toEqual([K2]);
    expect(dropped).toEqual([{ organization: "Lab", project: "One", reason: "inactive" }]);
  });

  it("does not serve an inactive project under Studio's names either", () => {
    expect(composeRegistry([held(1, K1, "proj_1", { active: false })], [], none).served).toEqual([]);
  });

  it("serves a project the registry does not list under Studio's names, in a fixed order", () => {
    const keys = [held(1, K1, "proj_b", { organizationName: "Studio Lab", projectName: "B" }), held(2, K2, "proj_a", { organizationName: "Studio Lab", projectName: "A" }), held(3, K3, "proj_z", { organizationName: "Another", projectName: "Z" })];
    const { served } = composeRegistry(keys, [listed("Lab", "Registry", K4)], none);
    expect(served.map((entry) => [entry.organization, entry.project, entry.kind])).toEqual([
      ["Lab", "Registry", "passed"],
      ["Another", "Z", "studio_only"],
      ["Studio Lab", "A", "studio_only"],
      ["Studio Lab", "B", "studio_only"],
    ]);
  });

  it("serves the newest key of a project the registry does not list", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1"), held(2, K2, "proj_1")], [], none);
    expect(served).toEqual([expect.objectContaining({ apiKey: K2, kind: "studio_only" })]);
  });

  it("keeps the registry's order, with a passed key between two held ones", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1"), held(2, K3, "proj_3")], [listed("Lab", "One", K1), listed("Lab", "Two", K2), listed("Lab", "Three", K3)], none);
    expect(served.map((entry) => entry.project)).toEqual(["One", "Two", "Three"]);
  });

  it("never serves a revoked key through a name of an inactive or held project", () => {
    const keys = [held(1, K2, "proj_1")];
    const { served } = composeRegistry(keys, [listed("Lab", "One", K1), listed("Lab", "One", K2)], revokedOf(K1));
    expect(served.map((entry) => entry.apiKey)).toEqual([K2]);
  });
});

describe("the body devices read", () => {
  it("groups projects by organization in the order they are served, with every key in the registry's stored form", () => {
    const { served } = composeRegistry([], [listed("Lab A", "One", K1), listed("Lab B", "Two", K2), listed("Lab A", "Three", K3)], none);
    const body = registryBody(served);
    expect(body.organization.map((organization) => [organization.name, organization.project.map((project) => project.name)])).toEqual([
      ["Lab A", ["One", "Three"]],
      ["Lab B", ["Two"]],
    ]);
  });

  it("round-trips through the parser Studio uses on the registry, which is the inverse of what the apps do", () => {
    const { served } = composeRegistry([held(1, K1, "proj_1")], [listed("Lab", "One", K1), listed("Lab", "User", USER_KEY)], none);
    const parsed = parseRegistry({ data: registryBody(served) });
    expect(parsed).toEqual([listed("Lab", "One", K1), listed("Lab", "User", USER_KEY)]);
  });

  it("inserts exactly one character before the last five, as the apps remove the sixth from the end", () => {
    const stored = encodeForRegistry(K1);
    expect(stored).toHaveLength(K1.length + 1);
    expect(stored.slice(0, -6) + stored.slice(-5)).toBe(K1);
    expect(keyFromRegistry(stored)).toBe(K1);
  });
});

describe("the preview an administrator reads before the devices are switched", () => {
  it("counts what is passed, kept, replaced and dropped, by name", () => {
    const composed = composeRegistry(
      [held(1, K1, "proj_1"), held(2, K2, "proj_1"), held(3, K3, "proj_3"), held(4, K4, "proj_4", { organizationName: "New Lab", projectName: "New One" })],
      [listed("Lab", "Replaced", K1), listed("Lab", "Same", K3), listed("Lab", "Passed", USER_KEY), listed("Lab", "Gone", "sk-proj-zzzzzzzzzzzzzzzz99999")],
      revokedOf("sk-proj-zzzzzzzzzzzzzzzz99999"),
    );
    expect(previewOf(composed)).toEqual({
      served: 4,
      passed: 1,
      same: 1,
      newer: ["Lab / Replaced"],
      studioOnly: ["New Lab / New One"],
      dropped: [{ name: "Lab / Gone", reason: "revoked" }],
    });
  });

  it("contains no key", () => {
    const composed = composeRegistry([held(1, K1, "proj_1")], [listed("Lab", "One", K1), listed("Lab", "User", USER_KEY)], revokedOf(K3));
    const text = JSON.stringify(previewOf(composed));
    for (const key of [K1, K2, K3, K4, USER_KEY]) expect(text).not.toContain(key);
  });
});
