/** "How it works": five captions over the live graph.
 *
 * The third step is the point of the whole site. Every choice from 6 is drawn
 * as a tree, then equal boxes slide on top of each other and six are left.
 */

import { button, h } from "./dom.js";

export interface StoryStage {
  /** Draw every path from `k` separately, or the merged states. */
  show(k: number, merged: boolean, morph: boolean): Promise<void>;
  setStep(step: number | null): void;
}

interface Chapter {
  text: string;
  enter(stage: StoryStage, forward: boolean): Promise<void>;
}

const CHAPTERS: Chapter[] = [
  {
    text: "A register holds a number. This machine has one register, starting at 6, and two rules: take 1 away, or take 2 away. It stops at 1 or 2.",
    async enter(stage) {
      await stage.show(6, false, false);
      stage.setStep(0);
    },
  },
  {
    text: "An ordinary machine follows one rule at a time. A multiway machine follows every rule that applies, so each choice becomes a branch. From 6 there are 8 different ways down.",
    async enter(stage, forward) {
      await stage.show(6, false, !forward);
      stage.setStep(null);
    },
  },
  {
    text: "Many of those boxes hold the same number. Slide equal ones together and 15 boxes become 6 states. All 8 paths are still there, sharing the states they have in common.",
    enter: (stage) => stage.show(6, true, true),
  },
  {
    text: "Start at 20 instead and the tree would need 13,529 boxes. Merged, it needs 20 states, and 6,765 paths run through them.",
    enter: (stage) => stage.show(20, true, false),
  },
  {
    text: "Click any state to see every way of reaching it. Then pick another machine from the list, or edit the rules and watch the graph change.",
    enter: (stage) => stage.show(20, true, false),
  },
];

export class Story {
  private at = 0;
  private card: HTMLElement | null = null;
  private returnFocus: Element | null = null;

  constructor(
    private host: HTMLElement,
    private stage: StoryStage,
    /** Put back whatever was open before the story. */
    private restore: () => void,
    private onEnd: () => void,
  ) {}

  get running(): boolean {
    return this.card !== null;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.returnFocus = document.activeElement;
    this.card = h("section", { class: "story", attrs: { "aria-label": "How it works" } });
    this.host.append(this.card);
    await this.go(0, true);
  }

  /** Close the story. `quietly` leaves whatever is on screen alone. */
  end(quietly = false): void {
    if (!this.card) return;
    this.card.remove();
    this.card = null;
    if (this.returnFocus instanceof HTMLElement) this.returnFocus.focus({ preventScroll: true });
    this.onEnd();
    if (!quietly) this.restore();
  }

  step(delta: number): void {
    const next = this.at + delta;
    if (next >= CHAPTERS.length) this.end();
    else if (next >= 0) void this.go(next, delta > 0);
  }

  private async go(index: number, forward: boolean): Promise<void> {
    const chapter = CHAPTERS[index];
    if (!chapter || !this.card) return;
    this.at = index;
    const last = index === CHAPTERS.length - 1;
    const next = button(last ? "Done" : "Next", () => this.step(1), { class: "primary" });
    this.card.replaceChildren(
      h("p", { text: chapter.text, attrs: { "aria-live": "polite" } }),
      h("div", { class: "buttons" },
        h("span", { class: "quiet", text: `${index + 1} of ${CHAPTERS.length}` }),
        button("Close", () => this.end(), { class: "plain" }),
        index > 0 && button("Back", () => this.step(-1)),
        next,
      ),
    );
    next.focus({ preventScroll: true });
    await chapter.enter(this.stage, forward);
  }
}
