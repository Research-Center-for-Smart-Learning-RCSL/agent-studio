/**
 * The kinds of student input a turn can carry. Besides typed text, the tablet and robot send control inputs on the
 * student's behalf (NEXT STEP, BELLY TOUCHED, TIMEOUT, an attachment marker). Each class chooses which kinds count as
 * a valid interaction; docs/design.md explains why that matters for the traffic-light thresholds.
 */
export const CLASS_INPUT_KINDS = ["text", "next_step", "belly_touched", "timeout", "attachment"] as const;

export type ClassInputKind = (typeof CLASS_INPUT_KINDS)[number];

export const DEFAULT_COUNTED_INPUTS: readonly ClassInputKind[] = CLASS_INPUT_KINDS;

export const DEFAULT_RED_THRESHOLD = 3;
export const DEFAULT_YELLOW_THRESHOLD = 6;
