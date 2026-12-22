/** What the address bar means.
 *
 * Every catalog machine has a page of its own (`fibonacci/`), which gives a
 * shared link its own preview. A number after the hash is the machine's
 * slider (`fibonacci/#30`). Anything edited carries the whole machine and
 * its settings in the hash, compressed, so the link reproduces it exactly.
 * `mrm.weblink` writes the same compressed form from Python. `?view=registers`
 * opens a machine on another view than its own.
 */

import type { AppState, MachineDoc, RunParams, View } from "./types.js";

export const DEFAULT_PARAMS: RunParams = {
  mode: "states",
  max_steps: 60,
  max_states: 20000,
  max_frontier: 10000,
  analyze: true,
};

export type Address =
  | { kind: "none" }
  | { kind: "machine"; id: string; knob: number | null }
  | { kind: "state"; state: AppState }
  | { kind: "damaged" };

async function pipe(bytes: Uint8Array, stream: ReadableWritablePair<Uint8Array, Uint8Array>) {
  const piped = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array {
  const plain = text.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(plain + "=".repeat((4 - (plain.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

export async function encodeState(state: AppState): Promise<string> {
  const raw = new TextEncoder().encode(JSON.stringify(state));
  return toBase64Url(await pipe(raw, new CompressionStream("deflate-raw")));
}

/** The state a hash describes, or null if it is cut short or not ours. */
export async function decodeState(text: string): Promise<AppState | null> {
  try {
    const raw = await pipe(fromBase64Url(text), new DecompressionStream("deflate-raw"));
    return checkedState(JSON.parse(new TextDecoder().decode(raw)));
  } catch {
    return null;
  }
}

function checkedState(value: unknown): AppState | null {
  const state = value as Partial<AppState> | null;
  if (!isMachineDoc(state?.doc)) return null;
  const given = (state.params ?? {}) as Partial<RunParams>;
  const count = (n: unknown, fallback: number) =>
    typeof n === "number" && Number.isInteger(n) && n > 0 ? n : fallback;
  return {
    doc: state.doc,
    params: {
      mode: given.mode === "tree" ? "tree" : "states",
      max_steps: count(given.max_steps, DEFAULT_PARAMS.max_steps),
      max_states: count(given.max_states, DEFAULT_PARAMS.max_states),
      max_frontier: count(given.max_frontier, DEFAULT_PARAMS.max_frontier),
      analyze: true,
    },
    preset: typeof state.preset === "string" ? state.preset : null,
  };
}

export function isMachineDoc(value: unknown): value is MachineDoc {
  const doc = value as Partial<MachineDoc> | null;
  return doc?.schema === "mrm/machine/1" && Array.isArray(doc.rules);
}

/** The view an address asks for, if it asks for one. */
export function readView(href: string): View | null {
  const view = new URL(href).searchParams.get("view");
  return view === "graph" || view === "registers" || view === "table" ? view : null;
}

/** Read an address, given the site's root and the machines it has pages for. */
export async function readAddress(
  href: string,
  root: string,
  machines: ReadonlySet<string>,
): Promise<Address> {
  const url = new URL(href);
  const path = decodeURIComponent(url.pathname.slice(new URL(root).pathname.length));
  const page = path.replace(/\/(index\.html)?$/, "");
  const hash = url.hash.slice(1);
  const onPage = machines.has(page) ? page : null;
  if (!hash) return onPage ? { kind: "machine", id: onPage, knob: null } : { kind: "none" };
  if (onPage && /^\d{1,6}$/.test(hash)) return { kind: "machine", id: onPage, knob: Number(hash) };
  if (machines.has(hash)) return { kind: "machine", id: hash, knob: null };
  const state = await decodeState(hash);
  return state ? { kind: "state", state } : { kind: "damaged" };
}

export function machineAddress(root: string, id: string, knob: number | null): string {
  return new URL(`${id}/${knob === null ? "" : `#${knob}`}`, root).toString();
}

export async function stateAddress(root: string, state: AppState): Promise<string> {
  return new URL(`#${await encodeState(state)}`, root).toString();
}
