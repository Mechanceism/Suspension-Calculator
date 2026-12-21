/**
 * Round 19: a test's time limit, or a time it must finish within, scaled by this computer's speed (measured by
 * vitest.config.ts against the reference computer; at least 1). On the reference computer `slow(ms)` is `ms`.
 */
export const speedFactor = Math.max(1, Number(process.env.SUSP_SPEED_FACTOR) || 1);
export const slow = (ms: number) => Math.round(ms * speedFactor);
