import { describe, expect, it } from "vitest";
import { fingerprintOf } from "../src/lib/project-key-rows";
import { driftId, driftOf, shownFingerprint } from "../src/lib/registry-drift";
import { composeRegistry, type ServedEntry, type StudioKey } from "../src/lib/registry-overlay";

const entry = (organization: string, project: string, apiKey: string, kind: ServedEntry["kind"] = "passed"): ServedEntry => ({ organization, project, apiKey, fingerprint: fingerprintOf(apiKey), kind });
const KEY = (letter: string, tail: string) => `sk-proj-${letter.repeat(16)}${tail}`;

describe("which registry keys count as never having gone through Studio", () => {
  it("takes only the keys the overlay passes through, not the ones Studio holds or serves from its own", () => {
    const served = [entry("Lab", "One", KEY("a", "11111"), "same"), entry("Lab", "Two", KEY("b", "22222"), "newer"), entry("Lab", "Three", KEY("c", "33333"), "studio_only"), entry("Lab", "Four", KEY("d", "44444"))];
    expect(driftOf(served, ["Lab"]).map((item) => item.project)).toEqual(["Four"]);
  });

  it("agrees with the overlay: a key Studio holds or revoked is not reported, one it has not seen is", () => {
    const held = KEY("a", "11111");
    const gone = KEY("b", "22222");
    const unseen = KEY("c", "33333");
    const studio: StudioKey[] = [{ id: 1, fingerprint: fingerprintOf(held), apiKey: held, projectId: "proj_1", projectName: "One", organizationName: "Lab", active: true }];
    const registry = [held, gone, unseen].map((apiKey, index) => ({ organization: "Lab", project: `P${index}`, apiKey }));
    const { served } = composeRegistry(studio, registry, new Set([fingerprintOf(gone)]));
    expect(driftOf(served, ["Lab"]).map((item) => item.lastFour)).toEqual(["3333"]);
  });

  it("tells a key that is not a project key, a team Studio has and a team it lacks apart", () => {
    const served = [entry("Lab", "User", "sk-abcdefghijklmnopqrstuvwx11111"), entry("Lab", "Late", KEY("b", "22222")), entry("New Team", "First", KEY("c", "33333")), entry("", "No team", KEY("d", "44444"))];
    const kinds = Object.fromEntries(driftOf(served, ["Lab"]).map((item) => [item.project, item.kind]));
    expect(kinds).toEqual({ User: "not_project_key", Late: "importable", First: "needs_organization", "No team": "needs_organization" });
  });

  it("matches the team's name the way the registry's names are matched everywhere, across case, spacing and width", () => {
    const served = [entry("114 學習科學A", "P", KEY("a", "11111")), entry("ＬＡＢ  one", "Q", KEY("b", "22222"))];
    expect(driftOf(served, ["114學習科學a", "Lab-One"]).map((item) => item.kind)).toEqual(["importable", "importable"]);
    expect(driftOf(served, []).map((item) => item.kind)).toEqual(["needs_organization", "needs_organization"]);
  });

  it("reports a key once however many labels list it, and orders by team and project", () => {
    const key = KEY("a", "11111");
    const served = [entry("Zed", "Z", KEY("z", "99999")), entry("Lab", "B", key), entry("Lab", "B again", key), entry("Lab", "A", KEY("b", "22222"))];
    expect(driftOf(served, ["Lab", "Zed"]).map((item) => `${item.organization}/${item.project}`)).toEqual(["Lab/A", "Lab/B", "Zed/Z"]);
  });

  it("carries the last four characters and the fingerprint but never the key", () => {
    const key = KEY("k", "12345");
    const [item] = driftOf([entry("Lab", "P", key)], ["Lab"]);
    expect(item).toEqual({ fingerprint: fingerprintOf(key), lastFour: "2345", organization: "Lab", project: "P", kind: "importable" });
    expect(JSON.stringify(item)).not.toContain(key);
    expect(driftId(item.fingerprint)).toBe(item.fingerprint.slice(0, 16));
    expect(shownFingerprint(item.fingerprint)).toBe(item.fingerprint.slice(0, 8));
  });

  it("reports nothing when nothing passes through", () => {
    expect(driftOf([], ["Lab"])).toEqual([]);
  });
});
