import { expect, test } from 'vitest';
import type { LayoutJob, LayoutJobResult } from '../src/layout/job.ts';
import { createWorkerRunner } from '../src/runner.ts';

const job = {} as LayoutJob;

function fakeWorkers() {
  const workers: { finish: (result: LayoutJobResult) => void; fail: (error: Error) => void; jobs: number; terminated: boolean }[] = [];
  const runner = createWorkerRunner(() => {
    const worker = { finish: (_: LayoutJobResult) => {}, fail: (_: Error) => {}, jobs: 0, terminated: false };
    workers.push(worker);
    return {
      send: () => void worker.jobs++,
      onResult: (listener) => (worker.finish = listener),
      onError: (listener) => (worker.fail = listener),
      terminate: () => (worker.terminated = true),
    };
  }, 2);
  return { runner, workers };
}

test('reuses a worker once it is done', async () => {
  const { runner, workers } = fakeWorkers();
  for (let i = 0; i < 2; i++) {
    const result = runner.run(job, new AbortController().signal);
    workers[0].finish({ status: 'impossible' });
    expect(await result).toEqual({ status: 'impossible' });
  }
  expect(workers).toHaveLength(1);
});

test('never reuses a cancelled worker, even if its result arrives late', async () => {
  const { runner, workers } = fakeWorkers();
  const controller = new AbortController();
  const cancelled = runner.run(job, controller.signal);
  controller.abort(new Error('cancelled'));
  await expect(cancelled).rejects.toThrow('cancelled');
  expect(workers[0].terminated).toBe(true);
  workers[0].finish({ status: 'timeout' });

  void runner.run(job, new AbortController().signal);
  expect(workers[0].jobs).toBe(1);
  expect(workers[1].jobs).toBe(1);
});

test('reports a crashed worker', async () => {
  const { runner, workers } = fakeWorkers();
  const result = runner.run(job, new AbortController().signal);
  workers[0].fail(new Error('crashed'));
  await expect(result).rejects.toThrow('crashed');
});
