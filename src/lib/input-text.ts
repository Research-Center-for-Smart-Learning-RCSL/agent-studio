import { z } from "zod";

// A NUL byte is valid JSON text but not valid in PostgreSQL text, and these strings reach the audit log.
export const registryText = z.string().trim().min(1, "必填").max(300).refine((s) => !s.includes("\0"), "不可包含空字元");
