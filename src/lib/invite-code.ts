import { createHash, randomBytes } from "node:crypto";

/** 16 random bytes in base64url: 128 bits, so a code cannot be guessed and the hash needs no salt. */
export const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const newInviteCode = (): string => randomBytes(16).toString("base64url");

export const hashInviteCode = (code: string): string => createHash("sha256").update(code).digest("hex");

/** A hash nobody holds the code of, for a row whose link has not been issued yet. */
export const unissuedInviteHash = (): string => hashInviteCode(randomBytes(32).toString("base64url"));
