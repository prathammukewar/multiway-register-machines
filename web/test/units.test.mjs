/** Checks on the page's own logic, run on the compiled modules with Node. */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

import { decodeState, encodeState, machineAddress, readAddress, readView } from "../js/address.js";
import { describeAction, describeRule } from "../js/describe.js";
import { formatGuard, formatUpdates, parseGuard, parseUpdates } from "../js/editor.js";

const ROOT = "https://example.org/site/";
const MACHINES = new Set(["fibonacci", "grid_paths"]);
const DOC = {
  schema: "mrm/machine/1",
  n_registers: 1,
  rules: [{ id: "a", pc_from: 1, guard: [], updates: [], pc_to: 1 }],
  halt_pcs: [],
  initial: [1, [3]],
};
const PARAMS = { mode: "tree", max_steps: 9, max_states: 50, max_frontier: 40, analyze: true };

test("addresses name a machine, its slider, or a whole state", async () => {
  const read = (path) => readAddress(ROOT + path, ROOT, MACHINES);
  assert.deepEqual(await read(""), { kind: "none" });
  assert.deepEqual(await read("fibonacci/"), { kind: "machine", id: "fibonacci", knob: null });
  assert.deepEqual(await read("fibonacci/index.html"), { kind: "machine", id: "fibonacci", knob: null });
  assert.deepEqual(await read("fibonacci/?embed#30"), { kind: "machine", id: "fibonacci", knob: 30 });
  // Links shared before machines had pages of their own.
  assert.deepEqual(await read("#grid_paths"), { kind: "machine", id: "grid_paths", knob: null });
  assert.equal(machineAddress(ROOT, "fibonacci", 30), `${ROOT}fibonacci/#30`);
  assert.equal(readView(`${ROOT}fibonacci/?view=registers&embed#30`), "registers");
  assert.equal(readView(`${ROOT}fibonacci/?view=nonsense`), null);

  const state = { doc: DOC, params: PARAMS, preset: null };
  const token = await encodeState(state);
  assert.deepEqual(await read(`#${token}`), { kind: "state", state });
});

test("a link that was cut short is reported, not ignored", async () => {
  const token = await encodeState({ doc: DOC, params: PARAMS, preset: null });
  for (const bad of [token.slice(0, -12), "no_such_machine", "%%%", "e30"]) {
    assert.deepEqual(await readAddress(`${ROOT}#${bad}`, ROOT, MACHINES), { kind: "damaged" });
  }
});

test("links written by the Python package open in the page", async () => {
  const python = process.env.PYTHON ?? "python3";
  const link = execFileSync(python, ["-m", "mrm.cli", "link", "collatz", "--max-steps", "17"], {
    encoding: "utf8",
  }).trim();
  const state = await decodeState(link.split("#")[1]);
  assert.equal(state.preset, "collatz");
  assert.equal(state.params.max_steps, 17);
  assert.equal(state.doc.rules.length, 14);
});

test("odd settings in a link fall back to sensible ones", async () => {
  const token = await encodeState({ doc: DOC, params: { mode: "x", max_steps: -4 }, preset: 7 });
  const state = await decodeState(token);
  assert.deepEqual(state.params, {
    mode: "states", max_steps: 60, max_states: 20000, max_frontier: 10000, analyze: true,
  });
  assert.equal(state.preset, null);
});

test("conditions and changes survive the trip through text", () => {
  const guard = [
    { reg: 1, op: ">", value: 0 },
    { reg: 2, op: "%==", value: 1, modulus: 2 },
    { reg: 3, op: "==", value: 4 },
  ];
  assert.deepEqual(parseGuard(formatGuard(guard)), guard);
  const updates = [{ reg: 1, delta: -1 }, { reg: 2, delta: 12 }];
  assert.deepEqual(parseUpdates(formatUpdates(updates)), updates);
  assert.deepEqual(parseGuard("  "), []);
});

test("the spellings people try first are understood", () => {
  assert.deepEqual(parseGuard("r1 >= 1 and r2 = 0"), [
    { reg: 1, op: ">=", value: 1 },
    { reg: 2, op: "==", value: 0 },
  ]);
  assert.deepEqual(parseGuard("R1<=3 && r2 mod 3 = 2"), [
    { reg: 1, op: "<", value: 4 },
    { reg: 2, op: "%==", value: 2, modulus: 3 },
  ]);
  assert.deepEqual(parseUpdates("r1--, r2 += 3 and r3++"), [
    { reg: 1, delta: -1 },
    { reg: 2, delta: 3 },
    { reg: 3, delta: 1 },
  ]);
  assert.throws(() => parseGuard("r1 != 0"), /is not a condition/);
  assert.throws(() => parseUpdates("r1 = 0"), /is not a change/);
});

test("rules read as sentences", () => {
  const rule = (guard, updates, from = 1, to = 1) => ({
    id: "x", pc_from: from, pc_to: to, guard: parseGuard(guard), updates: parseUpdates(updates),
  });
  assert.equal(describeRule(rule("r1>=3", "r1-=1"), true), "If r1 is at least 3, take 1 from r1");
  assert.equal(describeAction(rule("r1>=3", "r1-=1"), true), "take 1 from r1");
  assert.equal(
    describeRule(rule("r1==0 & r2%2==1", "", 8, 4)),
    "At instruction 8, if r1 is empty and r2 is odd, go to 4",
  );
  assert.equal(describeRule(rule("", "r1+=1, r2-=2")), "At instruction 1, add 1 to r1, take 2 from r2 and stay at 1");
  assert.equal(describeRule(rule("", ""), true), "Change nothing");
});
