import { type LayoutJob, type LayoutJobResult, runLayoutJob } from './layout/job.ts';

/** Runs layout jobs, usually in workers because solving blocks its thread. */
export interface LayoutRunner {
  /** How many jobs may run at once. */
  readonly concurrency: number;
  /** Rejects with the signal's reason when aborted. */
  run(job: LayoutJob, signal: AbortSignal): Promise<LayoutJobResult>;
  dispose(): void;
}

/** Runs jobs on the current thread. It blocks, and cannot interrupt a running job. */
export function createInlineRunner(): LayoutRunner {
  return {
    concurrency: 1,
    async run(job, signal) {
      signal.throwIfAborted();
      return runLayoutJob(job);
    },
    dispose() {},
  };
}

/** The few worker features the pool needs, so Node and browser workers can both be used. */
export interface WorkerHandle {
  send(job: LayoutJob): void;
  onResult(listener: (result: LayoutJobResult) => void): void;
  onError(listener: (error: Error) => void): void;
  terminate(): void;
}

/** Runs each job in a worker. Aborting a job stops its worker; a new one starts when needed. */
export function createWorkerRunner(spawn: () => WorkerHandle, concurrency: number): LayoutRunner {
  interface Slot {
    worker: WorkerHandle;
    settle: { resolve: (result: LayoutJobResult) => void; reject: (error: unknown) => void } | null;
  }
  const idle: Slot[] = [];
  const all = new Set<Slot>();

  const start = (): Slot => {
    const slot: Slot = { worker: spawn(), settle: null };
    all.add(slot);
    slot.worker.onResult((result) => {
      // A stopped worker can still deliver a result that was already on its way.
      if (!all.has(slot)) return;
      const { settle } = slot;
      slot.settle = null;
      idle.push(slot);
      settle?.resolve(result);
    });
    slot.worker.onError((error) => stop(slot, error));
    return slot;
  };
  const stop = (slot: Slot, reason: unknown) => {
    if (!all.delete(slot)) return;
    if (idle.includes(slot)) idle.splice(idle.indexOf(slot), 1);
    slot.worker.terminate();
    slot.settle?.reject(reason);
    slot.settle = null;
  };

  return {
    concurrency,
    run(job, signal) {
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason);
        const slot = idle.pop() ?? start();
        const abort = () => stop(slot, signal.reason);
        const finish = () => signal.removeEventListener('abort', abort);
        slot.settle = {
          resolve(result) {
            finish();
            resolve(result);
          },
          reject(error) {
            finish();
            reject(error);
          },
        };
        signal.addEventListener('abort', abort, { once: true });
        slot.worker.send(job);
      });
    },
    dispose() {
      for (const slot of [...all]) stop(slot, new Error('The runner was disposed'));
    },
  };
}

/** Wraps a browser worker running the `web-worker` entry point. */
export function browserWorker(worker: Worker): WorkerHandle {
  return {
    send: (job) => worker.postMessage(job),
    onResult: (listener) => worker.addEventListener('message', (event: MessageEvent<LayoutJobResult>) => listener(event.data)),
    onError: (listener) => worker.addEventListener('error', (event) => listener(new Error(event.message || 'The layout worker failed'))),
    terminate: () => worker.terminate(),
  };
}
