/** Client side of the engine worker: promise-based calls, a stage callback,
 * and cancellation by replacing the worker. */

import type { Problems, RunParams, RunResult, WorkerResponse } from "./types.js";

export type EngineStage = "loading-pyodide" | "loading-engine" | "ready" | "working" | "failed";

interface Pending {
  resolve(payload: string): void;
  reject(error: Error): void;
}

export class CancelledError extends Error {}

export class EngineClient {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private ready = false;
  private waiters: Pending[] = [];

  constructor(
    private wheelUrl: string,
    private onStage: (stage: EngineStage, detail?: string) => void,
  ) {}

  /** True once the Python runtime and the package have loaded. */
  get isReady(): boolean {
    return this.ready;
  }

  start(): void {
    this.ready = false;
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const message = event.data;
      if (message.type === "stage") {
        this.onStage(message.stage);
        if (message.stage === "ready") {
          this.ready = true;
          for (const waiter of this.waiters.splice(0)) waiter.resolve("");
        }
        return;
      }
      if (message.id === null) {
        if (message.type === "error") this.fail(message.message);
        return;
      }
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.type === "result") pending?.resolve(message.payload);
      else pending?.reject(new Error(message.message));
    };
    worker.onerror = (event) => this.fail(event.message);
    worker.postMessage({ type: "init", wheelUrl: this.wheelUrl });
  }

  private fail(detail: string): void {
    this.onStage("failed", detail);
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error(detail));
  }

  /** Stop whatever is running and bring up a fresh engine. */
  cancel(): void {
    this.worker?.terminate();
    for (const pending of this.pending.values()) pending.reject(new CancelledError("cancelled"));
    this.pending.clear();
    this.start();
  }

  private whenReady(): Promise<unknown> {
    if (this.ready) return Promise.resolve();
    return new Promise<string>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async call<T extends { ok: true }>(name: string, args: object): Promise<T | Problems> {
    await this.whenReady();
    const id = this.nextId++;
    const payload = await new Promise<string>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker?.postMessage({ type: "call", id, name, args: JSON.stringify(args) });
    });
    return JSON.parse(payload) as T | Problems;
  }

  async run(doc: string, params: RunParams): Promise<RunResult> {
    await this.whenReady();
    this.onStage("working");
    try {
      return await this.call("run", { doc, params });
    } finally {
      if (this.ready) this.onStage("ready");
    }
  }
}
