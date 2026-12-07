import { describe, expect, it } from "vitest";
import { fingerprintOf } from "../src/lib/project-key-rows";
import { driftId, kindOf, passedOf, shownFingerprint } from "../src/lib/registry-drift";
import { composeRegistry, type ServedEntry, type StudioKey } from "../src/lib/registry-overlay";

const entry = (organization: string, project: string, apiKey: string, kind: ServedEntry["kind"] = "passed"): ServedEntry => ({ organization, project, apiKey, fingerprint: fingerprintOf(apiKey), kind });
const KEY = (letter: string, tail: string) => `sk-proj-${letter.repeat(16)}${tail}`;

describe("which registry keys count as never having gone through Studio", () => {
  it("takes only the keys the overlay passes through, not the ones Studio holds or serves from its own", () => {
    const served = [entry("Lab", "One", KEY("a", "11111"), "same"), entry("Lab", "Two", KEY("b", "22222"), "newer"), entry("Lab", "Three", KEY("c", "33333"), "studio_only"), entry("Lab", "Four", KEY("d", "44444"))];
    expect(passedOf(served).map((item) => item.project)).toEqual(["Four"]);
  });

  it("agrees with the overlay: a key Studio holds or revoked is not reported, one it has not seen is", () => {
    const held = KEY("a", "11111");
    const gone = KEY("b", "22222");
    const unseen = KEY("c", "33333");
    const studio: StudioKey[] = [{ id: 1, fingerprint: fingerprintOf(held), apiKey: held, projectId: "proj_1", projectName: "One", organizationName: "Lab", active: true }];
    const registry = [held, gone, unseen].map((apiKey, index) => ({ organization: "Lab", project: `P${index}`, apiKey }));
    const { served } = composeRegistry(studio, registry, new Set([fingerprintOf(gone)]));
    expect(passedOf(served).map((item) => item.lastFour)).toEqual(["3333"]);
  });

  it("tells a key that is not a project key from one that is", () => {
    const served = [entry("Lab", "User", "sk-abcdefghijklmnopqrstuvwx11111"), entry("Lab", "Service", "sk-svcacct-" + "s".repeat(20) + "22222"), entry("Lab", "Project", KEY("p", "33333"))];
    expect(Object.fromEntries(passedOf(served).map((item) => [item.project, item.projectKey]))).toEqual({ User: false, Service: true, Project: true });
  });

  it("reports a key once however many labels list it, and orders by team and project", () => {
    const key = KEY("a", "11111");
    const served = [entry("Zed", "Z", KEY("z", "99999")), entry("Lab", "B", key), entry("Lab", "B again", key), entry("Lab", "A", KEY("b", "22222"))];
    expect(passedOf(served).map((item) => `${item.organization}/${item.project}`)).toEqual(["Lab/A", "Lab/B", "Zed/Z"]);
  });

  it("carries the last four characters and the fingerprint but never the key", () => {
    const key = KEY("k", "12345");
    const [item] = passedOf([entry("Lab", "P", key)]);
    expect(item).toEqual({ fingerprint: fingerprintOf(key), lastFour: "2345", organization: "Lab", project: "P", projectKey: true });
    expect(JSON.stringify(item)).not.toContain(key);
    expect(driftId(item.fingerprint)).toBe(item.fingerprint.slice(0, 16));
    expect(shownFingerprint(item.fingerprint)).toBe(item.fingerprint.slice(0, 8));
  });

  it("reports nothing when nothing passes through", () => {
    expect(passedOf([])).toEqual([]);
  });
});

describe("what is known of a key the registry lists and Studio does not hold", () => {
  it("promises nothing about a project key until an import has asked OpenAI", () => {
    expect(kindOf({ projectKey: true }, null)).toBe("unchecked");
  });

  it("reports what OpenAI said at the last import", () => {
    expect(kindOf({ projectKey: true }, "refused")).toBe("refused");
    expect(kindOf({ projectKey: true }, "unknown_project")).toBe("unknown_project");
  });

  it("knows a key that is not a project key by its shape, whatever was recorded", () => {
    expect(kindOf({ projectKey: false }, null)).toBe("not_project_key");
    expect(kindOf({ projectKey: false }, "refused")).toBe("not_project_key");
  });
});
