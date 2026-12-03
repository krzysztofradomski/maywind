// The wire format: what a game sends to POST /v1/e. The SDK builds it and the Worker checks it, and both read the
// rules from this file (the SDK build inlines it; src/validate.ts imports it).
// Shipped games send this shape for good: only ever add to it, or add /v2.

export const PLATFORMS = ["web", "ios", "android", "steam"] as const;
export type Platform = (typeof PLATFORMS)[number];
export const isPlatform = (p: unknown): p is Platform => (PLATFORMS as readonly unknown[]).includes(p);

/** Names of events, stages, items and experiments: letters, digits and _ . : / - up to 64 characters. */
export const NAME = /^[A-Za-z0-9_.:/-]{1,64}$/;

/** The most events one batch may carry. */
export const MAX_EVENTS = 100;

/** The statuses each event type takes. Types not listed here take none. */
export const STATUS = {
  progress: ["start", "complete", "fail"],
  resource: ["source", "sink"],
  ad: ["show", "click", "reward", "fail"],
  error: ["info", "warning", "error", "critical"],
} as const;
export type ProgressStatus = (typeof STATUS.progress)[number];
export type AdAction = (typeof STATUS.ad)[number];
export type Severity = (typeof STATUS.error)[number];

export type WireEvent = { type: string; name?: string; status?: string; value?: number; item?: string; currency?: string; ts: number };
export type WireBatch = {
  key: string; install: string; session: string; platform: Platform; version: string;
  events: WireEvent[];
  ab?: Record<string, string>; // experiment -> variant, sent when it changes
};
