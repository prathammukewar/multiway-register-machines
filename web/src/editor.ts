/** The rules, first as sentences and, when asked, as fields to change.
 *
 * Conditions and updates use a compact text form that round-trips with the
 * JSON document: `r1>0 & r2%2==1` and `r1-=1, r2+=2`. The parser also takes
 * the spellings people try first, such as `r1 >= 1 and r2 = 0` or `r1--`.
 */

import { describeRule, hasOnePc } from "./describe.js";
import { button, h, svg } from "./dom.js";
import type { ConditionJson, MachineDoc, RuleJson, UpdateJson } from "./types.js";

const GUARD = /^r(\d+)\s*(?:(?:%|mod)\s*(\d+)\s*={1,2}\s*(\d+)|(>=|<=|≥|≤|={1,2}|<|>)\s*(\d+))$/i;
const UPDATE = /^r(\d+)\s*(?:(\+\+|--)|([+-])\s*=\s*(\d+))$/i;

export function formatGuard(guard: ConditionJson[]): string {
  return guard
    .map((c) =>
      c.op === "%==" ? `r${c.reg}%${c.modulus}==${c.value}` : `r${c.reg}${c.op}${c.value}`,
    )
    .join(" & ");
}

export function formatUpdates(updates: UpdateJson[]): string {
  return updates
    .map((u) => `r${u.reg}${u.delta < 0 ? "-=" : "+="}${Math.abs(u.delta)}`)
    .join(", ");
}

export function parseGuard(text: string): ConditionJson[] {
  if (!text.trim()) return [];
  return text.split(/\s*(?:&&?|,|;|\band\b)\s*/i).map((part) => {
    const match = GUARD.exec(part.trim());
    if (!match) {
      throw new Error(`"${part.trim()}" is not a condition. Try r1>0, r2==3 or r1%2==1.`);
    }
    const reg = Number(match[1]);
    if (match[2] !== undefined) {
      return { reg, op: "%==", value: Number(match[3]), modulus: Number(match[2]) };
    }
    const value = Number(match[5]);
    switch (match[4]) {
      case "<=":
      case "≤":
        return { reg, op: "<", value: value + 1 };
      case ">=":
      case "≥":
        return { reg, op: ">=", value };
      case "<":
      case ">":
        return { reg, op: match[4], value };
      default:
        return { reg, op: "==", value };
    }
  });
}

export function parseUpdates(text: string): UpdateJson[] {
  if (!text.trim()) return [];
  return text.split(/\s*(?:,|;|&|\band\b)\s*/i).map((part) => {
    const match = UPDATE.exec(part.trim());
    if (!match) throw new Error(`"${part.trim()}" is not a change. Try r1-=1 or r2+=3.`);
    const sign = (match[2] ?? match[3] ?? "+").startsWith("-") ? -1 : 1;
    return { reg: Number(match[1]), delta: sign * (match[4] === undefined ? 1 : Number(match[4])) };
  });
}

export function parsePc(text: string): number {
  const pc = Number(text);
  if (!Number.isInteger(pc) || pc < 1) throw new Error("Instruction numbers start at 1.");
  return pc;
}

function parseCounts(text: string, low: number, what: string): number[] {
  const values = text.split(/[\s,]+/).filter(Boolean).map(Number);
  if (values.some((v) => !Number.isInteger(v) || v < low)) {
    throw new Error(`${what} must be whole numbers from ${low} up, separated by commas.`);
  }
  return values;
}

/** The article's instruction box: gray by register, with a triangle that
 * points right for "add" and left for "take away". */
export function instructionBox(update: UpdateJson, registers: number): SVGSVGElement {
  const shade = registers < 2 ? 80 : 80 - ((update.reg - 1) * 30) / (registers - 1);
  const box = svg("svg", { class: "box", viewBox: "0 0 18 18", width: 18, height: 18 });
  box.setAttribute("aria-hidden", "true");
  box.append(
    svg("rect", { x: 1, y: 1, width: 16, height: 16, rx: 3, fill: `hsl(0 0% ${shade}%)` }),
    svg("path", { d: update.delta > 0 ? "M 6 4.6 L 13 9 L 6 13.4 z" : "M 12 4.6 L 5 9 L 12 13.4 z" }),
  );
  return box;
}

export interface EditorCallbacks {
  /** The document changed and is valid as far as the page can tell. */
  onChange(): void;
  onHoverRule(id: string | null): void;
  onUndo(): void;
  canUndo(): boolean;
}

export class MachineEditor {
  private doc: MachineDoc = { schema: "mrm/machine/1", n_registers: 1, rules: [], halt_pcs: [] };
  private slots = new Map<string, number>();
  private editing = false;
  private problems: string[] = [];
  /** Text a field could not use yet, with the reason, kept until it is fixed. */
  private drafts = new Map<string, { text: string; error: string }>();
  private queued = false;

