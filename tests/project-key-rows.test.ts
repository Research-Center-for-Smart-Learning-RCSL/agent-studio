import { describe, expect, it } from "vitest";
import { FINGERPRINT_PREFIX, fingerprintOf, lastFourOf, planImport, registryFingerprints, registryStatus } from "../src/lib/project-key-rows";
import type { RegistryProject } from "../src/lib/rcsl-registry";

const KEY_A = "sk-proj-aaaaaaaaaaaaaaaa11111";
const KEY_B = "sk-proj-bbbbbbbbbbbbbbbb22222";
const entry = (organization: string, project: string, apiKey: string): RegistryProject => ({ organization, project, apiKey });

describe("fingerprints", () => {
  it("is the SHA-256 digest in hexadecimal, the form the backend logs a prefix of", () => {
    expect(fingerprintOf("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(FINGERPRINT_PREFIX).toBe(8);
  });

  it("differs for keys that differ in one character, and keeps the last four", () => {
    expect(fingerprintOf(KEY_A)).not.toBe(fingerprintOf(KEY_A.replace("1111", "1112")));
    expect(lastFourOf(KEY_A)).toBe("1111");
  });
});

describe("comparison with the registry", () => {
  const registry = [entry("Lab A", "114 學習科學A", KEY_A), entry("Lab A", "Two keys", KEY_A), entry("Lab A", "Two keys", KEY_B)];

  it("finds a project by names across spacing, case and punctuation", () => {
    expect([...(registryFingerprints(registry, "lab-a", "114學習科學a") ?? [])]).toEqual([fingerprintOf(KEY_A)]);
  });

  it("collects every key the registry holds for the project", () => {
    expect(registryFingerprints(registry, "Lab A", "Two keys")?.size).toBe(2);
  });

  it("is null for a project the registry does not list, and for names that are empty after normalizing", () => {
    expect(registryFingerprints(registry, "Lab A", "Absent")).toBeNull();
    expect(registryFingerprints(registry, "Other lab", "114 學習科學A")).toBeNull();
    expect(registryFingerprints(registry, "Lab A", "---")).toBeNull();
    expect(registryFingerprints([entry("", "", KEY_A)], "", "")).toBeNull();
  });

  it("reports the same key, a different key, and no registry project", () => {
    const registered = new Set([fingerprintOf(KEY_A)]);
    expect(registryStatus(fingerprintOf(KEY_A), registered)).toBe("same");
    expect(registryStatus(fingerprintOf(KEY_B), registered)).toBe("different");
    expect(registryStatus(fingerprintOf(KEY_A), null)).toBe("missing");
  });
});

describe("planImport", () => {
  const studio = [
    { id: "proj_a1", name: "A One", organizationName: "Lab A" },
    { id: "proj_a2", name: "A Two", organizationName: "Lab A" },
    { id: "proj_dup1", name: "Look Alike", organizationName: "Lab A" },
    { id: "proj_dup2", name: "Look-alike", organizationName: "Lab A" },
  ];
  const odd = "sk-chinese-cccccccccccccccc33333";
  const user = "sk-abcdefghijklmnopqrstuvwx44444";
  const plan = (registry: RegistryProject[], stored: string[] = []) => planImport(registry, new Set(stored.map(fingerprintOf)), studio);

  it("sends a key whose project Studio holds to OpenAI, with that project's id", () => {
    expect(plan([entry("Lab A", "A One", KEY_A)])).toEqual([{ organization: "Lab A", project: "A One", apiKey: KEY_A, outcome: "to_verify", projectId: "proj_a1" }]);
  });

  it("matches the names the way Studio took them from the registry", () => {
    expect(plan([entry("LAB a", "a-one", KEY_A)])[0]).toMatchObject({ outcome: "to_verify", projectId: "proj_a1" });
  });

  it("leaves out keys that are not project keys, whatever their project", () => {
    expect(plan([entry("Lab A", "A One", odd), entry("Lab A", "A One", user)]).map((item) => item.outcome)).toEqual(["not_project_key", "not_project_key"]);
  });

  it("counts a key Studio already holds as present, even when its project cannot be found", () => {
    expect(plan([entry("Lab A", "A One", KEY_A), entry("Nowhere", "Nothing", KEY_B)], [KEY_A, KEY_B]).map((item) => item.outcome)).toEqual(["present", "present"]);
  });

  it("reports a project Studio does not hold instead of creating it", () => {
    expect(plan([entry("Lab A", "Missing", KEY_A), entry("Lab Z", "A One", KEY_B)]).map((item) => item.outcome)).toEqual(["unknown_project", "unknown_project"]);
  });

  it("does not guess between two Studio projects whose names look alike", () => {
    expect(plan([entry("Lab A", "Look Alike", KEY_A)])[0]).toMatchObject({ outcome: "ambiguous_project" });
    expect(plan([entry("Lab A", "Look Alike", KEY_A)])[0].projectId).toBeUndefined();
  });

  it("treats a registry entry without names as unknown", () => {
    expect(plan([entry("", "", KEY_A)])[0].outcome).toBe("unknown_project");
  });

  it("keeps the registry's order", () => {
    expect(plan([entry("Lab A", "A Two", KEY_B), entry("Lab A", "A One", KEY_A)]).map((item) => item.project)).toEqual(["A Two", "A One"]);
  });
});
