import "server-only";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import type { Account } from "./account-schema";
import { agents, classAgents, classes, organizations, projects, roster, rosterAgents, users } from "@/db/schema";

export type UsableAgent = { id: string; name: string; organization: string; project: string };

/** The given agents that can be used right now: not archived, published, in an active project. Ordered by id. */
export async function usableAgents(ids: string[]): Promise<UsableAgent[]> {
  if (ids.length === 0) return [];
  return db
    .select({ id: agents.id, name: agents.name, organization: organizations.name, project: projects.name })
    .from(agents)
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .innerJoin(organizations, eq(organizations.id, projects.organizationId))
    .where(and(inArray(agents.id, ids), isNull(agents.archivedAt), sql`${agents.publishedVersion} is not null`, eq(projects.active, true)))
    .orderBy(asc(agents.id));
}

export type AccountAgents =
  | { restricted: false }
  | { restricted: true; agents: UsableAgent[] };

/**
 * What the chat backend may let an account use. An account that is a student of a class that is not archived, and not
 * removed from it, may use only the agents of its classes plus the ones given to it by name, a union; every other
 * account is not restricted, and so is any administrator or member of an organization or project, even when they are
 * bound to a class (a teacher trying a link out), unless that person chose to appear as a student (users.appAccess
 * `class`), in which case they are limited like one while they stay bound.
 *
 * The account is found by its email or its Google ID, either one. The two come from the same verified sign-in, and
 * Studio's ID has not been confirmed to equal the chat backend's (design risk 10), so requiring both would turn a
 * mismatch into a student nobody restricts. For the same reason one matched row that is staff and still `full` frees
 * the account, even when another matched row is staff in `class` mode. Agents that cannot be used right now (a draft, archived, or in a
 * deactivated project) are left out, so a student whose agents are all unusable gets an empty list, not freedom.
 */
export async function agentsForAccount(account: Account): Promise<AccountAgents> {
  // With neither, both conditions below would drop their account test and match every row.
  if (account.email === undefined && account.sub === undefined) throw new Error("agentsForAccount needs an email or a Google ID");
  const named = (email: typeof users.email | typeof roster.boundEmail, sub: typeof users.googleSub | typeof roster.boundSub) =>
    or(account.email === undefined ? undefined : eq(email, account.email), account.sub === undefined ? undefined : eq(sub, account.sub));

  const [staff] = await db
    .select({ email: users.email })
    .from(users)
    .where(
      and(
        named(users.email, users.googleSub),
        or(eq(users.isAdmin, true), sql`exists (select 1 from memberships m where m.user_email = ${users.email})`),
        eq(users.appAccess, "full"),
      ),
    )
    .limit(1);
  if (staff) return { restricted: false };

  const bound = await db
    .select({ id: roster.id, classId: roster.classId })
    .from(roster)
    .innerJoin(classes, eq(classes.id, roster.classId))
    .where(and(named(roster.boundEmail, roster.boundSub), isNull(roster.removedAt), isNull(classes.archivedAt)));
  if (bound.length === 0) return { restricted: false };

  const [ofClasses, ofStudents] = await Promise.all([
    db.select({ id: classAgents.agentId }).from(classAgents).where(inArray(classAgents.classId, bound.map((b) => b.classId))),
    db.select({ id: rosterAgents.agentId }).from(rosterAgents).where(inArray(rosterAgents.rosterId, bound.map((b) => b.id))),
  ]);
  const ids = [...new Set([...ofClasses, ...ofStudents].map((r) => r.id))];
  if (ids.length === 0) return { restricted: true, agents: [] };

  const usable = await usableAgents(ids);
  return { restricted: true, agents: usable };
}
