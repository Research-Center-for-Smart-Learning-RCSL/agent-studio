import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { retiredClassCodes } from "@/db/schema";
import { newClassCode } from "./class-code";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A new class code that no class has retired. Retired codes stay readable for reports, so a code must name one class
 * for good; drawing again is rare (about one in a billion per retired code), so a few tries are plenty.
 */
export async function drawClassCode(tx: Tx): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = newClassCode();
    const [taken] = await tx.select({ code: retiredClassCodes.code }).from(retiredClassCodes).where(eq(retiredClassCodes.code, code)).limit(1);
    if (!taken) return code;
  }
  throw new Error("could not draw an unused class code");
}
