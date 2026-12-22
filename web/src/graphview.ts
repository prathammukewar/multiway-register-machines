/** The graph: one row per step, one chip per state, one color per rule.
 *
 * Small graphs are SVG, so chips can be hovered, clicked and walked through
 * with the arrow keys. Past DOTS_ABOVE states the labels would be unreadable
 * anyway, so the same picture is painted as dots on a canvas, where clicking
 * and hovering still work.
 */

import { registersText } from "./describe.js";
import { reducedMotion, svg } from "./dom.js";
import type { EndKind, RunOk } from "./types.js";

export const DOTS_ABOVE = 1200;
const MORPH_LIMIT = 900;
const ROW = 60;
const CHIP_HEIGHT = 26;
const CHAR = 7.25;
const GAP = 26;
const DOT_ROW = 26;
const DOT_PITCH = 13;
/** Room on the left for the step numbers, which stay put while panning. */
const GUTTER = 40;
const READABLE = 0.62;
/** A graph that is only a little too tall is shrunk to this before it is cropped. */
const SMALLEST = 0.5;
/** Below this the labels cannot be read, so only shapes are drawn. */
const FAR = 0.42;
export const RULE_SLOTS = 8;

type Point = [number, number];
type Curve = [Point, Point, Point, Point];

/** What the pointer is over. */
export type HoverTarget = { kind: "node"; id: number } | { kind: "edge"; index: number };

interface NodeItem {
  id: number;
  key: string;
  pc: number;
  registers: number[];
  layer: number;
  x: number;
  y: number;
  width: number;
  end: EndKind | undefined;
  element?: SVGGElement;
}

interface EdgeItem {
  index: number;
  src: NodeItem;
  dst: NodeItem;
  rule: string;
  slot: number;
  layer: number;
  curve: Curve;
  element?: SVGGElement;
}

interface Scene {
  nodes: NodeItem[];
  byId: Map<number, NodeItem>;
  edges: EdgeItem[];
  rows: NodeItem[][];
  out: Map<number, EdgeItem[]>;
  into: Map<number, EdgeItem[]>;
  slots: Map<string, number>;
  dots: boolean;
  row: number;
  onlyPc: boolean;
  bounds: { left: number; right: number; top: number; bottom: number };
}

/** The part of the graph the eye should go to. */
interface Focus {
  node: number | null;
  nodes: Set<number>;
  edges: Set<number>;
  route: Set<number>;
}

const side = (n: NodeItem, direction: number): Point => [n.x + (direction * n.width) / 2, n.y];
const top = (n: NodeItem): Point => [n.x, n.y - CHIP_HEIGHT / 2];
const bottom = (n: NodeItem): Point => [n.x, n.y + CHIP_HEIGHT / 2];

/** Where an arrow runs, chosen by where its two chips sit. The same rules
 * draw the published figures; see `_route` in src/mrm/figures.py. */
function route(a: NodeItem, b: NodeItem, blocked: boolean, lane: number): Curve {
  const shift = 7 * lane;
  if (a === b) {
    const [x, y] = side(a, 1);
    return [[x, y - 6], [x + 30 + shift, y - 24], [x + 30 + shift, y + 24], [x, y + 6]];
  }
  if (a.y === b.y) {
    if (!blocked) {
      const direction = b.x > a.x ? 1 : -1;
      const [x1, y1] = side(a, direction);
      const [x2] = side(b, -direction);
      const y = y1 + shift;
      const third = (x2 - x1) / 3;
      return [[x1, y], [x1 + third, y], [x2 - third, y], [x2, y]];
    }
    const [x1, y1] = bottom(a);
    const [x2, y2] = bottom(b);
    const dip = 20 + shift;
    return [[x1, y1], [x1, y1 + dip], [x2, y2 + dip], [x2, y2]];
  }
  if (b.y > a.y) {
    const [x1, y1] = bottom(a);
    const [x2, y2] = top(b);
    const bend = (y2 - y1) * 0.5;
    return [[x1 + shift, y1], [x1 + shift, y1 + bend], [x2 + shift, y2 - bend], [x2 + shift, y2]];
  }
  const [x1, y1] = side(a, 1);
  const [x2, y2] = side(b, 1);
  const reach = Math.max(x1, x2) + 34 + 0.12 * Math.abs(y1 - y2) + shift;
  return [[x1, y1], [reach, y1], [reach, y2], [x2, y2]];
}

