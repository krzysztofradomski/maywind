// The wind field: streaks of light blowing left to right. Each streak can be one player's event.
// Lanes are altitudes; a streak can hold its lane, climb to another, or sink and fade.
// A breeze is decoration, not players: coloured streaks the field sends by itself, so many a second.

export type Gust = {
	y: number; // lane, 0 (top) to 1 (bottom)
	to?: number; // lane it ends in; lower number = climbs
	color: string; // CSS colour or var(--name)
	kind?: "flow" | "fall" | "burst";
	quiet?: boolean; // thinner and dimmer: "still here", not "something happened"
	delay?: number; // ms before it appears
};

type P = {
	x: number;
	y: number;
	y0: number;
	y1: number;
	v: number;
	len: number;
	w: number;
	color: string;
	alpha: number;
	kind: string;
	born: number;
	phase: number;
	ambient: boolean;
};

const BREEZE = ["var(--s1)", "var(--s1)", "var(--s2)", "var(--s2)", "var(--s4)", "var(--s3)"];

export function wind(canvas: HTMLCanvasElement, ambientCount = 24, breeze = 0) {
	const ctx = canvas.getContext("2d")!;
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	let W = 0,
		H = 0,
		raf = 0,
		last = performance.now(),
		stopped = false;
	let ps: P[] = [];
	const colors = new Map<string, string>();
	const resolve = (c: string) => {
		if (!c.startsWith("var(")) return c;
		let v = colors.get(c);
		if (!v) {
			v = getComputedStyle(canvas).getPropertyValue(c.slice(4, -1)).trim() || "#888";
			colors.set(c, v);
		}
		return v;
	};
	const size = () => {
		const r = canvas.getBoundingClientRect(),
			d = Math.min(2, devicePixelRatio || 1);
		W = r.width;
		H = r.height;
		canvas.width = Math.round(W * d);
		canvas.height = Math.round(H * d);
		ctx.setTransform(d, 0, 0, d, 0, 0);
	};
	const ro = new ResizeObserver(size);
	ro.observe(canvas);
	size();
	// Theme changes swap the CSS variables, so forget resolved colours when the theme attribute flips.
	const mo = new MutationObserver(() => colors.clear());
	mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

	const ambient = (x?: number): P => {
		const y = Math.random();
		return {
			x: x ?? -120,
			y,
			y0: y,
			y1: y,
			v: 30 + Math.random() * 80,
			len: 60 + Math.random() * 160,
			w: 1,
			color: "var(--ink-3)",
			alpha: 0.08 + Math.random() * 0.2,
			kind: "flow",
			born: 0,
			phase: Math.random() * 6.28,
			ambient: true,
		};
	};
	const setAmbient = (n: number) => {
		const have = ps.filter((p) => p.ambient).length;
		for (let i = have; i < n; i++) ps.push(ambient(Math.random() * (W || 800)));
		if (have > n) {
			let drop = have - n;
			ps = ps.filter((p) => !(p.ambient && drop-- > 0));
		}
	};
	setAmbient(still ? 0 : ambientCount);

	function gust(g: Gust) {
		if (still) return;
		const now = performance.now() + (g.delay ?? 0);
		if (g.kind === "burst") {
			ps.push({
				x: 0,
				y: g.y,
				y0: g.y,
				y1: g.y,
				v: 0,
				len: (0.25 + Math.random() * 0.6) * W,
				w: 2,
				color: g.color,
				alpha: 1,
				kind: "burst",
				born: now,
				phase: 0,
				ambient: false,
			});
			return;
		}
		const to = g.kind === "fall" ? Math.min(1.05, g.y + 0.22) : (g.to ?? g.y);
		const y0 = g.y + (Math.random() - 0.5) * 0.02;
		// A streak takes 5 to 8 seconds to cross, so the field stays readable.
		ps.push({
			x: -10,
			y: y0,
			y0,
			y1: to + (y0 - g.y),
			v: (W || 900) / (5 + Math.random() * 3),
			len: (W || 900) * (0.14 + Math.random() * 0.12),
			w: g.quiet ? 1.6 : 2.6,
			color: g.color,
			alpha: g.quiet ? 0.6 : 1,
			kind: g.kind ?? "flow",
			born: now,
			phase: Math.random() * 6.28,
			ambient: false,
		});
	}
	// The breeze: nine lanes; a streak holds its lane, loudly or quietly, or climbs to the next. Now and then one
	// falls, and rarely something bursts.
	let nextBreeze = 0;
	const blow = () => {
		const y = 0.1 + Math.floor(Math.random() * 9) * 0.1,
			color = BREEZE[Math.floor(Math.random() * BREEZE.length)],
			r = Math.random();
		if (r < 0.03) gust({ y, color: "var(--sun)", kind: "burst" });
		else if (r < 0.1) gust({ y, color: "var(--down)", kind: "fall" });
		else if (r < 0.45) gust({ y, to: Math.max(0.1, y - 0.1), color });
		else gust({ y, color, quiet: r < 0.75 });
	};

	function frame(now: number) {
		if (stopped) return;
		const dt = Math.min(0.05, (now - last) / 1000);
		last = now;
		if (breeze && now >= nextBreeze) {
			blow();
			// Uneven gaps that average out at the rate asked for.
			nextBreeze = now + ((0.5 + Math.random()) * 1000) / breeze;
		}
		ctx.clearRect(0, 0, W, H);
		ctx.lineCap = "round";
		for (const p of ps) {
			if (p.born > now) continue;
			p.x += p.v * dt;
			const t = Math.max(0, Math.min(1, p.x / (W || 1)));
			const ease = t * t * (3 - 2 * t);
			const yFrac = p.y0 + (p.y1 - p.y0) * ease;
			const wobble = Math.sin(p.x / 90 + p.phase) * (p.ambient ? 5 : 3);
			const y = yFrac * H + wobble;
			let a = p.alpha;
			if (p.kind === "fall") a *= Math.max(0, 1 - t * 1.7);
			if (p.kind === "burst") {
				const age = (now - p.born) / 900;
				if (age > 1) {
					p.x = W + 9999;
					continue;
				}
				ctx.strokeStyle = resolve(p.color);
				ctx.globalAlpha = (1 - age) * 0.9;
				ctx.lineWidth = 2;
				ctx.beginPath();
				ctx.arc(p.len, y, 4 + age * 26, 0, 6.28);
				ctx.stroke();
				ctx.globalAlpha = 1 - age;
				ctx.fillStyle = resolve(p.color);
				ctx.beginPath();
				ctx.arc(p.len, y, 3.5, 0, 6.28);
				ctx.fill();
				continue;
			}
			if (a <= 0.01) continue;
			const g = ctx.createLinearGradient(p.x - p.len, y, p.x, y);
			const c = resolve(p.color);
			g.addColorStop(0, "transparent");
			g.addColorStop(1, c);
			ctx.globalAlpha = a;
			ctx.strokeStyle = g;
			ctx.lineWidth = p.w;
			ctx.shadowColor = c;
			ctx.shadowBlur = p.ambient ? 0 : 10;
			const tailT = Math.max(0, Math.min(1, (p.x - p.len) / (W || 1)));
			const tailEase = tailT * tailT * (3 - 2 * tailT);
			ctx.beginPath();
			ctx.moveTo(
				p.x - p.len,
				(p.y0 + (p.y1 - p.y0) * tailEase) * H + Math.sin((p.x - p.len) / 90 + p.phase) * (p.ambient ? 5 : 3),
			);
			ctx.lineTo(p.x, y);
			ctx.stroke();
			if (!p.ambient) {
				ctx.globalAlpha = Math.min(1, a * 1.2);
				ctx.fillStyle = c;
				ctx.beginPath();
				ctx.arc(p.x, y, p.w * 1.1, 0, 6.28);
				ctx.fill();
			}
			ctx.shadowBlur = 0;
		}
		ctx.globalAlpha = 1;
		ps = ps.filter((p) => {
			if (p.x - p.len <= W + 20) return true;
			if (p.ambient) {
				Object.assign(p, ambient());
				return true;
			}
			return false;
		});
		raf = requestAnimationFrame(frame);
	}
	if (!still) raf = requestAnimationFrame(frame);

	return {
		gust,
		setAmbient,
		stop() {
			stopped = true;
			cancelAnimationFrame(raf);
			ro.disconnect();
			mo.disconnect();
		},
	};
}