  constructor(
    private host: HTMLElement,
    private callbacks: EditorCallbacks,
  ) {}

  setDocument(doc: MachineDoc): void {
    this.doc = doc;
    this.drafts.clear();
    this.problems = [];
    this.render();
  }

  setProblems(problems: string[]): void {
    if (!problems.length && !this.problems.length) return;
    this.problems = problems;
    this.render();
  }

  setRuleSlots(slots: Map<string, number>): void {
    this.slots = slots;
    for (const swatch of this.host.querySelectorAll<HTMLElement>("[data-swatch]")) {
      swatch.className = this.swatchClass(swatch.dataset["swatch"] ?? "");
    }
  }

  setEditing(on: boolean): void {
    this.editing = on;
    this.render();
  }

  render(): void {
    const active = document.activeElement;
    const key = this.host.contains(active) ? active?.getAttribute("data-key") : null;
    this.host.replaceChildren(...(this.editing ? this.fields() : this.sentences()));
    if (key) this.host.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  }

  // ---- reading ----

  private sentences(): HTMLElement[] {
    const { rules, initial, n_registers } = this.doc;
    const onlyPc = hasOnePc(rules, initial?.[0] ?? 1);
    const list = h("ul", { class: "rule-sentences" });
    for (const rule of rules) {
      const item = h(
        "li",
        { attrs: { tabindex: "0" } },
        this.swatch(rule.id),
        h("span", { class: "boxes" }, ...rule.updates.map((u) => instructionBox(u, n_registers) as unknown as Node)),
        h("span", { text: describeRule(rule, onlyPc) }),
      );
      this.litWhileOver(item, () => rule.id);
      list.append(item);
    }
    const start = initial ? `Starts ${onlyPc ? "" : `at instruction ${initial[0]} `}with ${initial[1].join(", ")} in the registers.` : "";
    return [
      list,
      h("p", { class: "quiet", text: start }),
      h("div", { class: "buttons" }, button("Edit rules", () => this.setEditing(true)), this.undoButton()),
    ];
  }

  private undoButton(): HTMLButtonElement | null {
    if (!this.callbacks.canUndo()) return null;
    return button("Undo", () => this.callbacks.onUndo(), { class: "plain" });
  }

  private swatchClass(id: string): string {
    const slot = this.slots.get(id);
    return `swatch ${slot === undefined ? "rule-unused" : slot < 0 ? "rule-other" : `rule-${slot}`}`;
  }

  private swatch(id: string): HTMLElement {
    const swatch = h("span", { class: this.swatchClass(id), tip: id, title: "Rule name" });
    swatch.dataset["swatch"] = id;
    return swatch;
  }

  private litWhileOver(element: HTMLElement, id: () => string): void {
    element.addEventListener("mouseenter", () => this.callbacks.onHoverRule(id()));
    element.addEventListener("mouseleave", () => this.callbacks.onHoverRule(null));
    element.addEventListener("focusin", () => this.callbacks.onHoverRule(id()));
    element.addEventListener("focusout", () => this.callbacks.onHoverRule(null));
  }

  // ---- editing ----

  private fields(): HTMLElement[] {
    const { doc } = this;
    const start = h(
      "div",
      { class: "field-grid" },
      this.labeled("Registers", "How many registers the machine has.",
        this.field("registers", String(doc.n_registers), 3, (text) => {
          const count = Number(text);
          if (!Number.isInteger(count) || count < 1 || count > 12) {
            throw new Error("Between 1 and 12 registers.");
          }
          doc.n_registers = count;
          doc.initial = [doc.initial?.[0] ?? 1, resize(doc.initial?.[1] ?? [], count)];
        })),
      this.labeled("Start at", "The instruction the machine begins with.",
        this.field("start-pc", String(doc.initial?.[0] ?? 1), 3, (text) => {
          doc.initial = [parsePc(text), resize(doc.initial?.[1] ?? [], doc.n_registers)];
        })),
      this.labeled("Starting values", "What each register holds at the start, separated by commas.",
        this.field("start-values", (doc.initial?.[1] ?? []).join(", "), 9, (text) => {
          const values = parseCounts(text, 0, "Starting values");
          doc.initial = [doc.initial?.[0] ?? 1, resize(values, doc.n_registers)];
        })),
      this.labeled("Stop at", "Instructions where a path ends. Leave it empty if there are none.",
        this.field("halt", doc.halt_pcs.join(", "), 6, (text) => {
          doc.halt_pcs = parseCounts(text, 1, "Instruction numbers");
        })),
    );
    const list = h("ol", { class: "rule-cards" });
    doc.rules.forEach((rule, i) => list.append(this.card(rule, i)));
    const orphaned = this.problems.filter((p) => !doc.rules.some((r) => p.includes(`'${r.id}'`)));
    return [
      start,
      list,
      ...orphaned.map((text) => h("p", { class: "problem", text, attrs: { role: "alert" } })),
      h("div", { class: "buttons" },
        button("Add a rule", () => this.addRule()),
        this.undoButton(),
        button("Done", () => this.setEditing(false), { class: "plain" }),
      ),
      h("p", { class: "quiet", text: "Conditions look like r1>0 & r2%2==1 and changes like r1-=1, r2+=2. A rule with no condition always applies." }),
    ];
  }