function arrowPaths([p0, p1, p2, p3]: Curve): { line: string; head: string } {
  const angle = Math.atan2(p3[1] - p2[1], p3[0] - p2[0]);
  const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
  const [bx, by] = [p3[0] - ux * 8, p3[1] - uy * 8];
  const at = (x: number, y: number) => `${x.toFixed(1)} ${y.toFixed(1)}`;
  return {
    line: `M ${at(...p0)} C ${at(...p1)}, ${at(...p2)}, ${at(bx, by)}`,
    head:
      `M ${at(...p3)} L ${at(bx - uy * 3.4, by + ux * 3.4)}` +
      ` L ${at(bx + uy * 3.4, by - ux * 3.4)} z`,
  };
}

function buildScene(run: RunOk): Scene {
  const { evolution, layout } = run;
  const dots = evolution.nodes.length > DOTS_ABOVE;
  const pcs = new Set(evolution.nodes.map(([, pc]) => pc));
  const onlyPc = pcs.size === 1;
  const layerOf = new Map<number, number>();
  evolution.layers.forEach((layer, step) => layer.forEach((id) => layerOf.set(id, step)));

  const widthOf = (pc: number, registers: number[]) => {
    if (dots) return 6;
    const badge = onlyPc ? 0 : String(pc).length * CHAR + 12;
    return Math.max(34, registers.join(", ").length * CHAR + 18 + badge);
  };
  const widest = Math.max(...evolution.nodes.map(([, pc, regs]) => widthOf(pc, regs)), 0);
  const pitch = dots ? DOT_PITCH : widest + GAP;
  const row = dots ? DOT_ROW : ROW;

  const nodes: NodeItem[] = evolution.nodes.map(([id, pc, registers]) => {
    const [x, y] = layout[String(id)] ?? [0, 0];
    return {
      id,
      key: `${pc}|${registers.join(",")}`,
      pc,
      registers,
      layer: layerOf.get(id) ?? 0,
      x: x * pitch,
      y: y * row,
      width: widthOf(pc, registers),
      end: evolution.terminals[String(id)],
    };
  });
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const rows = evolution.layers.map((layer) =>
    layer
      .map((id) => byId.get(id))
      .filter((node): node is NodeItem => node !== undefined)
      .sort((a, b) => a.x - b.x),
  );
  const place = new Map<number, number>();
  for (const items of rows) items.forEach((node, i) => place.set(node.id, i));

  const slots = new Map<string, number>();
  const lanes = new Map<string, number>();
  const out = new Map<number, EdgeItem[]>();
  const into = new Map<number, EdgeItem[]>();
  const edges: EdgeItem[] = [];
  evolution.edges.forEach(([from, to, rule], index) => {
    const src = byId.get(from);
    const dst = byId.get(to);
    if (!src || !dst) return;
    if (!slots.has(rule)) slots.set(rule, slots.size < RULE_SLOTS ? slots.size : -1);
    const pair = `${from}>${to}`;
    let lane = lanes.get(pair) ?? 0;
    lanes.set(pair, lane + 1);
    const sameRow = src.layer === dst.layer;
    if (sameRow && from !== to && lanes.has(`${to}>${from}`)) lane += 1;
    const blocked =
      sameRow && Math.abs((place.get(from) ?? 0) - (place.get(to) ?? 0)) > 1;
    const edge: EdgeItem = {
      index,
      src,
      dst,
      rule,
      slot: slots.get(rule) ?? -1,
      layer: Math.max(src.layer, dst.layer),
      curve: route(src, dst, blocked, lane),
    };
    edges.push(edge);
    out.set(from, [...(out.get(from) ?? []), edge]);
    into.set(to, [...(into.get(to) ?? []), edge]);
  });

  const bounds = { left: 0, right: 0, top: 0, bottom: 0 };
  for (const node of nodes) {
    bounds.left = Math.min(bounds.left, node.x - node.width / 2);
    bounds.right = Math.max(bounds.right, node.x + node.width / 2);
    bounds.top = Math.min(bounds.top, node.y - CHIP_HEIGHT / 2);
    bounds.bottom = Math.max(bounds.bottom, node.y + CHIP_HEIGHT / 2);
  }
  if (!dots) {
    // Arrows back up bulge out to three quarters of their control points.
    for (const { curve } of edges) {
      const reach = Math.max(curve[0][0], curve[3][0]) * 0.25 + curve[1][0] * 0.75;
      bounds.right = Math.max(bounds.right, reach);
    }
  }
  return { nodes, byId, edges, rows, out, into, slots, dots, row, onlyPc, bounds };
}

