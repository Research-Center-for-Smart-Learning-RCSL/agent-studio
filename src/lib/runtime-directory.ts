import "server-only";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { organizations, projects } from "@/db/schema";
import { directoryRows, type DirectoryRow } from "./directory-rows";

/** Active organizations and projects in the shape of the RCSL `/openai/summary` list that other services already read. */
export async function readDirectory(): Promise<DirectoryRow[]> {
  const [orgRows, projectRows] = await Promise.all([
    db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.active, true)).orderBy(asc(organizations.name)),
    db.select({ id: projects.id, name: projects.name, organizationId: projects.organizationId }).from(projects).where(eq(projects.active, true)).orderBy(asc(projects.name)),
  ]);
  return directoryRows(orgRows, projectRows);
}
