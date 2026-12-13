/**
 * The bot avatar's motion rules, with no DOM and no platform reads.
 *
 * Every animated property is a spring: the frame advances a value toward a target with a velocity,
 * which is what makes the squash recover with a small overshoot instead of snapping. The targets
 * come from three slow signals (breathing, gaze drift, blink schedule) plus one event (a new AI
 * message squeezes the body for ~260ms).
 *
 * Why the integration lives here: the browser product is hard to assert in a vm, but "the spring
 * converges, the blink window is 3–7s, the squash envelope returns to 0" can be checked directly.
 * @module services/ui/bot-avatar/rules
 */

/** One spring value. `velocity` is in value-units per second. */
export interface SpringState {
  value: number;
  velocity: number;
}

/** Blink timing in ms: close + hold + open. */
export const BA_BLINK_MS = 220;
/** Idle breathing period in ms. */
export const BA_BREATH_MS = 3400;
/** New-message squash envelope in ms. */
export const BA_SQUASH_MS = 260;

/** Clamp the simulation step so a background tab that resumes cannot explode the spring. */
function clampDt(dtMs: number): number {
  if (!Number.isFinite(dtMs) || dtMs <= 0) return 0;
  return Math.min(32, dtMs);
}

/**
 * One damped-spring step (semi-implicit Euler).
 * @param current - current value.
 * @param velocity - current velocity (value-units/second).
 * @param target - the value the spring is pulling toward.
 * @param dtMs - elapsed milliseconds (clamped to 32).
 * @param stiffness - spring constant; 120 is soft, 260 is a quick squash.
 * @param damping - velocity damping; higher means less overshoot.
 * @returns The next value and velocity.
 */
export function baSpringStep(
  current: number,
  velocity: number,
  target: number,
  dtMs: number,
  stiffness: number,
  damping: number,
): SpringState {
  const dt = clampDt(dtMs) / 1000;
  if (!dt) return { value: current, velocity: velocity };
  const accel = (target - current) * stiffness - velocity * damping;
  const nextV = velocity + accel * dt;
  return { value: current + nextV * dt, velocity: nextV };
}

/** Breathing offset in viewBox units; positive floats the body down a hair. */
export function baBreathOffset(phaseMs: number): number {
  return Math.sin((phaseMs / BA_BREATH_MS) * Math.PI * 2) * 0.5;
}

/**
 * Squash envelope: 0 outside the window, a smooth 0→1→0 hump inside it. `elapsed` is ms since
 * the pulse started.
 */
export function baSquashEnvelope(elapsed: number): number {
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= BA_SQUASH_MS) return 0;
  return Math.sin((elapsed / BA_SQUASH_MS) * Math.PI);
}

/** Blink value: 0 = open, 1 = closed. The triangle peaks mid-window. */
export function baBlinkAmount(elapsed: number): number {
  if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= BA_BLINK_MS) return 0;
  const half = BA_BLINK_MS / 2;
  return elapsed <= half ? elapsed / half : (BA_BLINK_MS - elapsed) / half;
}

/** Next blink delay: 3000–7000ms, derived from `random()` so the schedule is testable. */
export function baNextBlinkDelay(random: number): number {
  const r = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;
  return 3000 + r * 4000;
}

/** New gaze target in [-limit, limit], centring `random() === .5` at 0. */
export function baGazeTarget(random: number, limit: number): number {
  const r = Number.isFinite(random) ? Math.min(1, Math.max(0, random)) : 0.5;
  return (r * 2 - 1) * limit;
}

/**
 * Whether an instance should advance this frame. Historical rows, hidden avatars, custom images,
 * the offscreen case and reduced-motion all render one static frame instead of running springs.
 */
export function baShouldAnimate(live: boolean, visible: boolean, hasImage: boolean, reduced: boolean): boolean {
  return live && visible && !hasImage && !reduced;
}