export class GraphView {
  private scene: Scene | null = null;
  private camera = { x: 0, y: 0, k: 1 };
  private step = Infinity;
  private focus: Focus | null = null;
  private ruleFocus: string | null = null;
  private ties: [number, number][] = [];
  private surface: SVGSVGElement | null = null;
  private viewport: SVGGElement | null = null;
  private axis: SVGGElement | null = null;
  private tieLayer: SVGGElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private frame = 0;
  private userMoved = false;
  private stopMorph: (() => void) | null = null;
  private measured = false;

  constructor(
    private host: HTMLElement,
    private onSelect: (node: number | null) => void,
    private onHover: (target: HoverTarget | null, x: number, y: number) => void,
    /** In an embed the page around the frame has to keep scrolling. */
    private embedded = false,
  ) {
    this.attachPointer();
    this.attachKeys();
    new ResizeObserver(() => {
      if (!this.scene || this.host.clientWidth === 0) return;
      if (!this.userMoved || !this.measured) this.fit();
      else this.moveCamera(this.camera);
    }).observe(host);
  }

  get usingDots(): boolean {
    return this.scene?.dots ?? false;
  }

  get selectedNode(): number | null {
    return this.focus?.node ?? null;
  }

  /** Rule to color slot, in order of first use; -1 past the palette. */
  ruleSlots(): Map<string, number> {
    return new Map(this.scene?.slots ?? []);
  }

  /** Draw a run. With `morph`, states glide from where they were, so merging
   * a tree looks like boxes sliding on top of each other. */
  show(run: RunOk, options: { morph?: boolean } = {}): void {
    this.stopMorph?.();
    const before = this.scene;
    const beforeSurface = this.surface;
    const beforeCamera = { ...this.camera };
    const scene = buildScene(run);
    this.scene = scene;
    this.step = scene.rows.length - 1;
    this.focus = null;
    this.ruleFocus = null;
    this.ties = [];
    this.canvas?.remove();
    this.canvas = null;
    this.surface = null;
    if (scene.dots) this.buildCanvas();
    else this.buildSurface(scene);
    this.userMoved = false;
    this.fit();

    const small = scene.nodes.length <= MORPH_LIMIT && (before?.nodes.length ?? 0) <= MORPH_LIMIT;
    if (options.morph && before && beforeSurface && this.surface && small && !reducedMotion()) {
      this.morph(before, beforeSurface, beforeCamera, scene);
    } else {
      beforeSurface?.remove();
    }
  }

  setStep(step: number, follow = false): void {
    this.step = step;
    if (follow) this.keepInView(step);
    this.applyStep();
  }

  setBranchial(ties: [number, number][]): void {
    this.ties = ties;
    if (!this.tieLayer || !this.scene) {
      this.paintSoon();
      return;
    }
    this.tieLayer.replaceChildren();
    for (const [a, b] of ties) {
      const from = this.scene.byId.get(a);
      const to = this.scene.byId.get(b);
      if (!from || !to) continue;
      const [x1, y1] = top(from);
      const [x2, y2] = top(to);
      const d = `M ${x1} ${y1} C ${x1} ${y1 - 20}, ${x2} ${y2 - 20}, ${x2} ${y2}`;
      this.tieLayer.append(svg("path", { d, class: "tie" }));
    }
  }

  /** Bring one rule's arrows forward; null puts everything back. */
  highlightRule(rule: string | null): void {
    if (this.ruleFocus === rule) return;
    this.ruleFocus = rule;
    this.applyFocus();
  }

  /** Bring one path forward, given as positions in the edge list. */
  trace(edgeIndexes: number[] | null): void {
    if (!this.scene) return;
    if (!edgeIndexes) {
      this.setFocus(null);
      return;
    }
    const edges = new Set(edgeIndexes);
    const nodes = new Set<number>();
    for (const edge of this.scene.edges) {
      if (edges.has(edge.index)) {
        nodes.add(edge.src.id);
        nodes.add(edge.dst.id);
      }
    }
    this.setFocus({ node: null, nodes, edges, route: edges });
  }

