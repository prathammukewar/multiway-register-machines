/** The page: machine list, result, graph and inspector, and what happens when
 * any of them is touched. */

import {
  DEFAULT_PARAMS,
  type Address,
  isMachineDoc,
  machineAddress,
  readAddress,
  readView,
  stateAddress,
} from "./address.js";
import { CancelledError, EngineClient, type EngineStage } from "./api.js";
import { describeAction, describeEnd, describeRule, plural, registersText } from "./describe.js";
import { button, byId, h, reducedMotion } from "./dom.js";
import { MachineEditor } from "./editor.js";
import { GraphView, type HoverTarget } from "./graphview.js";
import { renderNumbers } from "./numbers.js";
import { RegistersView } from "./registers.js";
import { save, toPng } from "./share.js";
import { Story } from "./story.js";
import { Tooltip } from "./tooltip.js";
import type {
  AppState,
  Catalog,
  CatalogEntry,
  Knob,
  MachineDoc,
  RuleJson,
  RunOk,
  RunResult,
  View,
} from "./types.js";

/** Where the site lives; machine pages sit one folder below it. */
const ROOT = new URL(document.documentElement.dataset["root"] ?? "./", location.href.split("#")[0])
  .toString()
  .replace(/\?.*$/, "");
/** `?embed` strips the page down to the graph for iframes in posts and notes. */
const EMBED = new URLSearchParams(location.search).has("embed");
const DEFAULT_MACHINE = "fibonacci";

interface RunOptions {
  /** Let states glide to their new places, for merging and splitting. */
  morph?: boolean;
  /** Draw the graph step by step once it arrives. */
  reveal?: number;
  /** Add a browser history entry instead of replacing the current one. */
  push?: boolean;
}

interface Snapshot {
  state: AppState;
  pristine: boolean;
  knob: number | null;
}

class App {
  private engine!: EngineClient;
  private catalog: Catalog = { wheel: "", groups: [], machines: [] };
  private byId = new Map<string, CatalogEntry>();
  private tooltip = new Tooltip();
  private graph: GraphView;
  private registers: RegistersView;
  private editor: MachineEditor;
  private story: Story;

  private state: AppState = { doc: emptyDoc(), params: { ...DEFAULT_PARAMS }, preset: null };
  private entry: CatalogEntry | null = null;
  /** The slider's value when it differs from the machine's own. */
  private knob: number | null = null;
  /** True while the machine is a catalog machine, changed at most by its slider. */
  private pristine = false;
  private undoStack: Snapshot[] = [];
  private committed: Snapshot | null = null;

  private run: RunOk | null = null;
  private rules = new Map<string, RuleJson>();
  private onlyPc = false;
  private view: View = "graph";
  private step = 0;
  private playTimer = 0;
  private branchialOn = false;
  private sample = -1;

  private busy = false;
  private queued: RunOptions | null = null;
  private storedShown = false;
  /** Whether a state or path has been opened, so the hint has done its job. */
  private hintDone = false;
  private stage: EngineStage = "loading-pyodide";
  private failure = "";

  constructor() {
    this.graph = new GraphView(
      byId("graph-host"),
      (node) => this.showSelection(node),
      (target, x, y) => this.showGraphTip(target, x, y),
      EMBED,
    );
    this.registers = new RegistersView(
      byId("registers-host"),
      (step) => this.goToStep(step),
      (title, lines, x, y) => {
        if (title) this.tooltip.showAt(x, y, title, lines);
        else this.tooltip.hide();
      },
    );
    this.editor = new MachineEditor(byId("editor"), {
      onChange: () => this.edited(),
      onHoverRule: (id) => this.graph.highlightRule(id),
      onUndo: () => this.undo(),
      canUndo: () => this.undoStack.length > 0,
    });
    this.story = new Story(
      byId("story"),
      {
        show: (k, merged, morph) => this.showStoryRun(k, merged, morph),
        setStep: (step) => this.goToStep(step ?? this.lastStep),
      },
      // The address never changed, so it still says what was open before.
      () => void this.openHere({}),
      () => this.tellingStory(false),
    );
  }

  async boot(): Promise<void> {
    this.attach();
    this.catalog = (await fetchJson("public/catalog.json")) as Catalog;
    this.byId = new Map(this.catalog.machines.map((entry) => [entry.id, entry]));
    this.engine = new EngineClient(
      new URL(`public/wheels/${this.catalog.wheel}`, ROOT).toString(),
      (stage, detail) => this.showStage(stage, detail),
    );
    this.engine.start();
    await this.openHere({ reveal: 2800 });
  }

  // ---- opening machines ----

  private async openHere(options: RunOptions): Promise<void> {
    const address = await readAddress(location.href, ROOT, new Set(this.byId.keys()));
    await this.open(address, options, readView(location.href));
  }

