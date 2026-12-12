import { z } from "zod";

/** Who is asking about: the verified Google email and account ID the chat backend holds. At least one is needed. */
export const accountSchema = z
  .object({
    email: z.string().trim().toLowerCase().min(3).max(320).optional(),
    sub: z.string().regex(/^[A-Za-z0-9_-]{1,255}$/).optional(),
  })
  .refine((v) => v.email !== undefined || v.sub !== undefined, "email or sub is required");

export type Account = z.infer<typeof accountSchema>;
