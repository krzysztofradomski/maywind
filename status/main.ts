// The public status page's script: reads /status.json and hands it to draw (status/draw.ts).

import type { StatusPage } from "../src/status-shape.ts";
import { draw, drawFailure } from "./draw.ts";

async function load(): Promise<void> {
	try {
		const res = await fetch("/status.json");
		if (!res.ok) throw new Error(String(res.status));
		const page: unknown = await res.json();
		// The Worker made this reply from the StatusPage type (src/status.ts); it comes from our own origin.
		draw(document, page as StatusPage);
	} catch {
		drawFailure(document);
	}
}

void load();