  private async open(
    address: Address,
    options: RunOptions,
    view: View | null = null,
  ): Promise<void> {
    this.story.end(true);
    if (address.kind === "state") {
      this.adopt(address.state, false);
      this.setView(view ?? "graph");
      await this.evolve(options);
      return;
    }
    const id = address.kind === "machine" ? address.id : DEFAULT_MACHINE;
    const entry = this.byId.get(id);
    if (!entry) return;
    const doc = (await fetchJson(`public/presets/${id}.json`)) as MachineDoc;
    const knob = address.kind === "machine" ? clampKnob(entry.knob, address.knob) : null;
    if (entry.knob && knob !== null) turnKnob(doc, entry.knob, knob);
    const params = { ...DEFAULT_PARAMS, max_steps: entry.max_steps };
    this.adopt({ doc, params, preset: id }, true, knob);
    this.setView(view ?? entry.view);
    if (id === "custom") this.editor.setEditing(true);
    if (address.kind === "damaged") {
      this.showBanner(
        "That link is cut short or damaged, so here is the starting machine instead. " +
          "Ask for the link again, or pick a machine from the list.",
        "warning",
      );
      this.bannerStays = true;
    }
    await this.evolve(options);
  }

  /** Make a machine the current one and fill in everything that describes it. */
  private adopt(state: AppState, pristine: boolean, knob: number | null = null): void {
    this.state = state;
    this.pristine = pristine;
    this.knob = knob;
    this.entry = (state.preset && this.byId.get(state.preset)) || null;
    this.undoStack = [];
    this.committed = this.snapshot();
    this.editor.setDocument(state.doc);
    this.editor.setEditing(false);
    this.bannerStays = false;
    this.hideBanner();
    this.describeMachine();
  }

