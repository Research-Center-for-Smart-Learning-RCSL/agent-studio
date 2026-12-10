/**
 * The Google account ID from a sign-in profile, or null when the profile has none or it is not a plausible ID.
 * Google's `sub` is a string of digits today; the check only refuses what cannot be an identifier (empty, spaces,
 * very long), so a change of format would not silently stop the recording.
 */
export function googleSubOf(profile: { sub?: unknown } | null | undefined): string | null {
  const sub = profile?.sub;
  return typeof sub === "string" && /^\S{1,255}$/.test(sub) ? sub : null;
}
