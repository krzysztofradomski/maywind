// What GET /status.json says, and the words the public status page uses for it. Plain types and strings only, so the
// page's script (status/main.ts) and the Worker (src/status.ts) share them.

export const COMPONENTS = ["intake", "config", "admin", "jobs", "email", "ai"] as const;
export type Component = (typeof COMPONENTS)[number];

/** What each component is, for people. */
export const COMPONENT_LABELS: Record<Component, string> = {
	intake: "Event collection",
	config: "Remote config",
	admin: "Admin and API",
	jobs: "Background jobs",
	email: "Email",
	ai: "AI",
};

type State = "up" | "down" | "unknown";
/** One day: `checks` 5-minute slots were due, `up` of them passed. Nothing is known of a day with no checks due. */
export type StatusDay = { day: string; up: number; checks: number };
export type StatusNote = { id: number; ts: number; title: string; body: string; resolved_at: number | null };
export type StatusComponent = { name: Component; now: State; days: StatusDay[] };
export type StatusPage = { components: StatusComponent[]; notes: StatusNote[] };