  private card(rule: RuleJson, i: number): HTMLElement {
    const word = (text: string) => h("span", { class: "word", text });
    const item = h(
      "li",
      { class: "rule-card" },
      h("div", {},
        this.swatch(rule.id),
        this.field(`${i}.id`, rule.id, 5, (text) => {
          const id = text.trim();
          if (!id) throw new Error("A rule needs a name.");
          if (this.doc.rules.some((r) => r !== rule && r.id === id)) {
            throw new Error(`Another rule is already called ${id}.`);
          }
          rule.id = id;
        }, `Name of rule ${i + 1}`),
        word("at"),
        this.field(`${i}.from`, String(rule.pc_from), 2, (text) => { rule.pc_from = parsePc(text); }, `Rule ${rule.id}, at instruction`),
        word("go to"),
        this.field(`${i}.to`, String(rule.pc_to), 2, (text) => { rule.pc_to = parsePc(text); }, `Rule ${rule.id}, go to instruction`),
        button("Remove", () => {
          this.doc.rules.splice(i, 1);
          this.drafts.clear();
          this.callbacks.onHoverRule(null);
          this.commit();
        }, { class: "plain remove", attrs: { "aria-label": `Remove rule ${rule.id}` } }),
      ),
      h("div", {},
        word("if"),
        this.field(`${i}.guard`, formatGuard(rule.guard), 10, (text) => { rule.guard = parseGuard(text); }, `Rule ${rule.id}, condition`, "always"),
        word("do"),
        this.field(`${i}.updates`, formatUpdates(rule.updates), 10, (text) => { rule.updates = parseUpdates(text); }, `Rule ${rule.id}, changes`, "nothing"),
      ),
    );
    const drafted = [...this.drafts].filter(([key]) => key.startsWith(`${i}.`)).map(([, d]) => d.error);
    const reported = this.problems.filter((p) => p.includes(`'${rule.id}'`)).map(readable);
    for (const text of [...drafted, ...reported]) {
      item.append(h("p", { class: "problem", text, attrs: { role: "alert" } }));
    }
    this.litWhileOver(item, () => rule.id);
    return item;
  }

  private field(
    key: string,
    value: string,
    size: number,
    apply: (text: string) => void,
    label = "",
    placeholder = "",
  ): HTMLInputElement {
    const draft = this.drafts.get(key);
    const input = h("input", { attrs: { type: "text", "data-key": key, autocomplete: "off", spellcheck: "false" } });
    input.size = size;
    input.value = draft?.text ?? value;
    input.placeholder = placeholder;
    if (label) input.setAttribute("aria-label", label);
    if (draft) input.setAttribute("aria-invalid", "true");
    input.addEventListener("change", () => {
      try {
        apply(input.value);
        this.drafts.delete(key);
        this.commit();
      } catch (error) {
        // Keep what was typed next to the reason, so it can be corrected.
        this.drafts.set(key, { text: input.value, error: (error as Error).message });
        this.renderSoon();
      }
    });
    return input;
  }

  private labeled(text: string, tip: string, input: HTMLInputElement): HTMLLabelElement {
    const error = this.drafts.get(input.dataset["key"] ?? "")?.error;
    return h("label", {}, h("span", { text, tip }), input, error && h("span", { class: "problem", text: error }));
  }

  private addRule(): void {
    const used = new Set(this.doc.rules.map((rule) => rule.id));
    let n = this.doc.rules.length + 1;
    while (used.has(`r${n}`)) n += 1;
    const pc = this.doc.initial?.[0] ?? 1;
    this.doc.rules.push({ id: `r${n}`, pc_from: pc, guard: [], updates: [], pc_to: pc });
    this.commit();
    const key = `${this.doc.rules.length - 1}.guard`;
    window.setTimeout(() => this.host.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus(), 0);
  }

  private commit(): void {
    this.callbacks.onChange();
    this.renderSoon();
  }

  /** Wait for the browser to finish moving focus, so Tab keeps working. */
  private renderSoon(): void {
    if (this.queued) return;
    this.queued = true;
    window.setTimeout(() => {
      this.queued = false;
      this.render();
    }, 0);
  }
}

/** Engine messages name fields the way the file format does. */
function readable(problem: string): string {
  return problem
    .replace(/^rule '.*?': /, "")
    .replace("pc_from", "at")
    .replace("pc_to", "go to")
    .replace(/^./, (c) => c.toUpperCase());
}

function resize(values: number[], length: number): number[] {
  return Array.from({ length }, (_, i) => values[i] ?? 0);
}
