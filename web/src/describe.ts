/** Plain-English readings of rules, conditions and endings. They feed the
 * rule list, hover cards and the selected-state card, so each one should read
 * as a sentence and not as syntax. */

import type { ConditionJson, EndKind, RuleJson, UpdateJson } from "./types.js";

export function describeCondition(condition: ConditionJson): string {
  const { reg, op, value, modulus } = condition;
  if (op === "%==") {
    if (modulus === 2) return `r${reg} is ${value === 0 ? "even" : "odd"}`;
    return `r${reg} leaves ${value} when divided by ${modulus ?? "?"}`;
  }
  if (op === "==") return value === 0 ? `r${reg} is empty` : `r${reg} is ${value}`;
  if (op === "<") return `r${reg} is below ${value}`;
  if (op === ">" && value === 0) return `r${reg} is not empty`;
  return `r${reg} is at least ${op === ">" ? value + 1 : value}`;
}

export function describeUpdate(update: UpdateJson): string {
  const amount = Math.abs(update.delta);
  return update.delta < 0 ? `take ${amount} from r${update.reg}` : `add ${amount} to r${update.reg}`;
}

function listed(parts: string[]): string {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Only what a rule changes: "take 1 from r1 and go to 3". */
export function describeAction(rule: RuleJson, onlyPc = false): string {
  const moves = rule.updates.map(describeUpdate);
  if (!onlyPc) {
    const target = rule.pc_to === rule.pc_from ? `stay at ${rule.pc_to}` : `go to ${rule.pc_to}`;
    moves.push(target);
  }
  return listed(moves) || "change nothing";
}

/** What a rule does, as one sentence. `onlyPc` drops the instruction numbers
 * when the machine has just one, since they would never change. */
export function describeRule(rule: RuleJson, onlyPc = false): string {
  const when = listed(rule.guard.map(describeCondition));
  const sentence = [
    onlyPc ? "" : `At instruction ${rule.pc_from}, `,
    when ? `if ${when}, ` : "",
    describeAction(rule, onlyPc),
  ].join("");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** Whether every rule starts and ends at the same instruction. */
export function hasOnePc(rules: RuleJson[], start: number): boolean {
  return rules.every((rule) => rule.pc_from === start && rule.pc_to === start);
}

export function describeEnd(kind: EndKind | undefined): string {
  switch (kind) {
    case "halt":
      return "The path ends here, past the last instruction";
    case "stuck":
      return "The path ends here, because no rule applies";
    case "cutoff":
      return "The path goes on, but the depth setting stops the drawing here";
    default:
      return "";
  }
}

export function registersText(registers: number[]): string {
  return registers.map((value, index) => `r${index + 1} = ${value}`).join(", ");
}

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}
