/** The figures beside the graph: what a random run does, how big the graph
 * is, and how it grows. Every value arrives from the engine ready to print. */

import { describeEnd, plural } from "./describe.js";
import { button, h, svg } from "./dom.js";
import type { RunOk } from "./types.js";

const TIPS = {
  run: "Suppose the machine picks among the rules that apply by an even draw at every step. These shares are exact, not simulated.",
  states: "Different combinations of instruction and register values. With merging off, every path gets its own copies.",
  arrows: "Rules firing. Two rules joining the same pair of states count twice.",
  complexity: "The article's measure: the geometric mean, over the instructions, of how many ways each one can go.",
  measured: "How much the number of paths really multiplies at each step, on average over the steps drawn. The complexity tries to predict this from the program alone.",
  sequence: "How many different paths there are after 0, 1, 2 and so on steps.",
  ends: "How many different paths reach each state where a path ends. Click one to find it in the graph.",
  growth: "States reached for the first time at each step.",
};

export function renderNumbers(
  host: HTMLElement,
  run: RunOk,
  onlyPc: boolean,
  select: (node: number) => void,
): void {
  const { evolution } = run;
  host.replaceChildren();

  const facts = h("dl", { class: "facts" });
  const fact = (name: string, value: string, tip: string, exact?: string | null) =>
    facts.append(
      h("div", {},
        h("dt", { text: name, tip }),
        h("dd", {}, value, exact ? h("span", { class: "exact", text: exact }) : null),
      ),
    );
  for (const { label, share, exact } of run.odds ?? []) {
    const fraction = exact && exact !== "0" && exact !== "1" ? exact : null;
    fact(`A random run ${label}`, share, TIPS.run, fraction);
  }
  if (run.expected_steps) {
    const { value, exact } = run.expected_steps;
    fact("It takes, on average", `${value} step${value === "1" ? "" : "s"}`, TIPS.run, exact !== value ? exact : null);
  }
  fact(evolution.parameters.mode === "tree" ? "Boxes" : "States", evolution.nodes.length.toLocaleString("en-US"), TIPS.states);
  fact("Arrows", evolution.edges.length.toLocaleString("en-US"), TIPS.arrows);
  if (run.complexity) fact("Complexity", run.complexity, TIPS.complexity);
  if (run.growth) fact("Path growth per step", run.growth, TIPS.measured);
  host.append(facts);

  const stops = run.stopping_times ?? [];
  if (stops.filter((p) => p > 0).length > 1) {
    host.append(
      h("h3", { text: "When a random run stops", tip: TIPS.run }),
      bars(stops, (p, step) => `${percent(p)} stop at step ${step}`),
    );
  }

  const ends = Object.entries(evolution.path_counts).filter(
    ([id]) => evolution.terminals[id] !== "cutoff",
  );
  if (ends.length && evolution.parameters.mode === "states") {
    const byId = new Map(evolution.nodes.map((node) => [String(node[0]), node]));
    const list = h("ul", { class: "ends" });
    for (const [id, count] of ends.slice(0, 5)) {
      const node = byId.get(id);
      if (!node) continue;
      const paths = count === "endless" ? "endless paths" : `${count} path${count === "1" ? "" : "s"}`;
      const [, pc, registers] = node;
      list.append(
        h("li", {},
          button(`${registers.join(", ")}${onlyPc ? "" : ` at ${pc}`}`, () => select(Number(id)), {
            class: "link", tip: describeEnd(evolution.terminals[id]),
          }),
          h("span", { text: paths }),
        ),
      );
    }
    host.append(h("h3", { text: "Paths to each end", tip: TIPS.ends }), list);
    if (ends.length > 5) {
      host.append(h("p", { class: "quiet", text: `and ${plural(ends.length - 5, "more end")}` }));
    }
  }

  const growth = evolution.growth_series;
  if (Math.max(...growth) > 1) {
    host.append(
      h("h3", { text: "New states at each step", tip: TIPS.growth }),
      bars(growth, (count, step) => `${plural(count, "new state")} at step ${step}`),
    );
  }
  const terms = run.path_sequence ?? [];
  if (terms.length >= 8) {
    const link = h("a", {
      text: "Look it up in the OEIS",
      attrs: {
        href: `https://oeis.org/search?q=${terms.slice(1, 14).join(",")}`,
        target: "_blank",
        rel: "noopener",
      },
    });
    host.append(
      h("h3", { text: "Paths after each step", tip: TIPS.sequence }),
      h("p", { class: "sequence", text: `${terms.join(", ")}, …` }),
      h("p", { class: "quiet" }, link),
    );
  }
}

function percent(share: number): string {
  const value = share * 100;
  return `${value >= 0.1 ? value.toFixed(1) : value.toPrecision(1)}%`;
}

function bars(values: number[], label: (value: number, index: number) => string): SVGSVGElement {
  const [width, height] = [300, 56];
  let last = values.length - 1;
  while (last > 0 && !values[last]) last -= 1;
  const shown = values.slice(0, last + 1);
  const most = Math.max(...shown);
  const each = width / shown.length;
  const gap = each > 4 ? 1.5 : 0;
  const chart = svg("svg", {
    class: "bars", viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", role: "img",
  });
  const top = shown.indexOf(most);
  chart.setAttribute("aria-label", `${shown.length} bars, tallest: ${label(most, top)}`);
  shown.forEach((value, i) => {
    const tall = value ? Math.max(1.5, (value / most) * (height - 2)) : 0;
    const bar = svg("rect", {
      x: i * each, y: height - tall, width: Math.max(each - gap, 0.6), height: tall,
    });
    // The whole column answers to the pointer, however short its bar is.
    const column = svg("rect", { class: "column", x: i * each, y: 0, width: each, height });
    column.dataset["tip"] = label(value, i);
    chart.append(bar, column);
  });
  return chart;
}
