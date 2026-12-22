/** Shared document and protocol types. Machine documents follow
 * docs/machine.schema.json; run payloads come from `mrm.web`, where every
 * count arrives as text because path counts outgrow JavaScript numbers. */

export interface ConditionJson {
  reg: number;
  op: ">" | ">=" | "==" | "<" | "%==";
  value: number;
  modulus?: number;
}

export interface UpdateJson {
  reg: number;
  delta: number;
}

export interface RuleJson {
  id: string;
  pc_from: number;
  guard: ConditionJson[];
  updates: UpdateJson[];
  pc_to: number;
}

export interface MachineDoc {
  schema: "mrm/machine/1";
  name?: string;
  description?: string;
  n_registers: number;
  rules: RuleJson[];
  halt_pcs: number[];
  instructions?: unknown;
  initial?: [number, number[]];
}

export interface RunParams {
  mode: "states" | "tree";
  max_steps: number;
  max_states: number;
  max_frontier: number;
  analyze: boolean;
}

export type EndKind = "halt" | "stuck" | "cutoff";

export interface EvolutionJson {
  machine: MachineDoc;
  parameters: { mode: "states" | "tree"; max_steps: number };
  nodes: [number, number, number[]][];
  edges: [number, number, string][];
  layers: number[][];
  terminals: Record<string, EndKind>;
  path_counts: Record<string, string>;
  growth_series: number[];
  truncated: boolean;
  truncation_reason: "max_steps" | "max_states" | "max_frontier" | null;
}

export interface Headline {
  lead: string;
  tail: string;
  note: string;
}

/** One row per step: shares of paths at each instruction, then for each
 * register the shares in which it is at least 1, 2, 3 and so on. */
export type ProfileRow = [number[], number[][]];

export interface SamplePath {
  number: string | null;
  edges: number[];
}

export interface RunOk {
  ok: true;
  evolution: EvolutionJson;
  layout: Record<string, [number, number]>;
  headline: Headline;
  /** Paths from the start to each state, ready to print. */
  paths: Record<string, string>;
  /** Paths the picture holds once each step is drawn, ready to print. */
  routes: string[];
  samples: { of: string | null; paths: SamplePath[] };
  profile: { rows: ProfileRow[]; clipped_at: number | null };
  odds?: { label: string; share: string; exact: string | null }[];
  expected_steps?: { value: string; exact: string | null };
  stopping_times?: number[];
  complexity?: string;
  /** Average factor by which paths multiply per step, for runs cut by depth. */
  growth?: string | null;
  /** Paths after 0, 1, 2 and so on steps, in full. */
  path_sequence?: string[];
  rule_plot?: string;
  circle_plot?: string;
}

export interface Problems {
  ok: false;
  problems: string[];
}

export type RunResult = RunOk | Problems;

export type View = "graph" | "registers" | "table";

export interface Knob {
  label: string;
  low: number;
  high: number;
  register: number | null;
}

export interface CatalogEntry {
  id: string;
  group: string;
  name: string;
  description: string;
  try_next: string;
  max_steps: number;
  view: View;
  knob: Knob | null;
}

export interface Catalog {
  wheel: string;
  groups: { id: string; title: string }[];
  machines: CatalogEntry[];
}

export interface AppState {
  doc: MachineDoc;
  params: RunParams;
  /** The catalog machine this one started from, if any. */
  preset: string | null;
}

export type WorkerRequest =
  | { type: "init"; wheelUrl: string }
  | { type: "call"; id: number; name: string; args: string };

export type WorkerResponse =
  | { type: "stage"; stage: "loading-pyodide" | "loading-engine" | "ready" }
  | { type: "result"; id: number; payload: string }
  | { type: "error"; id: number | null; message: string };
