/** Records the demo video, one exact frame at a time.
 *
 * The page's clock is held still and advanced by a thirtieth of a second per
 * screenshot, so the motion is smooth no matter how slow the machine is.
 *
 *     node e2e/demo.mjs FRAMES_DIR     (serve ../dist on port 8321 first)
 */

import { mkdirSync } from "node:fs";
import { chromium } from "@playwright/test";

const out = process.argv[2] ?? "frames";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1440, height: 810 },
  deviceScaleFactor: 4 / 3,
});
await page.clock.install();
await page.goto("http://localhost:8321/grid_paths/");
await page.locator("body.ready").waitFor();
await page.locator("#engine").waitFor({ state: "hidden", timeout: 120_000 });
await page.addStyleTag({
  content: `
    #pointer { position: fixed; z-index: 99; width: 22px; height: 22px; pointer-events: none;
      transform: translate(-3px, -2px); transition: scale 80ms; }
    #pointer.down { scale: 0.82; }
    .tooltip { display: none !important; }`,
});
await page.evaluate(() => {
  const pointer = document.createElement("div");
  pointer.id = "pointer";
  pointer.innerHTML =
    '<svg viewBox="0 0 22 22" width="22" height="22"><path d="M3 2 L3 17 L7.2 13.4 L9.9 19.4 L12.6 18.2 L10 12.4 L15.6 12.2 Z" fill="#171717" stroke="#fff" stroke-width="1.4"/></svg>';
  document.body.append(pointer);
});
await page.clock.pauseAt(new Date(Date.now() + 5000));

let frame = 0;
let at = [1180, 560];

async function shoot() {
  await page.evaluate(([x, y]) => {
    const pointer = document.getElementById("pointer");
    pointer.style.left = `${x}px`;
    pointer.style.top = `${y}px`;
  }, at);
  await page.clock.runFor(1000 / 30);
  frame += 1;
  await page.screenshot({
    path: `${out}/${String(frame).padStart(5, "0")}.jpg`,
    type: "jpeg",
    quality: 95,
  });
}

const hold = async (seconds) => {
  for (let i = 0; i < seconds * 30; i += 1) await shoot();
};

async function glide(to, seconds) {
  const from = at;
  const steps = Math.max(2, Math.round(seconds * 30));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    at = [from[0] + (to[0] - from[0]) * eased, from[1] + (to[1] - from[1]) * eased];
    await page.mouse.move(...at);
    await shoot();
  }
}

async function center(target) {
  const box = await target.boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
}

async function press(target, seconds = 0.55) {
  await glide(await center(target), seconds);
  await page.evaluate(() => document.getElementById("pointer").classList.add("down"));
  await shoot();
  await shoot();
  await page.mouse.down();
  await page.mouse.up();
  await page.evaluate(() => document.getElementById("pointer").classList.remove("down"));
  await shoot();
}

const machine = (id) => page.locator(`[data-machine="${id}"]`);
const lead = (text) => page.locator("#lead", { hasText: text });

// The graph draws itself while the count climbs to 6,765.
await press(machine("fibonacci"), 0.4);
await hold(2.6);
// One path, then another.
await press(page.locator("#trace"));
await hold(0.8);
const another = page.locator("#card").getByText("Another");
await press(another, 0.6);
await hold(0.6);
await press(another, 0.1);
await hold(0.7);
await press(page.locator("#card").getByText("Close"), 0.25);
await hold(0.2);
// Why so few states can hold so many paths.
await press(page.locator("#how-link"), 0.6);
await hold(1.6);
const next = page.locator(".story").getByText("Next");
await press(next, 0.6);
await hold(2.6);
await press(next, 0.1);
await hold(3.2);
await press(next, 0.1);
await hold(1.6);
await press(page.locator(".story").getByText("Close"), 0.3);
await page.locator("#machine-name", { hasText: "Fibonacci" }).waitFor();
await hold(0.4);
// Drag k and the count runs away while the graph barely grows.
const slider = await page.locator("#knob-slider").boundingBox();
const spot = (k) => [slider.x + 8 + ((k - 3) / 37) * (slider.width - 16), slider.y + slider.height / 2];
await glide(spot(20), 0.6);
for (let k = 21; k <= 34; k += 1) {
  at = spot(k);
  await page.locator("#knob-slider").fill(String(k));
  await page.locator("#knob-value", { hasText: String(k) }).waitFor();
  await page.waitForTimeout(60);
  await shoot();
  await shoot();
  await shoot();
}
await lead("5,702,887").waitFor();
await hold(1.2);
// The article's machines, and its probability plot.
await press(machine("non_halting"), 0.8);
await lead("1,278").or(page.locator("#tail", { hasText: "by step" })).first().waitFor();
await hold(2.4);
await press(page.locator("#view-registers"), 0.6);
await hold(1.8);
await browser.close();
console.log(`${frame} frames, ${(frame / 30).toFixed(1)} seconds`);
