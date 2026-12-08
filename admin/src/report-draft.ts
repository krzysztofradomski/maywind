// What the Reports page (reports.tsx) keeps of a report while it is edited, and what it sends: plain functions, so the
// unit tests can read them without a DOM.

// As the Worker stores them (src/reports.ts).
type Schedule = { every: "day" | "week" | "month"; hour: number; weekday?: number; monthday?: number };
type Content = {
	summary: boolean;
	findings: boolean;
	experiments: boolean;
	errors: boolean;
	dashboard?: string;
	segment?: string;
};
export type Report = {
	id: string;
	name: string;
	schedule: Schedule;
	content: Content;
	channels: string[];
	last_sent: number | null;
	last_error: string | null;
	created_by: string;
};

export const SECTIONS: [keyof Pick<Content, "summary" | "findings" | "experiments" | "errors">, string][] = [
	["summary", "Headline figures, with their change and a sparkline"],
	["findings", "Findings"],
	["experiments", "Running experiments and their verdicts"],
	["errors", "New errors and resolved ones that came back"],
];
// Monday first, as a week is read; the Worker counts from Sunday (0).
export const WEEKDAYS: [number, string][] = [
	[1, "Monday"],
	[2, "Tuesday"],
	[3, "Wednesday"],
	[4, "Thursday"],
	[5, "Friday"],
	[6, "Saturday"],
	[0, "Sunday"],
];
export const hh = (h: number) => `${String(h).padStart(2, "0")}:00 UTC`;

/** When a report goes out, in a few words. */
export function describeSchedule(s: Schedule): string {
	if (s.every === "day") return `Every day at ${hh(s.hour)}, covering yesterday`;
	if (s.every === "week")
		return `Every ${WEEKDAYS.find(([d]) => d === s.weekday)?.[1] ?? "week"} at ${hh(s.hour)}, covering the 7 days before`;
	return `On day ${s.monthday ?? 1} of each month at ${hh(s.hour)}, covering the 30 days before`;
}

// The form's fields, as typed.
export type Draft = {
	id: string | null;
	name: string;
	every: Schedule["every"];
	hour: number;
	weekday: number;
	monthday: number;
	summary: boolean;
	findings: boolean;
	experiments: boolean;
	errors: boolean;
	dashboard: string;
	segment: string;
	channels: string[];
};
export const EMPTY: Draft = {
	id: null,
	name: "",
	every: "week",
	hour: 8,
	weekday: 1,
	monthday: 1,
	summary: true,
	findings: true,
	experiments: false,
	errors: false,
	dashboard: "",
	segment: "",
	channels: [],
};

export function draftOf(r: Report): Draft {
	return {
		...EMPTY,
		id: r.id,
		name: r.name,
		every: r.schedule.every,
		hour: r.schedule.hour,
		weekday: r.schedule.weekday ?? 1,
		monthday: r.schedule.monthday ?? 1,
		summary: r.content.summary,
		findings: r.content.findings,
		experiments: r.content.experiments,
		errors: r.content.errors,
		dashboard: r.content.dashboard ?? "",
		segment: r.content.segment ?? "",
		channels: r.channels,
	};
}

/** What the form sends. A portfolio report sends no dashboard, segment, experiments or errors. */
export function reportBody(d: Draft, portfolio: boolean) {
	const schedule: Schedule =
		d.every === "day"
			? { every: "day", hour: d.hour }
			: d.every === "week"
				? { every: "week", hour: d.hour, weekday: d.weekday }
				: { every: "month", hour: d.hour, monthday: d.monthday };
	const content = portfolio
		? { summary: d.summary, findings: d.findings }
		: {
				summary: d.summary,
				findings: d.findings,
				experiments: d.experiments,
				errors: d.errors,
				...(d.dashboard ? { dashboard: d.dashboard } : {}),
				...(d.segment ? { segment: d.segment } : {}),
			};
	return { name: d.name, schedule, content, channels: d.channels };
}