  select(id: number | null): void {
    if (!this.scene) return;
    if (id === null || !this.scene.byId.has(id)) {
      this.setFocus(null);
      this.onSelect(null);
      return;
    }
    const nodes = new Set([id]);
    const edges = new Set<number>();
    for (const [links, next] of [
      [this.scene.into, (e: EdgeItem) => e.src.id],
      [this.scene.out, (e: EdgeItem) => e.dst.id],
    ] as const) {
      const seen = new Set([id]);
      const queue = [id];
      for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
        for (const edge of links.get(at) ?? []) {
          edges.add(edge.index);
          const other = next(edge);
          nodes.add(other);
          if (!seen.has(other)) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
    }
    this.setFocus({ node: id, nodes, edges, route: this.shortestRoute(id) });
    this.onSelect(id);
  }

  zoomBy(factor: number): void {
    this.zoomAt(this.host.clientWidth / 2, this.host.clientHeight / 2, factor);
  }

  /** Glide back to the fitted view, unless someone has taken over. */
  settle(): void {
    if (!this.scene || this.userMoved || this.stopMorph) return;
    const from = { ...this.camera };
    this.fit();
    const to = { ...this.camera };
    if (reducedMotion() || Math.hypot(to.x - from.x, to.y - from.y) < 2) return;
    const started = performance.now();
    const scene = this.scene;
    const tick = (now: number) => {
      if (this.userMoved || this.scene !== scene) return;
      const t = Math.min(1, (now - started) / 450);
      const eased = 1 - (1 - t) ** 3;
      const blend = (a: number, b: number) => a + (b - a) * eased;
      this.moveCamera({ x: blend(from.x, to.x), y: blend(from.y, to.y), k: blend(from.k, to.k) });
      if (t < 1) requestAnimationFrame(tick);
    };
    this.moveCamera(from);
    requestAnimationFrame(tick);
  }

  /** Fit the width, keep labels readable, and start a tall graph at the top. */
  fit(): void {
    if (!this.scene) return;
    this.userMoved = false;
    this.measured = this.host.clientWidth > 0;
    const width = this.host.clientWidth || 800;
    const height = this.host.clientHeight || 500;
    const { left, right, top: upper, bottom: lower } = this.scene.bounds;
    const byWidth = (width - GUTTER - 32) / Math.max(right - left, 1);
    const byHeight = (height - 48) / Math.max(lower - upper, 1);
    const whole = Math.min(byWidth, byHeight);
    const readable = this.scene.dots || whole >= SMALLEST ? 0 : Math.min(READABLE, byWidth);
    const k = Math.min(1.1, Math.max(whole, readable));
    const tall = (lower - upper) * k;
    this.moveCamera({
      k,
      x: GUTTER + (width - GUTTER) / 2 - ((left + right) / 2) * k,
      y: tall < height - 48 ? (height - tall) / 2 - upper * k : 24 - upper * k,
    });
  }

  // ---- camera ----

  private moveCamera(next: { x: number; y: number; k: number }): void {
    if (!this.scene) return;
    const { left, right, top: upper, bottom: lower } = this.scene.bounds;
    // Some of the graph always stays in view, so it cannot be lost.
    const hold = (value: number, low: number, high: number, size: number, pad: number) => {
      const a = pad - low * next.k;
      const b = size - pad - high * next.k;
      return Math.min(Math.max(value, Math.min(a, b)), Math.max(a, b));
    };
    this.camera = {
      k: next.k,
      x: hold(next.x, left, right, this.host.clientWidth || 800, GUTTER + 12),
      y: hold(next.y, upper, lower, this.host.clientHeight || 500, 24),
    };
    this.viewport?.setAttribute(
      "transform",
      `translate(${this.camera.x.toFixed(2)} ${this.camera.y.toFixed(2)}) scale(${this.camera.k})`,
    );
    this.surface?.classList.toggle("far", this.camera.k < FAR);
    this.placeAxis();
    this.paintSoon();
  }

  private zoomAt(px: number, py: number, factor: number): void {
    if (!this.scene) return;
    this.userMoved = true;
    const { x, y, k } = this.camera;
    const { left, right, top: upper, bottom: lower } = this.scene.bounds;
    const whole = Math.min(
      this.host.clientWidth / Math.max(right - left, 1),
      this.host.clientHeight / Math.max(lower - upper, 1),
    );
    const next = Math.min(3, Math.max(Math.min(whole * 0.8, 0.5), k * factor));
    this.moveCamera({ k: next, x: px - ((px - x) / k) * next, y: py - ((py - y) / k) * next });
  }

  /** Scroll just far enough that a step's row is on screen. */
  private keepInView(step: number): void {
    if (!this.scene) return;
    const { x, y, k } = this.camera;
    const height = this.host.clientHeight;
    const at = step * this.scene.row * k + y;
    const pad = 20 + (CHIP_HEIGHT / 2) * k;
    if (at > height - pad) this.moveCamera({ x, k, y: y - (at - (height - pad)) });
    else if (at < pad) this.moveCamera({ x, k, y: y + (pad - at) });
  }

  private placeAxis(): void {
    if (!this.axis || !this.scene) return;
    const { y, k } = this.camera;
    const spacing = this.scene.row * k;
    const every = [1, 2, 5, 10, 20, 50, 100].find((n) => n * spacing >= 16) ?? 200;
    const height = this.host.clientHeight || 500;
    this.axis.childNodes.forEach((child, step) => {
      const label = child as SVGTextElement;
      const at = step * spacing + y;
      const visible = step % every === 0 && step <= this.step && at > 6 && at < height - 4;
      label.style.display = visible ? "" : "none";
      if (visible) label.setAttribute("y", (at + 4).toFixed(1));
    });
  }

  // ---- SVG ----

  private buildSurface(scene: Scene): void {
    const surface = svg("svg", { class: "graph-surface", role: "group" });
    surface.setAttribute("aria-label", "States and the rules that connect them");
    const viewport = svg("g");
    const edgeLayer = svg("g");
    const nodeLayer = svg("g");
    this.tieLayer = svg("g");
    for (const edge of scene.edges) {
      const { line, head } = arrowPaths(edge.curve);
      const slot = edge.slot >= 0 ? `rule-${edge.slot}` : "rule-other";
      edge.element = svg(
        "g",
        { class: `edge ${slot}`, "data-index": edge.index },
        svg("path", { d: line, class: "line" }),
        svg("path", { d: head, class: "head" }),
        svg("path", { d: line, class: "hit" }),
      );
      edgeLayer.append(edge.element);
    }
    scene.nodes.forEach((node, i) => {
      node.element = this.chip(node, scene.onlyPc, i === 0);
      nodeLayer.append(node.element);
    });
    viewport.append(edgeLayer, this.tieLayer, nodeLayer);
    this.axis = svg("g", { class: "axis", "aria-hidden": "true" });
    scene.rows.forEach((_, step) => {
      const label = svg("text", { x: GUTTER - 14, "text-anchor": "end" });
      label.textContent = String(step);
      this.axis?.append(label);
    });
    surface.append(viewport, this.axis);
    this.viewport = viewport;
    this.surface = surface;
    this.host.append(surface);
  }

  private chip(node: NodeItem, onlyPc: boolean, first: boolean): SVGGElement {
    const { pc, registers, width } = node;
    const group = svg("g", {
      class: `node${node.end ? ` end-${node.end}` : ""}`,
      transform: `translate(${node.x} ${node.y})`,
      tabindex: first ? 0 : -1,
      role: "button",
      "data-id": node.id,
      // The name is what is written on the chip; the rest explains it.
      "aria-label": `${onlyPc ? "" : `${pc} `}${registers.join(", ")}`,
      "aria-description": `Instruction ${pc}, ${registersText(registers)}`,
    });
    const left = -width / 2;
    group.append(
      svg("rect", {
        class: "chip",
        x: left,
        y: -CHIP_HEIGHT / 2,
        width,
        height: CHIP_HEIGHT,
        rx: 6,
      }),
    );
    let center = 0;
    if (!onlyPc) {
      const room = String(pc).length * CHAR + 12;
      const badge = svg("text", { class: "pc", x: left + room / 2 + 2, y: 4 });
      badge.textContent = String(pc);
      group.append(
        badge,
        " ",
        svg("line", { class: "rule", x1: left + room + 1, x2: left + room + 1, y1: -7, y2: 7 }),
      );
      center = room / 2;
    }
    const label = svg("text", { class: "registers", x: center, y: 4 });
    label.textContent = registers.join(", ");
    group.append(label);
    return group;
  }

  private applyStep(): void {
    if (!this.scene) return;
    for (const { element, layer } of [...this.scene.nodes, ...this.scene.edges]) {
      element?.classList.toggle("later", layer > this.step);
    }
    this.placeAxis();
    this.paintSoon();
  }

  private setFocus(focus: Focus | null): void {
    this.focus = focus;
    this.applyFocus();
  }

  private applyFocus(): void {
    if (this.surface && this.scene) {
      const { focus, ruleFocus } = this;
      this.surface.classList.toggle("focusing", focus !== null && ruleFocus === null);
      this.surface.classList.toggle("rule-focus", ruleFocus !== null);
      for (const { element, id } of this.scene.nodes) {
        element?.classList.toggle("on", focus?.nodes.has(id) ?? false);
        element?.classList.toggle("selected", focus?.node === id);
      }
      for (const { element, index, rule } of this.scene.edges) {
        const on = ruleFocus === null ? (focus?.edges.has(index) ?? false) : rule === ruleFocus;
        element?.classList.toggle("on", on);
        element?.classList.toggle("route", focus?.route.has(index) ?? false);
      }
    }
    this.paintSoon();
  }

  private shortestRoute(target: number): Set<number> {
    const picked = new Set<number>();
    if (!this.scene) return picked;
    const via = new Map<number, EdgeItem>();
    const starts = new Set(this.scene.rows[0]?.map((node) => node.id));
    let frontier = [...starts];
    while (frontier.length && !via.has(target) && !starts.has(target)) {
      const next: number[] = [];
      for (const at of frontier) {
        for (const edge of this.scene.out.get(at) ?? []) {
          if (via.has(edge.dst.id) || starts.has(edge.dst.id)) continue;
          via.set(edge.dst.id, edge);
          next.push(edge.dst.id);
        }
      }
      frontier = next;
    }
    for (let edge = via.get(target); edge; edge = via.get(edge.src.id)) picked.add(edge.index);
    return picked;
  }

  // ---- merging and splitting ----

  private morph(
    before: Scene,
    beforeSurface: SVGSVGElement,
    beforeCamera: { x: number; y: number; k: number },
    scene: Scene,
  ): void {
    const surface = this.surface;
    if (!surface) return;
    const merging = before.nodes.length > scene.nodes.length;
    const spot = new Map<string, NodeItem>();
    for (const node of merging ? scene.nodes : before.nodes) {
      if (!spot.has(node.key)) spot.set(node.key, node);
    }
    // Moving states travel in their own drawing's coordinates, toward or away
    // from the place their equal has in the other drawing.
    const moving = merging ? before.nodes : scene.nodes;
    const [own, other] = merging ? [beforeCamera, this.camera] : [this.camera, beforeCamera];
    const trips = moving.flatMap((node) => {
      const match = spot.get(node.key);
      if (!match || !node.element) return [];
      const x = (match.x * other.k + other.x - own.x) / own.k;
      const y = (match.y * other.k + other.y - own.y) / own.k;
      return [{ node, x, y }];
    });
    this.host.classList.add(merging ? "merging" : "splitting");
    beforeSurface.classList.add("leaving");
    surface.classList.add("arriving");
    const started = performance.now();
    const duration = 750;
    let frame = 0;
    const finish = () => {
      cancelAnimationFrame(frame);
      beforeSurface.remove();
      surface.classList.remove("arriving");
      this.host.classList.remove("merging", "splitting");
      if (!merging) {
        for (const { node } of trips) {
          node.element?.setAttribute("transform", `translate(${node.x} ${node.y})`);
        }
      }
      this.stopMorph = null;
    };
    const tick = (now: number) => {
      const t = Math.min(1, (now - started) / duration);
      const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
      const away = merging ? eased : 1 - eased;
      for (const { node, x, y } of trips) {
        const at = `translate(${node.x + (x - node.x) * away} ${node.y + (y - node.y) * away})`;
        node.element?.setAttribute("transform", at);
      }
      if (t < 1) frame = requestAnimationFrame(tick);
      else finish();
    };
    this.stopMorph = finish;
    frame = requestAnimationFrame(tick);
    // A hidden tab gets no frames; do not leave the old drawing behind.
    window.setTimeout(() => this.stopMorph === finish && finish(), duration + 400);
  }

  // ---- canvas ----

  private buildCanvas(): void {
    const canvas = document.createElement("canvas");
    canvas.className = "graph-surface";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "The states drawn as dots, too many to label");
    this.canvas = canvas;
    this.viewport = null;
    this.axis = null;
    this.tieLayer = null;
    this.host.append(canvas);
  }

