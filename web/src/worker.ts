/** The engine worker: loads Pyodide, installs the mrm wheel, and passes calls
 * to one Python `Session`. All mathematics happens there; this file only
 * moves JSON strings around. */

import type { WorkerRequest, WorkerResponse } from "./types.js";

const PYODIDE_INDEX = "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/";

const ctx = self as unknown as {
  postMessage(message: WorkerResponse): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

const GLUE = `
import json

from mrm.web import Session

SESSION = Session()

def mrm_call(name, args_text):
    return json.dumps(SESSION.call(name, json.loads(args_text)))
`;

interface Pyodide {
  loadPackage(url: string): Promise<void>;
  runPython(code: string): unknown;
  globals: { get(name: string): (...args: unknown[]) => unknown };
}

let call: ((...args: unknown[]) => unknown) | null = null;

async function init(wheelUrl: string): Promise<void> {
  ctx.postMessage({ type: "stage", stage: "loading-pyodide" });
  const module = (await import(PYODIDE_INDEX + "pyodide.mjs")) as {
    loadPyodide(options: { indexURL: string }): Promise<Pyodide>;
  };
  const pyodide = await module.loadPyodide({ indexURL: PYODIDE_INDEX });
  ctx.postMessage({ type: "stage", stage: "loading-engine" });
  await pyodide.loadPackage(wheelUrl);
  pyodide.runPython(GLUE);
  call = pyodide.globals.get("mrm_call");
  ctx.postMessage({ type: "stage", stage: "ready" });
}

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const message = event.data;
  void (async () => {
    try {
      if (message.type === "init") {
        await init(message.wheelUrl);
      } else {
        if (!call) throw new Error("the engine is not ready yet");
        const payload = call(message.name, message.args) as string;
        ctx.postMessage({ type: "result", id: message.id, payload });
      }
    } catch (error) {
      ctx.postMessage({
        type: "error",
        id: message.type === "call" ? message.id : null,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })();
};
