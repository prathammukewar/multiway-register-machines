/** The page as a person uses it: real mouse, real keys, a real engine. */

import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const shot = (page, name) => page.screenshot({ path: `e2e/shots/${name}.png` });
const lead = (page) => page.locator("#lead");
const chip = (page, text) =>
  page.locator("g.node", { has: page.locator(`text.registers:text-is("${text}")`) });

/** Wait for the opening animation to finish. */
async function settled(page) {
  await expect(page.locator("body")).toHaveClass(/ready/);
  await expect(page.locator("#play")).toHaveText("Play", { timeout: 15_000 });
}

async function engineReady(page) {
  await expect(page.locator("#engine")).toBeHidden({ timeout: 90_000 });
}

test.beforeEach(({ page }) => {
  page.problems = [];
  page.on("pageerror", (error) => page.problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && page.problems.push(message.text()));
});
test.afterEach(({ page }) => expect(page.problems).toEqual([]));

test("the front page leads with the result", async ({ page }, info) => {
  await page.goto("/");
  await settled(page);
  await expect(page.locator("h1")).toContainText("6,765 paths through 20 states");
  await expect(page.locator("g.node:visible")).toHaveCount(20);
  await shot(page, `front-${info.project.name}`);
});

test("a real click selects a state, and a drag does not", async ({ page }) => {
  await page.goto("/fibonacci/");
  await settled(page);
  await chip(page, "16").click();
  await expect(page.locator("g.node.selected")).toHaveCount(1);
  await expect(page.locator("#card")).toContainText("5 paths lead here");
  await expect(page.locator("#card .choices li")).toHaveText(["take 1 from r1", "take 2 from r1"]);
  await shot(page, `card-${test.info().project.name}`);
  await chip(page, "16").click();
  await expect(page.locator("g.node.selected")).toHaveCount(0);

  const host = await page.locator("#graph-host").boundingBox();
  const before = await page.locator("#graph-host g").first().getAttribute("transform");
  const box = await chip(page, "13").boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(Math.min(x + 60, host.x + host.width - 5), y + 10, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator("g.node.selected")).toHaveCount(0);
  expect(await page.locator("#graph-host g").first().getAttribute("transform")).not.toBe(before);
});

test("tracing walks one numbered path at a time", async ({ page }) => {
  await page.goto("/fibonacci/");
  await settled(page);
  await page.click("#trace");
  await expect(page.locator("#card")).toContainText(/Path [\d,]+ of 6,765/);
  const first = await page.locator("#card h3").textContent();
  await page.locator("#card").getByText("Another").click();
  await expect(page.locator("#card h3")).not.toHaveText(first);
  expect(await page.locator(".edge.route").count()).toBeGreaterThan(8);
  await shot(page, `trace-${test.info().project.name}`);
});