  private paintSoon(): void {
    if (!this.canvas || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private paint(): void {
    const { canvas, scene } = this;
    const context = canvas?.getContext("2d");
    if (!canvas || !scene || !context) return;
    const ratio = window.devicePixelRatio || 1;
    const [width, height] = [this.host.clientWidth, this.host.clientHeight];
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const styles = getComputedStyle(this.host);
    const color = (name: string) => styles.getPropertyValue(name).trim();
    const { x, y, k } = this.camera;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    const shown = (at: number) => at <= this.step;
    const lit = (on: boolean) => (this.focus || this.ruleFocus ? on : true);

    context.lineWidth = Math.max(0.5, Math.min(1.2, k));
    for (let slot = -1; slot < RULE_SLOTS; slot += 1) {
      for (const on of [false, true]) {
        context.beginPath();
        for (const edge of scene.edges) {
          if (edge.slot !== slot || !shown(edge.layer)) continue;
          const wanted = this.ruleFocus
            ? edge.rule === this.ruleFocus
            : (this.focus?.edges.has(edge.index) ?? true);
          if (wanted !== on) continue;
          context.moveTo(edge.src.x * k + x, edge.src.y * k + y);
          context.lineTo(edge.dst.x * k + x, edge.dst.y * k + y);
        }
        context.strokeStyle = color(slot < 0 ? "--rule-other" : `--rule-${slot}`);
        context.globalAlpha = on ? 0.7 : 0.06;
        context.stroke();
      }
    }
    const ink = color("--text");
    const radius = Math.max(1, Math.min(4, 3.2 * k));
    for (const node of scene.nodes) {
      if (!shown(node.layer)) continue;
      context.globalAlpha = lit(this.focus?.nodes.has(node.id) ?? true) ? 1 : 0.12;
      const chosen = node.id === this.focus?.node;
      const ends = node.end === "halt" || node.end === "stuck";
      context.beginPath();
      const size = chosen ? radius * 2 : ends ? radius * 1.35 : radius;
      context.arc(node.x * k + x, node.y * k + y, size, 0, Math.PI * 2);
      context.fillStyle = chosen ? color("--accent") : ink;
      context.fill();
    }
    context.globalAlpha = 1;
    context.fillStyle = color("--muted");
    context.font = "11px MRM Mono, Menlo, monospace";
    context.textAlign = "right";
    const spacing = scene.row * k;
    const every = [1, 2, 5, 10, 20, 50, 100].find((n) => n * spacing >= 16) ?? 200;
    for (let step = 0; step < scene.rows.length; step += every) {
      if (shown(step)) context.fillText(String(step), GUTTER - 14, step * spacing + y + 4);
    }
  }

  private nearest(px: number, py: number): NodeItem | null {
    if (!this.scene) return null;
    const { x, y, k } = this.camera;
    let best: NodeItem | null = null;
    let distance = 12 ** 2;
    for (const node of this.scene.nodes) {
      if (node.layer > this.step) continue;
      const d = (node.x * k + x - px) ** 2 + (node.y * k + y - py) ** 2;
      if (d < distance) [best, distance] = [node, d];
    }
    return best;
  }

  // ---- input ----

  private attachPointer(): void {
    const { host } = this;
    const down = new Map<number, Point>();
    let origin: Point = [0, 0];
    let dragging = false;
    /** Set after a drag, so letting go is not also a click. */
    let swallowClick = false;
    const local = (event: MouseEvent): Point => {
      const box = host.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };

    host.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      swallowClick = false;
      down.set(event.pointerId, local(event));
      origin = local(event);
    });
    host.addEventListener("pointermove", (event) => {
      const last = down.get(event.pointerId);
      if (!last) return;
      const now = local(event);
      // Capturing the pointer on press would send the click to the host
      // instead of the chip, so wait until this is clearly a drag.
      if (!dragging && Math.hypot(now[0] - origin[0], now[1] - origin[1]) < 5) return;
      if (!dragging) {
        dragging = true;
        this.userMoved = true;
        host.classList.add("dragging");
        host.setPointerCapture(event.pointerId);
        this.onHover(null, 0, 0);
      }
      const others = [...down].filter(([id]) => id !== event.pointerId);
      const other = others[0]?.[1];
      const { x, y, k } = this.camera;
      if (other) {
        const was = Math.hypot(last[0] - other[0], last[1] - other[1]);
        const is = Math.hypot(now[0] - other[0], now[1] - other[1]);
        if (was > 0) this.zoomAt((now[0] + other[0]) / 2, (now[1] + other[1]) / 2, is / was);
      } else {
        this.moveCamera({ k, x: x + now[0] - last[0], y: y + now[1] - last[1] });
      }
      down.set(event.pointerId, now);
    });
    const release = (event: PointerEvent) => {
      if (!down.delete(event.pointerId) || down.size) return;
      swallowClick = dragging;
      dragging = false;
      host.classList.remove("dragging");
    };
    host.addEventListener("pointerup", release);
    host.addEventListener("pointercancel", release);

    host.addEventListener("click", (event) => {
      if (swallowClick) {
        swallowClick = false;
        return;
      }
      const hit = this.canvas
        ? this.nearest(...local(event))?.id
        : Number((event.target as Element).closest<SVGGElement>("g.node")?.dataset["id"]);
      if (!hit) this.select(null);
      else this.select(this.selectedNode === hit ? null : hit);
    });

    host.addEventListener(
      "wheel",
      (event) => {
        const zooming = event.ctrlKey || event.metaKey;
        if (this.embedded && !zooming) return;
        event.preventDefault();
        this.userMoved = true;
        this.onHover(null, 0, 0);
        if (zooming) {
          this.zoomAt(...local(event), Math.exp(-event.deltaY * (event.deltaMode ? 0.05 : 0.008)));
          return;
        }
        const scale = event.deltaMode ? 24 : 1;
        const { x, y, k } = this.camera;
        this.moveCamera({ k, x: x - event.deltaX * scale, y: y - event.deltaY * scale });
      },
      { passive: false },
    );

    // A tap opens the card, which says more than the hover note would.
    const hovers = window.matchMedia("(hover: hover)");
    host.addEventListener("mouseover", (event) => {
      if (this.canvas || dragging || !hovers.matches) return;
      const node = (event.target as Element).closest<SVGGElement>("g.node");
      const edge = (event.target as Element).closest<SVGGElement>("g.edge");
      const { clientX, clientY } = event;
      this.markTouching(node ? Number(node.dataset["id"]) : null);
      if (node) this.onHover({ kind: "node", id: Number(node.dataset["id"]) }, clientX, clientY);
      else if (edge) {
        this.onHover({ kind: "edge", index: Number(edge.dataset["index"]) }, clientX, clientY);
      } else this.onHover(null, 0, 0);
    });
    host.addEventListener("mousemove", (event) => {
      if (!this.canvas || dragging || !hovers.matches) return;
      const node = this.nearest(...local(event));
      host.classList.toggle("pointing", node !== null);
      this.onHover(node && { kind: "node", id: node.id }, event.clientX, event.clientY);
    });
    host.addEventListener("mouseleave", () => {
      this.markTouching(null);
      this.onHover(null, 0, 0);
    });
  }