  private describeMachine(): void {
    const { doc, params } = this.state;
    byId("machine-name").textContent = doc.name ?? "Unnamed machine";
    byId("description").textContent = doc.description ?? "";
    const hint = byId("try-next");
    hint.textContent = this.pristine && this.entry ? this.entry.try_next : "";
    hint.hidden = !hint.textContent;
    for (const link of document.querySelectorAll<HTMLElement>("[data-machine]")) {
      const current = this.pristine && link.dataset["machine"] === this.state.preset;
      if (current) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    byId<HTMLInputElement>("depth").value = String(params.max_steps);
    byId<HTMLInputElement>("max-states").value = String(params.max_states);
    byId<HTMLInputElement>("max-frontier").value = String(params.max_frontier);
    byId<HTMLInputElement>("merge").checked = params.mode === "states";

    const knob = this.entry?.knob ?? null;
    const row = byId("knob");
    row.hidden = !knob || !this.pristine;
    if (knob) {
      const slider = byId<HTMLInputElement>("knob-slider");
      slider.min = String(knob.low);
      slider.max = String(knob.high);
      slider.value = String(readKnob(doc, knob));
      byId("knob-label").textContent = knob.label;
      byId("knob-value").textContent = slider.value;
    }
  }

  private snapshot(): Snapshot {
    const { state, pristine, knob } = this;
    return { state: structuredClone(state), pristine, knob };
  }

  private remember(): void {
    if (this.committed) this.undoStack.push(this.committed);
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.committed = this.snapshot();
  }

  /** The rules or starting values changed in the editor. */
  private edited(): void {
    this.pristine = false;
    this.knob = null;
    this.remember();
    this.describeMachine();
    void this.evolve({});
  }

  undo(): void {
    const last = this.undoStack.pop();
    if (!last) return;
    this.state = last.state;
    this.pristine = last.pristine;
    this.knob = last.knob;
    this.committed = this.snapshot();
    this.editor.setDocument(this.state.doc);
    this.describeMachine();
    void this.evolve({});
  }

  private turn(value: number): void {
    const knob = this.entry?.knob;
    if (!knob) return;
    turnKnob(this.state.doc, knob, value);
    this.knob = value;
    byId("knob-value").textContent = String(value);
    this.committed = this.snapshot();
    this.editor.setDocument(this.state.doc);
    void this.evolve({});
  }

  /** Depth, merging or a limit changed. */
  private settingsChanged(options: RunOptions = {}): void {
    const { params } = this.state;
    params.mode = byId<HTMLInputElement>("merge").checked ? "states" : "tree";
    params.max_steps = readCount("depth", params.max_steps, 5000);
    params.max_states = readCount("max-states", params.max_states, 100_000);
    params.max_frontier = readCount("max-frontier", params.max_frontier, 100_000);
    this.remember();
    this.describeMachine();
    void this.evolve(options);
  }

  async openRandom(): Promise<void> {
    const seed = Math.floor(Math.random() * 900_000) + 1;
    const found = await this.engine
      .call<{ ok: true; document: MachineDoc; max_steps: number }>("random", { seed })
      .catch(() => null);
    if (!found?.ok) return;
    this.story.end(true);
    const params = { ...DEFAULT_PARAMS, max_steps: found.max_steps };
    this.adopt({ doc: found.document, params, preset: null }, false);
    this.setView("graph");
    await this.evolve({ push: true, reveal: 1200 });
  }

  async openFile(file: File): Promise<void> {
    let doc: unknown = null;
    try {
      doc = JSON.parse(await file.text());
      // An exported run carries its machine and its starting point.
      const run = doc as { schema?: string; machine?: MachineDoc; parameters?: { initial?: [number, number[]][] } };
      if (run.schema === "mrm/evolution/1" && run.machine) {
        doc = { ...run.machine, initial: run.parameters?.initial?.[0] };
      }
    } catch {
      this.showBanner(`${file.name} is not a JSON file.`, "error");
      return;
    }
    if (!isMachineDoc(doc)) {
      this.showBanner(`${file.name} does not hold a machine this page can read.`, "error");
      return;
    }
    doc.name ??= file.name.replace(/\.json$/i, "");
    this.story.end(true);
    this.adopt({ doc, params: { ...DEFAULT_PARAMS }, preset: null }, false);
    this.setView("graph");
    await this.evolve({ push: true, reveal: 1200 });
  }

  // ---- running ----

  private isDefault(): boolean {
    const { params } = this.state;
    return (
      this.pristine &&
      this.entry !== null &&
      params.mode === "states" &&
      params.max_steps === this.entry.max_steps &&
      params.max_states === DEFAULT_PARAMS.max_states &&
      params.max_frontier === DEFAULT_PARAMS.max_frontier
    );
  }

  private async saveAddress(push: boolean): Promise<void> {
    const url = new URL(
      this.isDefault() && this.entry
        ? machineAddress(ROOT, this.entry.id, this.knob)
        : await stateAddress(ROOT, this.state),
    );
    const own = this.pristine && this.entry ? this.entry.view : "graph";
    if (this.view !== own) url.search = `?view=${this.view}`;
    byId<HTMLAnchorElement>("open-full").href = url.toString();
    if (EMBED) url.search = url.search ? `${url.search}&embed` : "?embed";
    // The front page stays the front page until something is chosen.
    const untouched = !push && this.isDefault() && this.knob === null && this.view === own;
    if (untouched && this.entry?.id === DEFAULT_MACHINE && location.href.split("#")[0] === ROOT) {
      if (location.hash) history.replaceState(null, "", ROOT);
      return;
    }
    if (url.toString() === location.href) return;
    if (push) history.pushState(null, "", url);
    else history.replaceState(null, "", url);
  }

  /** Run the current machine. Changes made while the engine is working are
   * folded into one more run at the end, so dragging a slider stays smooth. */
  private async evolve(options: RunOptions): Promise<void> {
    this.stopPlaying();
    this.tooltip.hide();
    void this.saveAddress(options.push ?? false);
    if (!this.engine.isReady && this.isDefault() && this.knob === null) {
      await this.showStored(this.entry?.id ?? "", options);
    } else if (!this.engine.isReady && !this.run) {
      // The page arrives with the front machine's result; this is another one.
      byId("lead").textContent = "One moment";
      byId("tail").textContent = "while Python loads";
      byId("note").textContent = "";
    }
    if (this.busy) {
      this.queued = options;
      return;
    }
    this.busy = true;
    let next: RunOptions | null = options;
    while (next) {
      const current: RunOptions = next;
      this.queued = null;
      const result = await this.engine
        .run(JSON.stringify(this.state.doc), this.state.params)
        .catch((error: Error) => error);
      next = this.queued;
      if (next) continue;
      if (result instanceof CancelledError) {
        this.showBanner("Stopped. The engine is starting again.", "warning");
      } else if (result instanceof Error) {
        if (this.stage !== "failed") this.showBanner(`The engine stopped: ${result.message}`, "error");
      } else {
        this.accept(result, current);
      }
    }
    this.busy = false;
  }

  private async showStored(id: string, options: RunOptions): Promise<void> {
    const entry = this.entry;
    try {
      const stored = (await fetchJson(`public/runs/${id}.json`)) as RunResult;
      // The engine may have come up, or the machine changed, in the meantime.
      if (!stored.ok || this.engine.isReady || entry !== this.entry || !this.isDefault()) return;
      this.show(stored, options);
      this.storedShown = true;
    } catch {
      // No stored run for this machine: the engine draws it when it is ready.
    }
  }

  private accept(result: RunResult, options: RunOptions): void {
    if (this.story.running) return;
    if (!result.ok) {
      this.editor.setEditing(true);
      this.editor.setProblems(result.problems);
      this.showBanner("The machine has a problem, so the graph shows the last version that worked.", "warning");
      return;
    }
    this.editor.setProblems([]);
    const same = this.storedShown && this.run && sameRun(this.run, result);
    this.storedShown = false;
    if (same) return; // The engine agrees with what is on screen.
    this.hideBanner();
    this.show(result, options);
  }

  private show(run: RunOk, options: RunOptions): void {
    const { evolution } = run;
    this.run = run;
    this.rules = new Map(evolution.machine.rules.map((rule) => [rule.id, rule]));
    this.onlyPc = new Set(evolution.nodes.map(([, pc]) => pc)).size === 1;
    this.sample = -1;
    this.graph.show(run, { morph: options.morph ?? false });
    const single = Math.max(...evolution.growth_series) === 1 && evolution.edges.length < evolution.nodes.length + 1;
    this.registers.show(run.profile.rows, run.profile.clipped_at, single, this.lastStep);
    if (this.view === "table") this.renderTable();
    this.editor.setRuleSlots(this.graph.ruleSlots());
    this.renderLegend();
    renderNumbers(byId("numbers"), run, this.onlyPc, (node) => {
      this.setView("graph");
      this.goToStep(this.lastStep);
      this.graph.select(node);
    });
    this.renderDiagrams(run);
    this.renderReach(run);
    byId("card").hidden = true;
    byId("trace").hidden = run.samples.paths.length === 0 || single;
    byId("dots-note").hidden = !this.graph.usingDots;
    const slider = byId<HTMLInputElement>("step-slider");
    slider.max = String(this.lastStep);
    this.goToStep(this.lastStep);
    const { lead, tail } = run.headline;
    const front = location.href.split(/[?#]/)[0] === ROOT && this.isDefault();
    if (!front) document.title = `${this.state.doc.name ?? "Machine"}: ${lead} ${tail}`;
    if (options.reveal && !reducedMotion() && !document.hidden) this.play(options.reveal);
    document.body.classList.add("ready");
  }

  private renderHeadline(): void {
    if (!this.run) return;
    const { headline, routes } = this.run;
    const finished = this.step >= this.lastStep;
    byId("lead").textContent = finished ? headline.lead : (routes[this.step] ?? headline.lead);
    byId("tail").textContent = finished ? headline.tail : `by step ${this.step}`;
    byId("note").textContent = headline.note;
  }

  /** Say when the drawing stops before the paths do, and offer to go on. */
  private renderReach(run: RunOk): void {
    const { truncation_reason: reason, nodes } = run.evolution;
    const line = byId("reach");
    line.hidden = reason === null;
    if (reason === null) return;
    const depth = this.state.params.max_steps;
    if (reason === "max_steps") {
      const deeper = Math.min(5000, Math.ceil((depth * 1.5) / 5) * 5);
      line.replaceChildren(
        `The paths go on past step ${depth}.`,
        button(`Go on to step ${deeper}`, () => {
          byId<HTMLInputElement>("depth").value = String(deeper);
          this.settingsChanged();
        }, { class: "plain" }),
      );
      return;
    }
    line.replaceChildren(
      `Drawing stopped at ${plural(nodes.length, "state")}, the limit set under Settings, so this is only the beginning.`,
    );
  }

  // ---- steps ----

  private get lastStep(): number {
    return Math.max((this.run?.evolution.layers.length ?? 1) - 1, 0);
  }

  private goToStep(step: number, follow = true): void {
    this.step = Math.min(Math.max(step, 0), this.lastStep);
    const slider = byId<HTMLInputElement>("step-slider");
    slider.value = String(this.step);
    slider.setAttribute("aria-valuetext", `Step ${this.step} of ${this.lastStep}`);
    byId("step-readout").textContent = `Step ${this.step} of ${this.lastStep}`;
    const moving = this.step < this.lastStep || this.playTimer !== 0;
    this.graph.setStep(this.step, follow && moving);
    this.registers.setStep(this.step, follow && moving);
    this.renderHeadline();
    if (this.branchialOn) void this.refreshBranchial();
  }

  /** Walk from the current step to the end, starting over from the end. */
  play(duration?: number): void {
    window.clearInterval(this.playTimer);
    if (this.step >= this.lastStep) this.goToStep(0);
    const steps = Math.max(this.lastStep - this.step, 1);
    const pace = duration ? duration / steps : Math.min(480, 14_000 / steps);
    // Browsers clamp short timers; past that, take several steps at a time.
    const tick = Math.max(pace, 40);
    const stride = Math.max(1, Math.round(tick / pace));
    this.playTimer = window.setInterval(() => {
      this.goToStep(this.step + stride);
      if (this.step < this.lastStep) return;
      this.stopPlaying();
      // The opening ends on the whole picture; pressing Play stays put.
      if (duration) this.graph.settle();
    }, tick);
    byId("play").textContent = "Pause";
  }

  stopPlaying(): void {
    window.clearInterval(this.playTimer);
    this.playTimer = 0;
    byId("play").textContent = "Play";
  }

  private togglePlaying(): void {
    if (this.playTimer) this.stopPlaying();
    else this.play();
  }

  private async refreshBranchial(): Promise<void> {
    const step = this.step;
    const result = await this.engine
      .call<{ ok: true; edges: [number, number][] }>("branchial", { step })
      .catch(() => null);
    if (result?.ok && step === this.step && this.branchialOn) this.graph.setBranchial(result.edges);
  }

  // ---- views ----

  private setView(view: View): void {
    this.view = view;
    for (const name of ["graph", "registers", "table"] as const) {
      byId(`${name}-host`).hidden = name !== view;
      byId(`view-${name}`).setAttribute("aria-pressed", String(name === view));
    }
    byId("graph-tools").hidden = view !== "graph";
    byId("hint").hidden = view !== "graph" || this.hintDone;
    if (view !== "graph") this.closeCard();
    if (view === "table") this.renderTable();
    if (view === "registers") this.registers.paint();
  }

  private renderTable(): void {
    if (!this.run) return;
    const { evolution, paths } = this.run;
    const limit = 500;
    const layerOf = new Map<number, number>();
    evolution.layers.forEach((layer, step) => layer.forEach((id) => layerOf.set(id, step)));
    const ends = { halt: "ends", stuck: "ends", cutoff: "goes on" };
    const body = h("tbody");
    for (const [id, pc, registers] of evolution.nodes.slice(0, limit)) {
      const cells = [layerOf.get(id) ?? "", pc, registers.join(", "), paths[String(id)] ?? ""];
      const end = evolution.terminals[String(id)];
      const open = () => {
        this.setView("graph");
        this.graph.select(id);
      };
      const row = h("tr", { attrs: { tabindex: "0" }, on: { click: open } });
      row.addEventListener("keydown", (event) => event.key === "Enter" && open());
      for (const cell of cells) row.append(h("td", { text: String(cell) }));
      row.append(h("td", { text: end ? ends[end] : "" }));
      body.append(row);
    }
    const head = h("tr");
    for (const title of ["First step", "Instruction", "Registers", "Paths to it", ""]) {
      head.append(h("th", { text: title, attrs: { scope: "col" } }));
    }
    const more = evolution.nodes.length > limit
      ? h("p", { class: "view-note", text: `The first ${limit} of ${plural(evolution.nodes.length, "state")}. Save as JSON for all of them.` })
      : null;
    byId("table-host").replaceChildren(
      h("table", {}, h("caption", { text: "Every state. Click one to find it in the graph." }), h("thead", {}, head), body),
      ...(more ? [more] : []),
    );
  }

  private renderLegend(): void {
    const legend = byId("legend");
    legend.replaceChildren();
    let others = 0;
    for (const [id, slot] of this.graph.ruleSlots()) {
      if (slot < 0) {
        others += 1;
        continue;
      }
      const rule = this.rules.get(id);
      const item = h(
        "li",
        { title: id, tip: rule ? describeRule(rule, this.onlyPc) : "", attrs: { tabindex: "0" } },
        h("span", { class: `swatch rule-${slot}` }),
        id,
      );
      item.addEventListener("mouseenter", () => this.graph.highlightRule(id));
      item.addEventListener("mouseleave", () => this.graph.highlightRule(null));
      item.addEventListener("focus", () => this.graph.highlightRule(id));
      item.addEventListener("blur", () => this.graph.highlightRule(null));
      legend.append(item);
    }
    if (others) {
      legend.append(h("li", {}, h("span", { class: "swatch rule-other" }), `${others} more`));
    }
  }

  private renderDiagrams(run: RunOk): void {
    byId("diagrams").hidden = !run.rule_plot;
    byId("diagram-host").innerHTML = (run.rule_plot ?? "") + (run.circle_plot ?? "");
  }

  // ---- the card over the graph ----

  private openCard(...content: (Node | string)[]): void {
    const card = byId("card");
    card.replaceChildren(...content);
    card.hidden = this.story.running;
    this.hintDone = true;
    byId("hint").hidden = true;
  }

  private closeCard(): void {
    if (byId("card").hidden) return;
    byId("card").hidden = true;
    this.sample = -1;
    this.graph.trace(null);
  }

  private showSelection(id: number | null): void {
    const run = this.run;
    const node = run?.evolution.nodes.find(([other]) => other === id);
    if (!run || !node || id === null) {
      byId("card").hidden = true;
      this.sample = -1;
      return;
    }
    this.sample = -1;
    const [, pc, registers] = node;
    const { layers, edges, terminals } = run.evolution;
    const arrives = edges.some((edge) => edge[1] === id);
    const leaving = [...new Set(edges.filter((edge) => edge[0] === id).map((edge) => edge[2]))];
    const slots = new Map(this.graph.ruleSlots());
    const count = run.paths[String(id)] ?? "0";
    const ways = count === "endless" ? "Endless paths lead" : count === "1" ? "One path leads" : `${count} paths lead`;
    const first = layers.findIndex((layer) => layer.includes(id));
    const facts = [
      arrives ? `${ways} here, the shortest in ${plural(first, "step")}` : "Every path starts here",
      describeEnd(terminals[String(id)]),
    ];
    const next = leaving.flatMap((name) => {
      const rule = this.rules.get(name);
      if (!rule) return [];
      const slot = slots.get(name) ?? -1;
      const swatch = h("span", { class: `swatch rule-${slot < 0 ? "other" : slot}` });
      return [h("li", {}, swatch, describeAction(rule, this.onlyPc))];
    });
    this.openCard(
      h("h3", { text: `${this.onlyPc ? "" : `Instruction ${pc}, `}${registersText(registers)}` }),
      h("ul", {}, ...facts.filter(Boolean).map((text) => h("li", { text }))),
      ...(next.length ? [h("p", { text: "From here a path can" }), h("ul", { class: "choices" }, ...next)] : []),
      h("div", { class: "buttons" }, button("Close", () => this.graph.select(null), { class: "plain" })),
    );
  }

  /** Light up one path from start to end, a different one each time. */
  private traceNext(): void {
    const run = this.run;
    if (!run?.samples.paths.length) return;
    this.stopPlaying();
    this.goToStep(this.lastStep);
    const next = (this.sample + 1) % run.samples.paths.length;
    const path = run.samples.paths[next];
    if (!path) return;
    this.graph.trace(path.edges);
    const title = path.number ? `Path ${path.number} of ${run.samples.of}` : "One random run";
    this.openCard(
      h("h3", { text: title }),
      h("p", { text: `${plural(path.edges.length, "step")}, one arrow each` }),
      h("div", { class: "buttons" },
        button("Another", () => this.traceNext()),
        button("Close", () => this.closeCard(), { class: "plain" }),
      ),
    );
    this.sample = next;
  }

  private showGraphTip(target: HoverTarget | null, x: number, y: number): void {
    const run = this.run;
    if (!target || !run) {
      this.tooltip.hide();
      return;
    }
    const { evolution, paths } = run;
    if (target.kind === "node") {
      const node = evolution.nodes.find(([id]) => id === target.id);
      if (!node) return;
      const [id, pc, registers] = node;
      const count = paths[String(id)] ?? "0";
      this.tooltip.showAt(x, y, `${this.onlyPc ? "" : `Instruction ${pc}, `}${registersText(registers)}`, [
        count === "endless" ? "Endless paths lead here" : count === "1" ? "One path leads here" : `${count} paths lead here`,
        describeEnd(evolution.terminals[String(id)]),
      ]);
      return;
    }
    const edge = evolution.edges[target.index];
    const rule = edge && this.rules.get(edge[2]);
    if (rule) this.tooltip.showAt(x, y, rule.id, [describeRule(rule, this.onlyPc)]);
  }

  // ---- the story ----

  private startStory(): void {
    this.closeCard();
    this.tellingStory(true);
    window.scrollTo({ top: 0 });
    void this.story.start();
  }

  /** The panels describe the machine that was open, so set them aside. */
  private tellingStory(on: boolean): void {
    document.body.classList.toggle("telling", on);
    for (const id of ["machines", "inspector"]) byId(id).inert = on;
  }

  private async showStoryRun(k: number, merged: boolean, morph: boolean): Promise<void> {
    this.stopPlaying();
    const name = k === 20 ? "fibonacci" : `story-${k}-${merged ? "merged" : "tree"}`;
    const run = (await fetchJson(`public/runs/${name}.json`)) as RunOk;
    if (!this.story.running) return;
    this.setView("graph");
    this.show(run, { morph });
    byId("machine-name").textContent = "Fibonacci recursion";
    byId("knob").hidden = true;
  }

  // ---- sharing and saving ----

  private async saveAs(kind: "machine" | "json" | "wl" | "svg" | "png"): Promise<void> {
    const base = this.pristine && this.entry ? this.entry.id : "machine";
    if (kind === "machine") {
      save(JSON.stringify(this.state.doc, null, 1), `${base}.machine.json`, "application/json");
      return;
    }
    const picture = this.view === "registers" ? "registers" : "graph";
    const what = kind === "json" || kind === "wl" ? kind : picture;
    const result = await this.engine
      .call<{ ok: true; text: string }>("export", { kind: what, step: this.step })
      .catch(() => null);
    if (!result?.ok) {
      this.showBanner("Saving needs the engine, which is not running.", "error");
      return;
    }
    if (kind === "png") save(await toPng(result.text, ROOT), `${base}-${picture}.png`);
    else if (kind === "svg") save(result.text, `${base}-${picture}.svg`, "image/svg+xml");
    else save(result.text, `${base}.${kind}`, kind === "json" ? "application/json" : "text/plain");
  }

  private async cardImage(): Promise<Blob> {
    const link = this.isDefault() && this.entry ? machineAddress(ROOT, this.entry.id, this.knob) : ROOT;
    const result = await this.engine.call<{ ok: true; text: string }>("card", {
      name: this.state.doc.name ?? "Multiway register machine",
      link: link.replace(/^https?:\/\//, "").replace(/\/$/, ""),
      view: this.view === "registers" ? "registers" : "graph",
    });
    if (!result.ok) throw new Error(result.problems.join(" "));
    return toPng(result.text, ROOT, 2);
  }

  private async copyImage(): Promise<void> {
    const pressed = byId("copy-image");
    const image = this.cardImage();
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
      flash(pressed, "Copied");
    } catch {
      // Some browsers cannot put pictures on the clipboard; a file will do.
      await image.then((blob) => save(blob, "multiway.png")).then(
        () => flash(pressed, "Saved instead"),
        () => flash(pressed, "Not ready yet"),
      );
    }
  }

  private async copyText(pressed: HTMLElement, text: string): Promise<void> {
    await navigator.clipboard.writeText(text).then(
      () => flash(pressed, "Copied"),
      () => flash(pressed, "Copy failed"),
    );
  }

  private embedCode(): string {
    const url = new URL(location.href);
    url.search = url.search ? `${url.search}&embed` : "?embed";
    const name = this.state.doc.name ?? "Multiway register machine";
    return (
      `<iframe src="${url.toString()}" width="100%" height="520" loading="lazy" ` +
      `style="border:1px solid #ddd;border-radius:8px" title="${name.replace(/"/g, "")}"></iframe>`
    );
  }

  // ---- engine state ----

  private showStage(stage: EngineStage, detail = ""): void {
    this.stage = stage;
    const pill = byId("engine");
    const words: Record<EngineStage, string> = {
      "loading-pyodide": "Loading Python",
      "loading-engine": "Loading the engine",
      working: "Working",
      ready: "",
      failed: "",
    };
    // Quick runs should not flash a message.
    window.clearTimeout(this.pillTimer);
    const text = words[stage];
    this.pillTimer = window.setTimeout(() => {
      pill.hidden = !text;
      byId("engine-text").textContent = text;
      byId("stop").hidden = stage !== "working";
    }, stage === "working" ? 350 : 0);
    if (stage === "failed") {
      this.failure = detail.trim().split("\n").pop()?.slice(0, 120) ?? "";
      this.showBanner(
        "The engine could not start, so changes will not run. The machines in the list still open, and reloading usually fixes it." +
          (this.failure ? ` (${this.failure})` : ""),
        "error",
      );
    }
  }
  private pillTimer = 0;

  private showBanner(text: string, kind: "warning" | "error"): void {
    const banner = byId("banner");
    banner.hidden = false;
    banner.textContent = text;
    banner.className = `banner ${kind}`;
  }

  private hideBanner(): void {
    if (this.stage !== "failed" && !this.bannerStays) byId("banner").hidden = true;
  }
  /** Set while a message has to outlast the run that follows it. */
  private bannerStays = false;

  // ---- wiring ----

  private attach(): void {
    const click = (id: string, handler: () => void) =>
      byId(id).addEventListener("click", handler);

    byId("machines").addEventListener("click", (event) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>("[data-machine]");
      if (!link || event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      const id = link.dataset["machine"] ?? "";
      void this.open({ kind: "machine", id, knob: null }, { push: true, reveal: 1200 });
      if (window.matchMedia("(max-width: 900px)").matches) window.scrollTo({ top: 0, behavior: "smooth" });
    });
    click("random", () => void this.openRandom());
    click("open-file", () => byId("file").click());
    byId<HTMLInputElement>("file").addEventListener("change", (event) => {
      const input = event.target as HTMLInputElement;
      const file = input.files?.[0];
      if (file) void this.openFile(file);
      input.value = "";
    });
    window.addEventListener("popstate", () => void this.openHere({}));

    for (const id of ["how", "how-link"]) click(id, () => this.startStory());
    if (window.matchMedia("(pointer: coarse)").matches) {
      byId("hint").textContent = "Tap a state to see every way of reaching it";
    }
    byId<HTMLInputElement>("knob-slider").addEventListener("input", (event) =>
      this.turn(Number((event.target as HTMLInputElement).value)),
    );

    click("play", () => this.togglePlaying());
    byId<HTMLInputElement>("step-slider").addEventListener("input", (event) => {
      this.stopPlaying();
      this.goToStep(Number((event.target as HTMLInputElement).value));
    });
    byId("merge").addEventListener("change", () => this.settingsChanged({ morph: true }));
    byId<HTMLInputElement>("branchial").addEventListener("change", (event) => {
      this.branchialOn = (event.target as HTMLInputElement).checked;
      if (this.branchialOn) void this.refreshBranchial();
      else this.graph.setBranchial([]);
    });
    click("trace", () => this.traceNext());
    for (const view of ["graph", "registers", "table"] as const) {
      click(`view-${view}`, () => {
        this.setView(view);
        void this.saveAddress(false);
      });
    }
    click("zoom-in", () => this.graph.zoomBy(1.25));
    click("zoom-out", () => this.graph.zoomBy(0.8));
    click("zoom-fit", () => this.graph.fit());

    for (const id of ["depth", "max-states", "max-frontier"]) {
      byId(id).addEventListener("change", () => this.settingsChanged());
    }
    click("stop", () => this.engine.cancel());
    click("copy-link", () => void this.copyText(byId("copy-link"), location.href));
    click("copy-image", () => void this.copyImage());
    click("copy-embed", () => void this.copyText(byId("copy-embed"), this.embedCode()));
    for (const kind of ["machine", "json", "wl", "svg", "png"] as const) {
      click(`save-${kind}`, () => void this.saveAs(kind));
    }
    document.querySelector(".skip-link")?.addEventListener("click", (event) => {
      event.preventDefault();
      byId("graph-host").focus();
    });
    document.addEventListener("keydown", (event) => this.key(event));
  }

  private key(event: KeyboardEvent): void {
    if (event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    const typing = target?.closest("input:not([type=range]):not([type=checkbox]), textarea, select");
    if (event.key === "Escape") {
      if (this.story.running) this.story.end();
      else if (typing instanceof HTMLElement) typing.blur();
      else {
        this.graph.select(null);
        this.closeCard();
      }
      return;
    }
    if (typing || event.altKey) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "z") {
      event.preventDefault();
      this.undo();
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    // Space and the arrows already mean something on a focused control.
    if (target?.closest("button, a, summary, input, [role=button], [tabindex='0']:not(.view-host)")) return;
    if (event.key === " ") {
      event.preventDefault();
      if (!this.story.running) this.togglePlaying();
    } else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      this.stopPlaying();
      this.goToStep(this.step + (event.key === "ArrowRight" ? 1 : -1));
    }
  }
}

function flash(element: HTMLElement, text: string): void {
  const before = element.dataset["label"] ?? element.textContent ?? "";
  element.dataset["label"] = before;
  element.textContent = text;
  window.setTimeout(() => {
    element.textContent = before;
  }, 1500);
}

function sameRun(a: RunOk, b: RunOk): boolean {
  return JSON.stringify(a.evolution) === JSON.stringify(b.evolution);
}

function emptyDoc(): MachineDoc {
  return { schema: "mrm/machine/1", n_registers: 1, rules: [], halt_pcs: [], initial: [1, [0]] };
}

function clampKnob(knob: Knob | null, value: number | null): number | null {
  return knob && value !== null ? Math.min(knob.high, Math.max(knob.low, value)) : null;
}

/** A knob sets a starting register, or the bound in every `r < bound`. */
function readKnob(doc: MachineDoc, knob: Knob): number {
  if (knob.register) return doc.initial?.[1][knob.register - 1] ?? knob.low;
  const bound = doc.rules.flatMap((rule) => rule.guard).find((c) => c.op === "<");
  return bound?.value ?? knob.low;
}

function turnKnob(doc: MachineDoc, knob: Knob, value: number): void {
  if (knob.register && doc.initial) doc.initial[1][knob.register - 1] = value;
  else {
    for (const rule of doc.rules) for (const c of rule.guard) if (c.op === "<") c.value = value;
  }
}

function readCount(id: string, fallback: number, most: number): number {
  const value = Number(byId<HTMLInputElement>(id).value);
  return Number.isInteger(value) && value > 0 ? Math.min(value, most) : fallback;
}

async function fetchJson(path: string): Promise<unknown> {
  // no-cache still allows a 304; it only forbids silently serving an old file.
  const response = await fetch(new URL(path, ROOT), { cache: "no-cache" });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

if (EMBED) document.body.classList.add("embed");
void new App().boot();
