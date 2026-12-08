// The Data page (in a game's navigation, for members who analyse): the game's raw events as a file. Download asks
// the Worker for the range a page at a time (src/export.ts) and writes each page as it comes: straight to a file where
// the browser offers a save picker, else into a Blob saved at the end. So no request does much work and a large game
// never sits whole in one reply. Cancel stops after the page in hand, and nothing is saved.
import { useRef, useState } from "preact/hooks";
import { EVENT_TYPES } from "../../sdk/wire.ts";
import { DOWNLOAD_PAGE, MAX_RANGE_DAYS, type RawEvent, toCsv, toNdjson } from "../../src/export-files.ts";
import { addDays, api, useApp } from "./lib.ts";

type Format = "csv" | "ndjson";
/** next is an opaque cursor: sent back as after, as it came. */
type Page = { events: RawEvent[]; next: string | null };
const MIME: Record<Format, string> = { csv: "text/csv", ndjson: "application/x-ndjson" };

// Where a download's pages go: a file the browser writes as they come, or parts kept for a Blob.
type Sink = { write: (chunk: string) => Promise<void>; close: () => Promise<void>; abort: () => Promise<void> };
type SavePicker = (o: {
	suggestedName: string;
	types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ createWritable: () => Promise<Sink> }>;

// The File System Access API's picker is in Chromium only and not in TypeScript's DOM types: read it if it is there.
// The cast through unknown is the one place that says what shape it has.
const savePicker = () => (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;

async function openSink(name: string, format: Format): Promise<Sink | null> {
	const pick = savePicker();
	if (pick) {
		try {
			const handle = await pick({
				suggestedName: name,
				types: [{ description: format.toUpperCase(), accept: { [MIME[format]]: [`.${format}`] } }],
			});
			return await handle.createWritable();
		} catch (e) {
			// Closing the picker is a choice, not an error.
			if (e instanceof Error && e.name === "AbortError") return null;
			throw e;
		}
	}
	const parts: string[] = [];
	return {
		write: async (chunk) => {
			parts.push(chunk);
		},
		close: async () => {
			const a = Object.assign(document.createElement("a"), {
				href: URL.createObjectURL(new Blob(parts, { type: MIME[format] })),
				download: name,
			});
			a.click();
			URL.revokeObjectURL(a.href);
		},
		abort: async () => {
			parts.length = 0;
		},
	};
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

export function DataPage() {
	const { game } = useApp();
	const [to, setTo] = useState(todayUtc);
	const [from, setFrom] = useState(() => addDays(todayUtc(), -6));
	const [format, setFormat] = useState<Format>("csv");
	const [types, setTypes] = useState<string[]>(EVENT_TYPES);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const cancelled = useRef(false);
	if (!game) return null;

	const download = async () => {
		const name = `${game.id}-events-${from}-to-${to}.${format}`;
		const only = types.length === EVENT_TYPES.length ? "" : `&types=${types.join(",")}`;
		setError("");
		setStatus("");
		cancelled.current = false;
		setBusy(true);
		let sink: Sink | null = null;
		let saved = 0;
		try {
			sink = await openSink(name, format);
			if (!sink) return;
			let after: string | null = null;
			for (;;) {
				const page: Page = await api<Page>(
					`/games/${game.id}/events?from=${from}&to=${to}${only}&limit=${DOWNLOAD_PAGE}${after === null ? "" : `&after=${encodeURIComponent(after)}`}`,
				);
				const text = format === "csv" ? toCsv(page.events, after === null) : toNdjson(page.events);
				if (text) await sink.write(text);
				saved += page.events.length;
				if (cancelled.current) {
					await sink.abort();
					setStatus(`Cancelled after ${saved.toLocaleString()} events: nothing was saved.`);
					return;
				}
				if (page.next === null) break;
				after = page.next;
				const last = page.events.at(-1);
				setStatus(`${saved.toLocaleString()} events so far${last ? `, the last from ${last.day}` : ""}…`);
			}
			await sink.close();
			setStatus(`Saved ${saved.toLocaleString()} events to ${name}.`);
		} catch (e) {
			await sink?.abort().catch(() => {});
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<div class="head">
				<div>
					<h1>Data</h1>
					<p class="sub">
						Every event this game has stored, as a file: CSV for a spreadsheet, NDJSON for a warehouse such as BigQuery,
						DuckDB or ClickHouse. Days are UTC, by each event's own time; a download covers at most {MAX_RANGE_DAYS}{" "}
						days and is fetched {DOWNLOAD_PAGE.toLocaleString()} events at a time.
					</p>
				</div>
			</div>
			<section class="panel stack settings-card">
				<h2>Download raw events</h2>
				<form
					class="stack"
					onSubmit={(e) => {
						e.preventDefault();
						void download();
					}}
				>
					<div class="row">
						<label class="field">
							<span>From</span>
							<input
								class="input"
								type="date"
								required
								value={from}
								max={to}
								onChange={(e) => setFrom(e.currentTarget.value)}
							/>
						</label>
						<label class="field">
							<span>To</span>
							<input
								class="input"
								type="date"
								required
								value={to}
								min={from}
								onChange={(e) => setTo(e.currentTarget.value)}
							/>
						</label>
						<label class="field">
							<span>Format</span>
							<select
								class="input"
								value={format}
								onChange={(e) => setFormat(e.currentTarget.value === "ndjson" ? "ndjson" : "csv")}
							>
								<option value="csv">CSV</option>
								<option value="ndjson">NDJSON</option>
							</select>
						</label>
					</div>
					<fieldset class="access-games">
						<legend>Event types</legend>
						{EVENT_TYPES.map((t) => (
							<label key={t}>
								<input
									type="checkbox"
									checked={types.includes(t)}
									onChange={(e) =>
										setTypes(
											e.currentTarget.checked
												? EVENT_TYPES.filter((x) => x === t || types.includes(x))
												: types.filter((x) => x !== t),
										)
									}
								/>{" "}
								{t}
							</label>
						))}
					</fieldset>
					<div class="row">
						<button class="btn primary" type="submit" disabled={busy || !types.length}>
							Download
						</button>
						{busy && (
							<button
								class="btn"
								type="button"
								onClick={() => {
									cancelled.current = true;
									setStatus("Cancelling after the page in hand…");
								}}
							>
								Cancel
							</button>
						)}
					</div>
					{!types.length && <p class="muted">Pick at least one event type.</p>}
					<p role="status">{status}</p>
					{error && (
						<p class="err" role="alert">
							{error}
						</p>
					)}
				</form>
			</section>
		</>
	);
}