  /** Thicken the arrows into and out of the chip under the pointer. */
  private markTouching(id: number | null): void {
    if (!this.surface || !this.scene) return;
    for (const edge of this.surface.querySelectorAll(".edge.touching")) {
      edge.classList.remove("touching");
    }
    if (id === null) return;
    for (const edge of [...(this.scene.out.get(id) ?? []), ...(this.scene.into.get(id) ?? [])]) {
      edge.element?.classList.add("touching");
    }
  }

  private attachKeys(): void {
    this.host.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") this.zoomBy(1.25);
      else if (event.key === "-") this.zoomBy(0.8);
      else if (event.key === "0") this.fit();
      else if (!this.walk(event)) return;
      event.preventDefault();
    });
  }

  /** Arrow keys on a chip move to a parent, a child, or a neighbor. */
  private walk(event: KeyboardEvent): boolean {
    const id = Number((event.target as Element).closest<SVGGElement>("g.node")?.dataset["id"]);
    const node = this.scene?.byId.get(id);
    if (!node || !this.scene) return false;
    if (event.key === "Enter" || event.key === " ") {
      this.select(this.selectedNode === id ? null : id);
      return true;
    }
    const row = this.scene.rows[node.layer] ?? [];
    const place = row.indexOf(node);
    const visible = (n: NodeItem | undefined) => (n && n.layer <= this.step ? n : undefined);
    const next: Record<string, NodeItem | undefined> = {
      ArrowDown: this.scene.out.get(id)?.find((e) => visible(e.dst) && e.dst.layer > node.layer)?.dst,
      ArrowUp: this.scene.into.get(id)?.find((e) => e.src.layer < node.layer)?.src,
      ArrowLeft: row[place - 1],
      ArrowRight: row[place + 1],
    };
    if (!(event.key in next)) return false;
    const target = next[event.key];
    if (target?.element) {
      node.element?.setAttribute("tabindex", "-1");
      target.element.setAttribute("tabindex", "0");
      target.element.focus({ preventScroll: true });
      this.keepInView(target.layer);
    }
    return true;
  }
}
