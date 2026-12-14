import { createHash, createHmac, randomBytes } from "node:crypto";

/** 16 random bytes in base64url: 128 bits, so a code cannot be guessed and the hash needs no salt. */
export const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const newInviteCode = (): string => randomBytes(16).toString("base64url");

export const hashInviteCode = (code: string): string => createHash("sha256").update(code).digest("hex");

/** A hash nobody holds the code of, for a row whose link has not been issued yet. */
export const unissuedInviteHash = (): string => hashInviteCode(randomBytes(32).toString("base64url"));

/**
 * The code of a student's current link, worked out from a server key, the row and how many links the row has had. The
 * database holds only the hash (so a copy of it opens nothing), yet a teacher can see the same link again; a new
 * generation gives a new code, and the old one stops matching the stored hash. `key` is the base64 server key.
 */
export function deriveInviteCode(key: string, rosterId: string, generation: number): string {
  const subkey = createHmac("sha256", Buffer.from(key, "base64")).update("agent-studio/class-invite/v1").digest();
  return createHmac("sha256", subkey).update(`${rosterId}:${generation}`).digest().subarray(0, 16).toString("base64url");
}
