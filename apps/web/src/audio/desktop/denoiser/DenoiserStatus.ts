/**
 * What became of noise suppression for a microphone: running, unable to start or run, or stopped because the
 * computer could not keep up with it.
 */
export type DenoiserStatus = "active" | "failed" | "overloaded";
