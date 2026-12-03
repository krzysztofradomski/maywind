// The landing page hero: the same wind field the admin's Live page uses, fed with a scripted game
// where level 6 is too hard. Built to site/hero.js by scripts/build.mjs.
import { wind } from "../admin/src/wind.ts";

const canvas = document.querySelector<HTMLCanvasElement>("#wind");
if (canvas) {
  const field = wind(canvas, 30);
  // Share of players that reach each level. Level 6 is the wall.
  const reach = [100, 97, 94, 90, 86, 82, 47, 44, 41];
  const colors = ["var(--s1)", "var(--s1)", "var(--s2)", "var(--s2)", "var(--s4)", "var(--s3)"];
  const n = reach.length;
  const laneY = (i: number) => 0.9 - ((i + 1) / (n + 1)) * 0.8;
  const total = reach.reduce((a, b) => a + b, 0);
  const tick = () => {
    let x = Math.random() * total, i = 0;
    while ((x -= reach[i]) > 0) i++;
    const color = colors[Math.floor(Math.random() * colors.length)];
    const hard = i === 5;
    if (hard && Math.random() < 0.55) field.gust({ y: laneY(i), color: "var(--down)", kind: "fall" });
    else if (i < n - 1 && Math.random() < 0.4) field.gust({ y: laneY(i), to: laneY(i + 1), color });
    else field.gust({ y: laneY(i), color, quiet: Math.random() < 0.5 });
    if (Math.random() < 0.02) field.gust({ y: laneY(i), color: "var(--sun)", kind: "burst" });
  };
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    for (let k = 0; k < 14; k++) setTimeout(tick, k * 120);
    setInterval(() => { if (!document.hidden) tick(); }, 260);
  }
  const lanes = document.querySelector("#lanes");
  if (lanes) reach.forEach((r, i) => {
    const el = document.createElement("div");
    el.className = "lane";
    el.style.top = `${laneY(i) * 100}%`;
    const name = document.createElement("span");
    name.textContent = `Level ${i + 1}`;
    const share = document.createElement("b");
    share.textContent = `${r}%`;
    if (i === 6) share.className = "drop";
    el.append(document.createElement("i"), name, share);
    lanes.append(el);
  });
}
