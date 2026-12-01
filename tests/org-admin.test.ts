import { describe, expect, it } from "vitest";
import { canGrantSecret, canManageOrganization, canManageSecret, managedOrganizations, membershipOrganization, newSecretOwner, grantEffect, projectsOutsideOrganization, roleFitsScope } from "../src/lib/org-admin";

const managed = new Set(["org-a"]);

describe("projectsOutsideOrganization", () => {
  const known = [
    { id: "p1", organizationId: "o1" },
    { id: "p2", organizationId: "o1" },
    { id: "p3", organizationId: "o2" },
  ];
  it("returns nothing when every requested project belongs to the organization", () => {
    expect(projectsOutsideOrganization(["p1", "p2"], known, "o1")).toEqual([]);
  });
  it("names projects of another organization and projects that do not exist", () => {
    expect(projectsOutsideOrganization(["p1", "p3", "missing"], known, "o1")).toEqual(["p3", "missing"]);
  });
  it("flags everything when the organization has none of them", () => {
    expect(projectsOutsideOrganization(["p1"], known, "o9")).toEqual(["p1"]);
  });
});

describe("grantEffect", () => {
  it("is new when the person holds nothing on the target", () => {
    expect(grantEffect("editor", null, null)).toBe("new");
    expect(grantEffect("editor", null, "viewer")).toBe("new");
  });
  it("is unchanged when the role is already held", () => {
    expect(grantEffect("editor", "editor", null)).toBe("unchanged");
  });
  it("raises and lowers an existing role", () => {
    expect(grantEffect("editor", "viewer", null)).toBe("raise");
    expect(grantEffect("viewer", "editor", null)).toBe("lower");
  });
  it("is ineffective when the organization role already covers it", () => {
    expect(grantEffect("viewer", null, "editor")).toBe("ineffective");
    expect(grantEffect("editor", null, "editor")).toBe("ineffective");
    expect(grantEffect("editor", "viewer", "manager")).toBe("ineffective");
  });
  it("still lowers a project role that the organization role does not cover", () => {
    // Organization viewer plus project editor: granting viewer on the project takes effective access from editor to viewer.
    expect(grantEffect("viewer", "editor", "viewer")).toBe("lower");
    expect(grantEffect("editor", "viewer", "viewer")).toBe("raise");
  });
});

describe("organization manager rules", () => {
  it("keeps the manager role to whole organizations", () => {
    expect(roleFitsScope("organization", "manager")).toBe(true);
    expect(roleFitsScope("project", "manager")).toBe(false);
    expect(roleFitsScope("project", "editor")).toBe(true);
  });

  it("resolves a membership's organization from its scope", () => {
    expect(membershipOrganization("organization", "org-a", null)).toBe("org-a");
    expect(membershipOrganization("project", "proj-1", "org-b")).toBe("org-b");
    expect(membershipOrganization("project", "proj-gone", null)).toBeNull();
  });

  it("lets a manager act only inside the organizations they manage", () => {
    expect(canManageOrganization(false, managed, "org-a")).toBe(true);
    expect(canManageOrganization(false, managed, "org-b")).toBe(false);
    expect(canManageOrganization(false, managed, null)).toBe(false);
    expect(canManageOrganization(true, new Set(), "org-b")).toBe(true);
  });

  it("keeps global secrets, and other organizations' secrets, from managers", () => {
    expect(canManageSecret(false, managed, "org-a")).toBe(true);
    expect(canManageSecret(false, managed, null)).toBe(false);
    expect(canManageSecret(false, managed, "org-b")).toBe(false);
    expect(canManageSecret(true, new Set(), null)).toBe(true);
  });

  it("makes a manager name a managed organization for a new secret", () => {
    expect(newSecretOwner(false, managed, "org-a")).toEqual({ ok: true, owner: "org-a" });
    expect(newSecretOwner(false, managed, "org-b")).toEqual({ ok: false });
    expect(newSecretOwner(false, managed, undefined)).toEqual({ ok: false });
    expect(newSecretOwner(true, managed, "")).toEqual({ ok: true, owner: null });
  });

  it("grants a manager's secret only to projects of the same organization", () => {
    expect(canGrantSecret(false, managed, "org-a", "org-a")).toBe(true);
    expect(canGrantSecret(false, managed, "org-a", "org-b")).toBe(false);
    expect(canGrantSecret(false, managed, null, "org-a")).toBe(false);
    expect(canGrantSecret(true, managed, null, "org-b")).toBe(true);
  });

  it("collects the organizations a person manages", () => {
    const rows = [
      { organizationId: "org-a", role: "manager" as const },
      { organizationId: "org-b", role: "editor" as const },
      { organizationId: null, role: "manager" as const },
    ];
    expect([...managedOrganizations(rows)]).toEqual(["org-a"]);
  });
});
