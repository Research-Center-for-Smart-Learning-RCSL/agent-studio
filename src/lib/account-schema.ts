import { z } from "zod";

// A field the caller does not have may be left out or null. The ID is held to what Studio stores (google-sub.ts): a
// stricter rule here would turn some stored ID into a request the chat backend reads as "no limit".
const absent = <T extends z.ZodType>(type: T) => type.nullish().transform((v) => v ?? undefined);

/** Who is asking about: the verified Google email and account ID the chat backend holds. At least one is needed. */
export const accountSchema = z
  .object({
    email: absent(z.string().trim().toLowerCase().min(3).max(320)),
    sub: absent(z.string().regex(/^\S{1,255}$/)),
  })
  .refine((v) => v.email !== undefined || v.sub !== undefined, "email or sub is required");

export type Account = { email?: string; sub?: string };
