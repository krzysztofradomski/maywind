// The website's one script, built to site/site.js by scripts/build.ts and loaded in every page's <head>, so it sets the
// theme before the first paint. Once the page is read it wires the theme switch, the folded menu on small screens,
// copy buttons on code blocks and the docs search (over /search-index.json, which the site build writes).
// It sets no cookies and asks no other origin; the theme choice stays in this browser's localStorage.

type Entry = { title: string; path: string; section: string; text: string };

const root = document.documentElement;
const THEME = "mw_theme";

const stored = (): string | null => {
	try {
		return localStorage.getItem(THEME);
	} catch {
		return null; // storage is off (private browsing, a file:// page): follow the system
	}
};
const saved = stored();
root.dataset.theme =
	saved === "dark" || saved === "light" ? saved : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";

function themeSwitch() {
	for (const button of document.querySelectorAll<HTMLButtonElement>("button.theme-toggle")) {
		const label = () =>
			button.setAttribute("aria-label", `Switch to the ${root.dataset.theme === "dark" ? "light" : "dark"} theme`);
		label();
		button.addEventListener("click", () => {
			const next = root.dataset.theme === "dark" ? "light" : "dark";
			root.dataset.theme = next;
			try {
				localStorage.setItem(THEME, next);
			} catch {
				// storage is off: the choice lasts until the page is left
			}
			label();
		});
	}
}

function menus() {
	const header = document.querySelector<HTMLElement>(".site-header");
	const toggle = header?.querySelector<HTMLButtonElement>("button.menu-toggle");
	const subs = [...document.querySelectorAll<HTMLButtonElement>(".site-nav .menu > button")];
	if (header && toggle)
		toggle.addEventListener("click", () => {
			const open = toggle.getAttribute("aria-expanded") !== "true";
			toggle.setAttribute("aria-expanded", String(open));
			header.toggleAttribute("data-open", open);
		});
	for (const b of subs)
		b.addEventListener("click", () =>
			b.setAttribute("aria-expanded", String(b.getAttribute("aria-expanded") !== "true")),
		);
	const close = (except: Node | null = null) => {
		for (const b of subs) if (!b.parentElement?.contains(except)) b.setAttribute("aria-expanded", "false");
	};
	document.addEventListener("click", (e) => close(e.target instanceof Node ? e.target : null));
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") close();
	});
}

function copyButtons() {
	if (!navigator.clipboard) return;
	for (const pre of document.querySelectorAll<HTMLElement>(".prose pre")) {
		const code = pre.querySelector("code") ?? pre;
		const text = (code.textContent ?? "").replace(/\n$/, "");
		const button = document.createElement("button");
		button.type = "button";
		button.className = "copy";
		button.textContent = "Copy";
		button.addEventListener("click", () => {
			void navigator.clipboard.writeText(text).then(() => {
				button.textContent = "Copied";
				setTimeout(() => {
					button.textContent = "Copy";
				}, 1500);
			});
		});
		pre.append(button);
	}
}

const isEntry = (e: unknown): e is Entry =>
	typeof e === "object" &&
	e !== null &&
	"title" in e &&
	typeof e.title === "string" &&
	"path" in e &&
	typeof e.path === "string" &&
	"section" in e &&
	typeof e.section === "string" &&
	"text" in e &&
	typeof e.text === "string";

/** The pages with every word of the query, those with it in the title first. */
const rank = (entries: Entry[], query: string): Entry[] => {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return [];
	return entries
		.map((e) => {
			const title = e.title.toLowerCase(),
				text = e.text.toLowerCase();
			if (!words.every((w) => title.includes(w) || text.includes(w))) return null;
			// A word in the title counts most; then how often the words come up, so a page about them beats a mention.
			const often = words.reduce((n, w) => n + Math.min(20, text.split(w).length - 1), 0);
			return { e, score: words.filter((w) => title.includes(w)).length * 100 + often };
		})
		.filter((r): r is { e: Entry; score: number } => r !== null)
		.sort((a, b) => b.score - a.score)
		.map((r) => r.e);
};

function search() {
	const form = document.querySelector<HTMLFormElement>("form.docs-search");
	const input = form?.querySelector("input");
	const list = form?.querySelector(".results");
	if (!form || !input || !list) return;
	form.hidden = false;
	let index: Promise<Entry[]> | null = null;
	const load = () => {
		index ??= fetch("/search-index.json")
			.then((r) => (r.ok ? r.json() : []))
			.then((data: unknown) => (Array.isArray(data) ? data.filter(isEntry) : []))
			.catch(() => []);
		return index;
	};
	input.addEventListener("focus", () => void load());
	input.addEventListener("input", async () => {
		const query = input.value;
		const found = rank(await load(), query).slice(0, 8);
		if (input.value !== query) return; // a newer query is on its way
		list.replaceChildren(
			...found.map((e) => {
				const li = document.createElement("li");
				const a = document.createElement("a");
				a.href = e.path;
				a.textContent = e.title;
				const where = document.createElement("small");
				where.textContent = e.section;
				a.append(where);
				li.append(a);
				return li;
			}),
		);
	});
	form.addEventListener("submit", (e) => {
		e.preventDefault();
		list.querySelector("a")?.click();
	});
}

/** The docs' page list is folded on a small screen and open on a wide one. */
function docsList() {
	const toc = document.querySelector<HTMLDetailsElement>("details.docs-toc");
	if (toc && matchMedia("(min-width: 901px)").matches) toc.open = true;
}

const ready = () => {
	themeSwitch();
	menus();
	copyButtons();
	search();
	docsList();
};
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready);
else ready();
