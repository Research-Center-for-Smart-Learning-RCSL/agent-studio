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

/**
 * Where each kind exists, so the settings page can say which kinds exist only on the web. `both` is the web and the robot, `web` only
 * the web, `robot` only the robot. No kind exists on the robot alone today: the touch of a body part is also possible on
 * the web, by clicking the robot on the screen. A Record, so a new kind cannot be added without saying where it exists.
 */
export type ClassInputEnvironment = "both" | "web" | "robot";

export const CLASS_INPUT_ENVIRONMENTS: Record<ClassInputKind, ClassInputEnvironment> = {
  text: "both",
  next_button: "web",
  touch: "both",
  attachment: "both",
};

export const DEFAULT_RED_THRESHOLD = 3;
export const DEFAULT_YELLOW_THRESHOLD = 6;