test("the slider changes the machine and the address", async ({ page }) => {
  await page.goto("/fibonacci/");
  await engineReady(page);
  await page.locator("#knob-slider").fill("30");
  await expect(lead(page)).toHaveText("832,040 paths");
  await expect(page).toHaveURL(/\/fibonacci\/#30$/);
  await page.reload();
  await expect(lead(page)).not.toHaveText("6,765 paths");
  await expect(lead(page)).toHaveText("832,040 paths", { timeout: 90_000 });
  await expect(page).toHaveTitle(/832,040 paths through 30 states/);
});

test("machines open from the list and the back button returns", async ({ page }) => {
  await page.goto("/");
  await settled(page);
  await page.locator('[data-machine="grid_paths"]').click();
  await expect(page).toHaveURL(/\/grid_paths\/$/);
  await settled(page);
  await expect(page.locator("h1")).toContainText("20 paths through 16 states");
  await page.goBack();
  await expect(page.locator("h1")).toContainText("6,765 paths through 20 states");
});

test("merging folds the tree and splitting unfolds it", async ({ page }) => {
  await page.goto("/grid_paths/");
  await engineReady(page);
  await settled(page);
  await page.locator("#merge").uncheck();
  await expect(page.locator("h1")).toContainText("20 paths drawn one by one");
  await expect(page.locator("g.node")).toHaveCount(69);
  await expect(page.locator(".graph-surface")).toHaveCount(1);
  await page.locator("#merge").check();
  await expect(page.locator("g.node")).toHaveCount(16);
  await expect(page.locator(".graph-surface")).toHaveCount(1);
});

test("editing a rule reruns the machine, and undo takes it back", async ({ page }) => {
  await page.goto("/grid_paths/");
  await engineReady(page);
  await page.getByText("Edit rules").click();
  const guard = page.getByLabel("Rule right, condition");
  await guard.fill("r1 <= 3");
  await guard.press("Tab");
  await expect(lead(page)).toHaveText("35 paths");
  await expect(page.getByLabel("Rule right, changes")).toBeFocused();
  await expect(page).toHaveURL(/#.{80,}/);

  await guard.fill("r1 != 3");
  await guard.press("Tab");
  await expect(page.locator(".problem")).toContainText('"r1 != 3" is not a condition');
  await expect(guard).toHaveValue("r1 != 3");
  await expect(lead(page)).toHaveText("35 paths");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(lead(page)).toHaveText("20 paths");
  await expect(page).toHaveURL(/\/grid_paths\/$/);
});

test("how it works folds 15 boxes into 6 states and gives the page back", async ({ page }, info) => {
  await page.goto("/grid_paths/");
  await settled(page);
  await page.click("#how-link");
  const story = page.locator(".story");
  await expect(story).toContainText("take 1 away, or take 2 away");
  await story.getByText("Next").click();
  await expect(page.locator("g.node:visible")).toHaveCount(15);
  await expect(lead(page)).toHaveText("8 paths");
  await shot(page, `story-tree-${info.project.name}`);
  await story.getByText("Next").click();
  await expect(page.locator(".graph-surface")).toHaveCount(1);
  await expect(page.locator("g.node:visible")).toHaveCount(6);
  await expect(page.locator("h1")).toContainText("8 paths through 6 states");
  await story.getByText("Next").click();
  await expect(lead(page)).toHaveText("6,765 paths");
  await page.keyboard.press("Escape");
  await expect(story).toBeHidden();
  await expect(page.locator("h1")).toContainText("Grid paths");
});

test("the registers view shows the article's probability plot", async ({ page }, info) => {
  await page.goto("/simple/");
  await settled(page);
  await page.click("#view-registers");
  const canvas = page.locator("#registers-host canvas");
  await expect(canvas).toBeVisible();
  await canvas.hover({ position: { x: 55, y: 45 } });
  await expect(page.locator(".tooltip")).toContainText("Step 0");
  await expect(page.locator(".tooltip")).toContainText("All of the paths are at instruction 1");
  await shot(page, `registers-${info.project.name}`);
});

test("an address can open the probability plot directly", async ({ page }) => {
  await page.goto("/simple/?view=registers");
  await settled(page);
  await expect(page.locator("#registers-host")).toBeVisible();
  await expect(page).toHaveURL(/\/simple\/\?view=registers$/);
  await page.click("#view-graph");
  await expect(page).toHaveURL(/\/simple\/$/);
});

test("path counts keep every digit", async ({ page }) => {
  await page.goto("/complete_graph/");
  await engineReady(page);
  await page.locator("#depth").fill("60");
  await page.locator("#depth").press("Enter");
  await expect(lead(page)).toHaveText("1.2 × 10¹⁸ paths");
  await page.getByText("Save as a file").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#save-json")]);
  const text = (await (await download.createReadStream()).toArray()).join("");
  expect(text).toContain("384307168202282326");
});

test("the keyboard reaches everything on its own terms", async ({ page }) => {
  await page.goto("/fibonacci/");
  await settled(page);
  // Space on a focused button presses that button and nothing else.
  await page.locator("#view-table").focus();
  await page.keyboard.press("Space");
  await expect(page.locator("#table-host")).toBeVisible();
  await expect(page.locator("#play")).toHaveText("Play");
  await page.locator("#view-graph").click();
  // Arrow keys walk from state to state, and Space selects without playing.
  await chip(page, "20").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await expect(page.locator("g.node.selected")).toHaveAttribute("aria-label", /^1[89]$/);
  await expect(page.locator("#play")).toHaveText("Play");
  await page.keyboard.press("Escape");
  await expect(page.locator("g.node.selected")).toHaveCount(0);
});

test("a damaged link says so", async ({ page }) => {
  await page.goto("/#tVLLasMwEPyVRacGnNZ2aQqB9tgv6K2EsJE3sYglGW");
  await expect(page.locator("#banner")).toContainText("cut short or damaged");
  await expect(lead(page)).toHaveText("6,765 paths");
  page.problems = []; // Firefox logs the cut-off stream itself.
});

test("a random machine opens and can be shared", async ({ page }) => {
  await page.goto("/");
  await engineReady(page);
  await page.click("#random");
  await expect(page.locator("#machine-name")).toContainText("Random machine");
  await expect(page.locator(".sentence")).not.toHaveText("6,765 paths through 20 states");
  await expect(page.locator("#tail")).toHaveText(/^after|^through/);
  const [name, sentence] = [
    await page.locator("#machine-name").textContent(),
    await page.locator(".sentence").textContent(),
  ];
  await page.reload();
  await expect(page.locator("#machine-name")).toHaveText(name, { timeout: 90_000 });
  await expect(page.locator(".sentence")).toHaveText(sentence, { timeout: 30_000 });
});

test("a graph too wide to label keeps its shape", async ({ page }) => {
  await page.goto("/non_halting/");
  await settled(page);
  await expect(page.locator("svg.graph-surface")).toHaveClass(/far/);
  await expect(page.locator("g.node text").first()).toBeHidden();
  await shot(page, `far-${test.info().project.name}`);
});

test("many states are drawn as dots that still answer a click", async ({ page }, info) => {
  await page.goto("/non_halting/");
  await engineReady(page);
  await page.locator("#depth").fill("45");
  await page.locator("#depth").press("Enter");
  await expect(page.locator("canvas.graph-surface")).toBeVisible();
  await expect(page.locator("#dots-note")).toBeVisible();
  await shot(page, `dots-${info.project.name}`);
  await page.locator("canvas.graph-surface").scrollIntoViewIfNeeded();
  const box = await page.locator("canvas.graph-surface").boundingBox();
  let hit = false;
  for (let y = 24; y < 140 && !hit; y += 5) {
    await page.mouse.click(box.x + 40 + (box.width - 40) / 2, box.y + y);
    hit = await page.locator("#card").isVisible();
  }
  expect(hit).toBe(true);
});

test("an embed shows the graph and lets the page around it scroll", async ({ page }, info) => {
  await page.goto("/grid_paths/?embed");
  await settled(page);
  await expect(page.locator(".inspector")).toBeHidden();
  await expect(page.locator("#open-full")).toHaveAttribute("href", /\/grid_paths\/$/);
  const kept = await page.evaluate(() => {
    const event = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    document.getElementById("graph-host").dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(kept).toBe(false);
  await shot(page, `embed-${info.project.name}`);
});

test("the machines still open when the engine cannot load", async ({ page }) => {
  await page.route(/cdn\.jsdelivr\.net/, (route) => route.abort());
  await page.goto("/");
  await expect(lead(page)).toHaveText("6,765 paths");
  await expect(page.locator("#banner")).toContainText("changes will not run");
  await page.locator('[data-machine="halting"]').click();
  await settled(page);
  await expect(page.locator("h1")).toContainText("26 paths after 20 steps");
  page.problems = [];
});

test("an exercise answer opens as a machine", async ({ page }) => {
  await page.goto("/exercises/");
  await shot(page, `exercises-${test.info().project.name}`);
  await page.getByText("Answer", { exact: true }).nth(3).click();
  await page.getByText("Open the answer").nth(3).click();
  await expect(page.locator("#machine-name")).toHaveText("Make 8 from 3, 5 and 8", { timeout: 90_000 });
  await expect(page.locator("h1")).toContainText("8 paths through 15 states");
});

for (const path of ["/", "/polynomial/", "/halting/"]) {
  test(`no accessibility problems on ${path}`, async ({ page }) => {
    await page.goto(path);
    await settled(page);
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const summary = violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target)}`);
    expect(summary).toEqual([]);
  });
}

test("nothing scrolls sideways", async ({ page }) => {
  for (const path of ["/", "/polynomial/", "/five_instructions/"]) {
    await page.goto(path);
    await settled(page);
    const spill = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth - innerWidth,
      inspector: (() => {
        const e = document.querySelector(".inspector");
        return e.scrollWidth - e.clientWidth;
      })(),
    }));
    expect(spill).toEqual({ page: 0, inspector: 0 });
  }
});
