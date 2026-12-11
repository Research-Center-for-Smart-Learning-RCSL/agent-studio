import { randomInt } from "node:crypto";

// No 0, 1, I or O: a code is read off a screen and typed on a tablet.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CLASS_CODE_LENGTH = 6;

/** A class code identifies a class; it is not a secret, so it is short enough to type. */
export function newClassCode(): string {
  let code = "";
  for (let i = 0; i < CLASS_CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return code;
}

export const CLASS_CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${CLASS_CODE_LENGTH}}$`);
