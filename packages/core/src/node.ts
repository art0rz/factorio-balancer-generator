/** Node-only additions: running layout jobs in worker threads. */
import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { createWorkerRunner, type LayoutRunner } from './runner.ts';

export function createNodeRunner(concurrency = Math.max(1, availableParallelism() - 1)): LayoutRunner {
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  const url = new URL(`./node-worker.${extension}`, import.meta.url);
  return createWorkerRunner(() => {
    const worker = new Worker(url);
    return {
      send: (job) => worker.postMessage(job),
      onResult: (listener) => worker.on('message', listener),
      onError: (listener) => {
        worker.on('error', listener);
        worker.on('exit', (code) => listener(new Error(`The layout worker stopped with code ${code}`)));
      },
      terminate: () => void worker.terminate(),
    };
  }, concurrency);
}
