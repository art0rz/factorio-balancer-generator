/** Worker entry point for browsers. Use with `browserWorker` and `createWorkerRunner`. */
import { type LayoutJob, runLayoutJob } from './layout/job.ts';

self.addEventListener('message', async (event: MessageEvent<LayoutJob>) => {
  try {
    self.postMessage(await runLayoutJob(event.data));
  } catch (error) {
    // Rethrow outside the promise, so the page's worker gets an error event.
    setTimeout(() => {
      throw error;
    });
  }
});
