/** The registers view, which is the article's probability plot kept live.
 *
 * One row per step. A dot shows the share of paths at an instruction, and
 * square n of a register shows the share of paths in which that register is
 * at least n. For a machine with a single path every mark is solid and the
 * picture is simply each register's value over time.
 */

import { h } from "./dom.js";
import type { ProfileRow } from "./types.js";

const CELL = 13;
const HEAD = 40;
const LEFT = 48;
const BETWEEN = 28;

interface Block {
  x: number;
  width: number;
  title: string;
  at: (row: ProfileRow) => number[];
}

export class RegistersView {
  private rows: ProfileRow[] = [];
  private blocks: Block[] = [];
  private step = 0;
  private hovered = -1;
  private canvas = h("canvas", { attrs: { role: "img" } });
  private note = h("p", { class: "view-note" });

  constructor(
    private host: HTMLElement,
    private onStep: (step: number) => void,
    private onHover: (title: string | null, lines: string[], x: number, y: number) => void,
  ) {
    host.append(this.canvas, this.note);
    this.canvas.addEventListener("mousemove", (event) => this.hover(event));
    this.canvas.addEventListener("mouseleave", () => {
      this.hovered = -1;
      this.onHover(null, [], 0, 0);
      this.paint();
    });
    this.canvas.addEventListener("click", (event) => {
      const row = this.rowAt(event);
      if (row >= 0) this.onStep(row);
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => this.paint());
  }

  show(rows: ProfileRow[], clippedAt: number | null, singlePath: boolean, steps: number): void {
    this.rows = rows;
    const registers = rows[0]?.[1].length ?? 0;
    const widest = (pick: (row: ProfileRow) => number[]) =>
      Math.max(1, ...rows.map((row) => pick(row).length));
    this.blocks = [];
    let x = LEFT;
    const add = (title: string, at: Block["at"]) => {
      const width = widest(at);
      this.blocks.push({ x, width, title, at });
      x += width * CELL + BETWEEN;
    };
    add("instruction", (row) => row[0]);
    for (let j = 0; j < registers; j += 1) add(`r${j + 1}`, (row) => row[1][j] ?? []);
    this.step = rows.length - 1;
    const reading = singlePath
      ? "Each row is one step. The dot is the instruction the machine is at, and each bar is as long as the value in that register."
      : "Each row is one step. Darker marks mean more of the paths: a dot for where they are, and square n for how many have at least n in that register.";
    const limits = [
      clippedAt ? `Values above ${clippedAt} are cut off.` : "",
      rows.length <= steps ? `Only the first ${rows.length} steps are drawn.` : "",
    ];
    this.note.textContent = [reading, ...limits].filter(Boolean).join(" ");
    this.canvas.setAttribute(
      "aria-label",
      `${reading} The table view lists the same states as text.`,
    );
    this.host.scrollTop = 0;
    this.paint();
  }

  setStep(step: number, follow = false): void {
    this.step = step;
    if (follow) {
      const y = HEAD + step * CELL;
      const { scrollTop, clientHeight } = this.host;
      if (y + 2 * CELL > scrollTop + clientHeight) this.host.scrollTop = y + 2 * CELL - clientHeight;
      else if (y - HEAD < scrollTop) this.host.scrollTop = y - HEAD;
    }
    this.paint();
  }

  paint(): void {
    const last = this.blocks[this.blocks.length - 1];
    const context = this.canvas.getContext("2d");
    if (!last || !context) return;
    const width = last.x + last.width * CELL + 16;
    const height = HEAD + this.rows.length * CELL + 8;
    const ratio = window.devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(width * ratio)) this.canvas.width = Math.round(width * ratio);
    if (this.canvas.height !== Math.round(height * ratio)) {
      this.canvas.height = Math.round(height * ratio);
    }
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    const styles = getComputedStyle(this.host);
    const color = (name: string) => styles.getPropertyValue(name).trim();
    const [ink, muted, raised] = [color("--text"), color("--muted"), color("--raised")];
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    for (const { x, width: cells, title } of this.blocks) {
      context.textAlign = "left";
      context.fillStyle = ink;
      context.font = "13px MRM Sans, system-ui, sans-serif";
      context.fillText(title, x, 14);
      context.textAlign = "center";
      context.fillStyle = muted;
      context.font = "10px MRM Mono, Menlo, monospace";
      for (let n = 1; n <= cells; n += 1) {
        if (n === 1 || n === cells || (n % 5 === 0 && cells - n > 1)) {
          context.fillText(String(n), x + (n - 0.5) * CELL, 32);
        }
      }
    }
    const every = this.rows.length <= 40 ? 1 : this.rows.length <= 120 ? 5 : 20;
    context.textAlign = "right";
    this.rows.forEach((row, step) => {
      const y = HEAD + step * CELL;
      if (step === this.hovered || (step === this.step && step < this.rows.length - 1)) {
        context.globalAlpha = 1;
        context.fillStyle = raised;
        context.fillRect(0, y, width, CELL);
      }
      if (step > this.step) return;
      if (step % every === 0 || step === this.hovered) {
        context.globalAlpha = 1;
        context.fillStyle = muted;
        context.fillText(String(step), LEFT - 14, y + CELL - 3);
      }
      context.fillStyle = ink;
      this.blocks.forEach(({ x, at }, block) => {
        at(row).forEach((share, i) => {
          if (!share) return;
          context.globalAlpha = Math.max(share, 0.05);
          if (block === 0) {
            context.beginPath();
            context.arc(x + (i + 0.5) * CELL, y + CELL / 2, CELL * 0.36, 0, Math.PI * 2);
            context.fill();
          } else {
            context.fillRect(x + i * CELL + 0.5, y + 0.5, CELL - 1, CELL - 1);
          }
        });
      });
    });
    context.globalAlpha = 1;
  }

  private rowAt(event: MouseEvent): number {
    const y = event.clientY - this.canvas.getBoundingClientRect().top - HEAD;
    const row = Math.floor(y / CELL);
    return row >= 0 && row < this.rows.length ? row : -1;
  }

  private hover(event: MouseEvent): void {
    const step = this.rowAt(event);
    const row = this.rows[step];
    if (step !== this.hovered) {
      this.hovered = step;
      this.paint();
    }
    const x = event.clientX - this.canvas.getBoundingClientRect().left;
    const block = this.blocks.find((b) => x >= b.x && x < b.x + b.width * CELL);
    if (!row || !block) {
      this.onHover(null, [], 0, 0);
      return;
    }
    const n = Math.floor((x - block.x) / CELL) + 1;
    const share = block.at(row)[n - 1] ?? 0;
    const where = block.title === "instruction" ? `are at instruction ${n}` : `have ${n} or more in ${block.title}`;
    const text = share === 1 ? "All" : share === 0 ? "None" : `${(share * 100).toFixed(1)}%`;
    this.onHover(`Step ${step}`, [`${text} of the paths ${where}`], event.clientX, event.clientY);
  }
}
