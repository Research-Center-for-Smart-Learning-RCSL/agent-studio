/**
 * The kinds of student input a class may count as a valid interaction, which is what the red and yellow thresholds
 * count. Only inputs the student chose to give are here. Two kinds of turn are not, because the student did nothing:
 * a `NEXT STEP` that the client sends when the agent's reply carries a [NEXT STEP] tag (the designer decided it, in
 * the web chat and on the robot alike), and a `TIMEOUT`. Neither is a setting; the report never counts them.
 *
 * The environments differ. `next_button` is the green Next button of the web chat box, which sends a lower-case
 * `next` when the box is empty, so it exists only on the web. `touch` is a body part of the robot being touched: on the
 * web by clicking the robot on the screen, on the robot by touching it. Text and attachments exist in both. Telling `next` from `NEXT STEP` is therefore a
 * case-sensitive comparison, and normalizing the case would count the automatic turns as the student's own.
 * See docs/design.md.
 */
export const CLASS_INPUT_KINDS = ["text", "next_button", "touch", "attachment"] as const;

export type ClassInputKind = (typeof CLASS_INPUT_KINDS)[number];

export const DEFAULT_COUNTED_INPUTS: readonly ClassInputKind[] = CLASS_INPUT_KINDS;

export const DEFAULT_RED_THRESHOLD = 3;
export const DEFAULT_YELLOW_THRESHOLD = 6;
