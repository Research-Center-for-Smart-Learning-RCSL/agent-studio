/** The versions of a skill that a change made here has just confirmed. */
type Confirmed = { defaultVersion?: string; latestVersion?: string; at: number };

/** How long a confirmed change outranks a read. Long enough for a read that lags behind, short enough for someone else's later change to show. */
const settleMs = 60_000;

const confirmed = new Map<string, Confirmed>();

/** Remembers what OpenAI answered to a change, because a read made right after it can still return the versions from before. */
export function confirmSkill(id: string, change: { defaultVersion?: string; latestVersion?: string }, now = Date.now()) {
  confirmed.set(id, { ...recent(id, now), ...change, at: now });
}

/** A deleted version may be the latest one, so only a read can tell which is the latest now. */
export function forgetLatest(id: string) {
  const known = confirmed.get(id);
  if (known) confirmed.set(id, { defaultVersion: known.defaultVersion, at: known.at });
}

function recent(id: string, now: number) {
  const known = confirmed.get(id);
  return known && now - known.at < settleMs ? known : undefined;
}

/** A skill as just read, with the versions a recent change confirmed in place of older ones. */
export function settleSkill<S extends { id: string; defaultVersion: string; latestVersion: string }>(skill: S, now = Date.now()): S {
  const known = recent(skill.id, now);
  if (!known) return skill;
  return {
    ...skill,
    defaultVersion: known.defaultVersion ?? skill.defaultVersion,
    latestVersion: Number(known.latestVersion ?? 0) > Number(skill.latestVersion) ? known.latestVersion! : skill.latestVersion,
  };
}
