import { parentPort } from 'node:worker_threads';
import { runLayoutJob, type LayoutJob } from './layout/job.ts';

// A failed job rejects here, which ends the worker and reaches the pool as an error event.
parentPort!.on('message', async (job: LayoutJob) => parentPort!.postMessage(await runLayoutJob(job)));
