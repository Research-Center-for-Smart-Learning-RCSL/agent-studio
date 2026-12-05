import { describe, expect, it } from "vitest";
import { allRegistryFingerprints, FINGERPRINT_PREFIX, fingerprintOf, lastFourOf, planImport, registryFingerprints, registryStatus } from "../src/lib/project-key-rows";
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

  it("collects the fingerprint of every key in the registry, whatever it lists them under", () => {
    expect(allRegistryFingerprints(registry)).toEqual(new Set([fingerprintOf(KEY_A), fingerprintOf(KEY_B)]));
  });
});

describe("registry status", () => {
  const anywhere = new Set([fingerprintOf(KEY_A)]);

  it("is same when the registry holds the key, even under names that differ from Studio's", () => {
    expect(registryStatus(fingerprintOf(KEY_A), anywhere, null)).toBe("same");
  });

  it("is different when the registry lists the project, but with other keys", () => {
    expect(registryStatus(fingerprintOf(KEY_B), anywhere, new Set([fingerprintOf(KEY_A)]))).toBe("different");
  });

  it("is missing when neither the key nor the project is in the registry", () => {
    expect(registryStatus(fingerprintOf(KEY_B), anywhere, null)).toBe("missing");
  });

  it("prefers same over a project that is listed with other keys", () => {
    expect(registryStatus(fingerprintOf(KEY_A), anywhere, new Set([fingerprintOf(KEY_B)]))).toBe("same");
  });
});

describe("planImport", () => {
  const odd = "sk-chinese-cccccccccccccccc33333";
  const user = "sk-abcdefghijklmnopqrstuvwx44444";
  const plan = (registry: RegistryProject[], stored: string[] = []) => planImport(registry, new Set(stored.map(fingerprintOf)));

  it("sends a project key Studio does not hold to OpenAI, keeping the registry's names for the report", () => {
    expect(plan([entry("Lab A", "A One", KEY_A)])).toEqual([{ organization: "Lab A", project: "A One", apiKey: KEY_A, outcome: "to_verify" }]);
  });

  it("does not look at names: whatever the registry calls the project, OpenAI decides where the key belongs", () => {
    expect(plan([entry("", "", KEY_A), entry("No such organization", "No such project", KEY_B)]).map((item) => item.outcome)).toEqual(["to_verify", "to_verify"]);
  });

  it("leaves out keys that are not project keys, whatever their project", () => {
    expect(plan([entry("Lab A", "A One", odd), entry("Lab A", "A One", user)]).map((item) => item.outcome)).toEqual(["not_project_key", "not_project_key"]);
  });

  it("counts a key Studio already holds as present, so it is not sent to OpenAI again", () => {
    expect(plan([entry("Lab A", "A One", KEY_A), entry("Nowhere", "Nothing", KEY_B)], [KEY_A, KEY_B]).map((item) => item.outcome)).toEqual(["present", "present"]);
  });

  it("checks the project-key rule before the stored rule, so a held key of another kind still counts as not a project key", () => {
    expect(plan([entry("Lab A", "A One", odd)], [odd])[0].outcome).toBe("not_project_key");
  });

  it("keeps the registry's order", () => {
    expect(plan([entry("Lab A", "A Two", KEY_B), entry("Lab A", "A One", KEY_A)]).map((item) => item.project)).toEqual(["A Two", "A One"]);
  });
});
