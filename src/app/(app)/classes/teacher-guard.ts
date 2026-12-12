import "server-only";
import { z } from "zod";
import { canOpenClasses } from "@/lib/access";
import { ForbiddenError, requireUser } from "@/lib/authz";

export const idSchema = z.string().uuid();

/**
 * The signed-in person, refused unless they may use the class pages at all. Server actions are public endpoints, so
 * every one of them calls this before it looks at anything the caller sent.
 */
export async function teacher() {
  const user = await requireUser();
  if (!canOpenClasses(user)) throw new ForbiddenError();
  return user;
}
