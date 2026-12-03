// The wind field: streaks of light blowing left to right. Each streak can be one player's event.
// Lanes are altitudes; a streak can hold its lane, climb to another, or sink and fade.
// Ribbons are decoration, not players: bands of colour that ride the same wind, twist as they go and swerve
// around the pointer.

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

// A ribbon is a trail of points 7 px apart (x, y, x, y, … from tail to head) behind a head that keeps flying.
type Ribbon = {
	x: number;
	y: number;
	home: number; // the lane it drifts back to, 0 (top) to 1 (bottom)
	pts: number[];
	n: number; // points it keeps
	shed: number; // points dropped from the tail so far: keeps the twist from jumping when one goes
	v: number;
	w: number;
	color: string;
	alpha: number;
	phase: number;
};
const RIBBON = ["var(--s1)", "var(--sun)", "var(--s3)", "var(--s1)", "var(--s2)"];
const REACH = 120; // how near the pointer has to be, in px, to push a ribbon aside

export function wind(canvas: HTMLCanvasElement, ambientCount = 24, ribbonCount = 0) {
	const ctx = canvas.getContext("2d")!;
	const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
	let W = 0,
		H = 0,
		raf = 0,
		last = performance.now(),
		stopped = false;
	let ps: P[] = [];
	let ribbons: Ribbon[] = [];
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
		// Resizing wipes the canvas, and with reduced motion no frame comes to repaint it.
		if (still) drawRibbons(0);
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

	const ribbon = (x: number, i = Math.floor(Math.random() * RIBBON.length)): Ribbon => {
		// Ribbons fly high: most lanes are in the upper part of the field.
		const home = 0.06 + Math.random() ** 1.7 * 0.86,
			y = home * (H || 250);
		return {
			x,
			y,
			home,
			pts: [x, y],
			n: 28 + Math.floor(Math.random() * 34),
			shed: 0,
			v: 70 + Math.random() * 110,
			w: 4 + Math.random() * 10,
			color: RIBBON[i % RIBBON.length],
			alpha: 0.55 + Math.random() * 0.45,
			phase: Math.random() * 6.28,
		};
	};
	// Where the pointer is over the field; far away when it is not.
	let px = -1e5,
		py = -1e5;
	const advance = (r: Ribbon, dt: number, t: number) => {
		// The wind's direction here and now: two slow waves, a pull back to the ribbon's lane, a push from the pointer.
		let a =
			Math.sin(r.x * 0.004 + t * 0.5 + r.phase) * 0.45 +
			Math.sin(r.y * 0.021 - t * 0.35 + r.phase * 2) * 0.25 +
			(r.home * H - r.y) * 0.006;
		const d = Math.hypot(r.x - px, r.y - py);
		if (d < REACH) a += (r.y < py ? -1 : 1) * (1 - d / REACH) * 1.3;
		a = Math.max(-1.2, Math.min(1.2, a)); // never back upwind
		r.x += Math.cos(a) * r.v * dt;
		r.y += Math.sin(a) * r.v * dt;
		const k = r.pts.length;
		if (Math.hypot(r.x - r.pts[k - 2], r.y - r.pts[k - 1]) > 7) {
			r.pts.push(r.x, r.y);
			if (k >= r.n * 2) {
				r.pts.splice(0, 2);
				r.shed++;
			}
		}
		if (r.pts[0] > W + 20) Object.assign(r, ribbon(-20));
	};
	function drawRibbons(t: number) {
		// Where two ribbons cross, their light adds up.
		ctx.globalCompositeOperation = "lighter";
		for (const r of ribbons) {
			const p = [...r.pts, r.x, r.y],
				m = p.length / 2 - 1;
			if (m < 3) continue;
			const c = resolve(r.color);
			const g = ctx.createLinearGradient(p[0], p[1], r.x, r.y);
			g.addColorStop(0, "transparent");
			g.addColorStop(0.5, c);
			ctx.beginPath();
			// Up one edge from tail to head, back down the other. The band is widest three quarters of the way to the
			// head, and its width swings between full and a third along its length, which reads as a twist.
			for (const side of [1, -1])
				for (let j = 0; j <= m; j++) {
					const i = side > 0 ? j : m - j,
						before = Math.max(0, i - 1) * 2,
						after = Math.min(m, i + 1) * 2,
						tx = p[after] - p[before],
						ty = p[after + 1] - p[before + 1],
						len = Math.hypot(tx, ty) || 1,
						twist = 0.3 + 0.7 * Math.abs(Math.sin((i + r.shed) * 0.3 - t * 2 + r.phase)),
						half = r.w * Math.sin(Math.PI * (i / m) ** 2) * twist * side;
					ctx.lineTo(p[i * 2] - (ty / len) * half, p[i * 2 + 1] + (tx / len) * half);
				}
			ctx.closePath();
			ctx.globalAlpha = r.alpha;
			ctx.fillStyle = g;
			ctx.shadowColor = c;
			ctx.shadowBlur = 16;
			ctx.fill();
			// A bright thread down the middle, and a spark at the head.
			ctx.beginPath();
			for (let i = 0; i <= m; i++) ctx.lineTo(p[i * 2], p[i * 2 + 1]);
			ctx.strokeStyle = g;
			ctx.lineWidth = 1.2;
			ctx.stroke();
			ctx.fillStyle = c;
			ctx.beginPath();
			ctx.arc(r.x, r.y, 1.4 + r.w * 0.14, 0, 6.28);
			ctx.fill();
			ctx.shadowBlur = 0;
		}
		ctx.globalAlpha = 1;
		ctx.globalCompositeOperation = "source-over";
	}
	// Start with the ribbons spread over the field and two seconds into their flight, so the first frame (the only
	// one, with reduced motion) already shows them at full length.
	for (let i = 0; i < ribbonCount; i++) ribbons.push(ribbon(Math.random() * (W || 800), i));
	for (let k = 0; k < 60; k++) for (const r of ribbons) advance(r, 1 / 30, k / 30);
	if (still) drawRibbons(0);
	const host = canvas.parentElement;
	const point = (e: PointerEvent) => {
		const r = canvas.getBoundingClientRect();
		px = e.clientX - r.left;
		py = e.clientY - r.top;
	};
	const unpoint = () => {
		px = py = -1e5;
	};
	if (ribbonCount && !still) {
		host?.addEventListener("pointermove", point);
		host?.addEventListener("pointerleave", unpoint);
	}

	function frame(now: number) {
		if (stopped) return;
		const dt = Math.min(0.05, (now - last) / 1000);
		last = now;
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
		for (const r of ribbons) advance(r, dt, now / 1000);
		drawRibbons(now / 1000);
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
		gust(g: Gust) {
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
		},
		setAmbient,
		stop() {
			stopped = true;
			cancelAnimationFrame(raf);
			ro.disconnect();
			mo.disconnect();
			host?.removeEventListener("pointermove", point);
			host?.removeEventListener("pointerleave", unpoint);
			ribbons = [];
		},
	};
}
