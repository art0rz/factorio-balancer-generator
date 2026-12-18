import { describe, expect, test } from 'vitest';
import { CATALOG } from '../src/catalog.generated.ts';
import type { LayoutJobResult, SolveJob } from '../src/layout/job.ts';
import type { Entity, Layout } from '../src/layout/layout.ts';
import { isBetter } from '../src/minimize.ts';
import type { LayoutRunner } from '../src/runner.ts';
import { type SearchOptions, searchLayout } from '../src/search.ts';

const plan = CATALOG[0];
const IMPOSSIBLE: LayoutJobResult = { status: 'impossible' };
const TIMEOUT: LayoutJobResult = { status: 'timeout' };
const layoutOf = (width: number, length: number): Layout => ({
  width,
  length,
  tunnelGap: 4,
  inputColumns: [],
  outputColumns: [],
  entities: [],
});
const ofArea = (area: number) => layoutOf(area, 1);
const found = (width: number, length: number): LayoutJobResult => ({ status: 'found', layout: layoutOf(width, length), splitters: 1 });

/** Answers jobs without solving anything. Answering with null leaves a job running until it is cancelled. */
function fakeSolver(answer: (job: SolveJob, index: number) => LayoutJobResult | null, concurrency = 1) {
  const jobs: SolveJob[] = [];
  const cancelled: SolveJob[] = [];
  const runner: LayoutRunner = {
    concurrency,
    async run(job, signal) {
      if (job.kind !== 'solve') throw new Error('The search only solves');
      // Without this, a search that keeps trying the same shapes would never end.
      if (jobs.length === 2_000) throw new Error('Too many tries');
      const result = answer(job, jobs.push(job) - 1);
      if (result) return result;
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          cancelled.push(job);
          reject(signal.reason);
        });
      });
    },
    dispose() {},
  };
  return { runner, jobs, cancelled };
}

/** Runs a search that keeps the smallest layout, as `generateBalancer` does. */
async function search(runner: LayoutRunner, options: Partial<SearchOptions> = {}) {
  const layouts: Layout[] = [];
  const minimumAreas: number[] = [];
  const minimize = options.minimize ?? 'area';
  const result = await searchLayout(plan, {
    minWidth: 4,
    maxWidth: 8,
    maxLength: 10,
    minimize,
    align: 'none',
    groups: null,
    best: () => layouts.reduce<Layout | null>((best, layout) => (best && !isBetter(layout, best, minimize) ? best : layout), null),
    tunnelGap: 4,
    timeLimitMs: 1e9,
    seed: 1,
    onLayout: (layout) => layouts.push(layout),
    onMinimumArea: (area) => minimumAreas.push(area),
    ...options,
    runner,
  });
  return { ...result, layouts, minimumAreas };
}

const shapeOf = ({ size }: SolveJob) => `${size.width}×${size.length}`;
const areaOfJob = ({ size }: SolveJob) => size.width * size.length;

describe('which shapes are tried', () => {
  test('all that are within the limits and smaller than the best layout, and no others', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    const { exhausted } = await search(runner, { minWidth: 5, maxWidth: 5, best: () => ofArea(31) });
    expect(jobs.map(shapeOf).sort()).toEqual(['5×1', '5×2', '5×3', '5×4', '5×5', '5×6']);
    expect(exhausted).toBe(true);
  });

  test('every third try is one of the two narrowest widths', async () => {
    const { runner, jobs } = fakeSolver((_, index) => (index < 12 ? TIMEOUT : IMPOSSIBLE));
    await search(runner, { best: () => ofArea(60) });
    const narrow = jobs.slice(0, 12).map(({ size }) => size.width < 6);
    expect(narrow).toEqual([0, 1, 2, 3].flatMap(() => [true, false, false]));
  });

  test('shapes far smaller than the best layout wait for the others', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { best: () => ofArea(50) });
    const isSmall = jobs.map((job) => areaOfJob(job) < 30);
    expect(isSmall).toContain(true);
    expect(isSmall).toContain(false);
    expect(isSmall.lastIndexOf(false)).toBeLessThan(isSmall.indexOf(true));
  });

  test.each([1, 9])('without a layout to beat, tries reach well past the smallest shapes, with %i at once', async (concurrency) => {
    const { runner, jobs } = fakeSolver((_, index) => (index < 60 ? TIMEOUT : found(4, 1)), concurrency);
    await search(runner);
    const lengths = jobs.slice(0, 60).map(({ size }) => size.length);
    const widths = jobs.slice(0, 60).map(({ size }) => size.width);
    expect(Math.min(...lengths)).toBe(1);
    expect(Math.max(...lengths)).toBeGreaterThanOrEqual(8);
    expect(new Set(widths)).toEqual(new Set([4, 5, 6, 7, 8]));
  });

  test('a shape does not run twice at once while another is free', async () => {
    // The first job never ends, and the other shape keeps timing out.
    const { runner, jobs } = fakeSolver((_, index) => (index === 0 ? null : index < 6 ? TIMEOUT : found(5, 1)), 2);
    await search(runner, { minWidth: 5, maxWidth: 5, maxLength: 2 });
    const [first, ...others] = jobs.slice(0, 7).map(shapeOf);
    expect(others).not.toContain(first);
  });

  test('every job has its own seed, and a retry gets twice the time', async () => {
    const { runner, jobs } = fakeSolver((_, index) => (index < 3 ? TIMEOUT : IMPOSSIBLE));
    await search(runner, { minWidth: 5, maxWidth: 5, maxLength: 1, seed: 40 });
    expect(jobs.map(({ seed }) => seed)).toEqual([40, 41, 42, 43]);
    expect(jobs.map(({ timeLimitMs }) => timeLimitMs)).toEqual([15_000, 30_000, 60_000, 120_000]);
  });

  test('no job may run past the end of the search', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { maxLength: 1, timeLimitMs: 1_000 });
    for (const { timeLimitMs } of jobs) expect(timeLimitMs).toBeLessThanOrEqual(1_000);
  });
});

describe('what to minimize', () => {
  const belts = (count: number): Entity[] => Array.from({ length: count }, (_, x) => ({ kind: 'belt', x, y: 0, direction: 2 }));

  test('for the length: only shorter layouts, or narrower ones of the same length', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { minimize: 'length', best: () => layoutOf(6, 5) });
    expect(Math.max(...jobs.map(({ size }) => size.length))).toBe(5);
    for (const { size } of jobs) if (size.length === 5) expect(size.width).toBeLessThan(6);
    // Wider is fine, as long as it is shorter.
    expect(jobs.some(({ size }) => size.width === 8)).toBe(true);
  });

  test('for the width: only narrower layouts, or shorter ones of the same width', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { minimize: 'width', best: () => layoutOf(6, 5) });
    expect(Math.max(...jobs.map(({ size }) => size.width))).toBe(6);
    for (const { size } of jobs) if (size.width === 6) expect(size.length).toBeLessThan(5);
    // Longer is fine, as long as it is narrower.
    expect(jobs.some(({ size }) => size.length > 5)).toBe(true);
  });

  test('for the width: mostly tries the narrowest, but also shorter layouts', async () => {
    const { runner, jobs } = fakeSolver((_, index) => (index < 10 ? TIMEOUT : IMPOSSIBLE));
    await search(runner, { minimize: 'width', best: () => layoutOf(6, 8) });
    const widths = jobs.slice(0, 8).map(({ size }) => size.width);
    expect(widths.filter((width) => width === 6)).toHaveLength(1);
    expect(widths.filter((width) => width === 4).length).toBeGreaterThanOrEqual(6);
  });

  test('for the materials: the solver must find something cheaper, also in larger shapes', async () => {
    const best: Layout = { ...layoutOf(5, 6), entities: belts(100) };
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    const { isShortest } = await search(runner, { minimize: 'materials', best: () => best });
    for (const job of jobs) expect(job.maxBeltCost).toBe(97);
    expect(Math.max(...jobs.map(areaOfJob))).toBeGreaterThan(30);
    // Nothing cheaper exists, which says nothing about shorter ones.
    expect(isShortest(best)).toBe(false);
  });

  test('for the materials: a cheaper layout replaces jobs that could find something worse', async () => {
    let best: Layout = { ...layoutOf(5, 6), entities: belts(100) };
    const solver = fakeSolver((_, index) => {
      if (index < 2) return null;
      if (index > 2) return IMPOSSIBLE;
      best = { ...best, entities: belts(50) };
      return { status: 'found', layout: best, splitters: 1 };
    }, 3);
    await search(solver.runner, { minimize: 'materials', best: () => best });
    expect(solver.cancelled).toEqual(solver.jobs.slice(0, 2));
    for (const job of solver.jobs.slice(3)) expect(job.maxBeltCost).toBe(48);
  });

  test('other goals set no cost limit', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { best: () => ofArea(20) });
    for (const job of jobs) expect(job.maxBeltCost).toBeUndefined();
  });
});

test('passes the alignment to every job', async () => {
  const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
  await search(runner, { align: 'center' });
  expect(jobs.length).toBeGreaterThan(0);
  for (const job of jobs) expect(job.align).toBe('center');
});

describe('what a result changes', () => {
  test('an impossible shape rules out narrower ones of that length only', async () => {
    const { runner, jobs } = fakeSolver(({ size }) => (size.width === 8 ? IMPOSSIBLE : TIMEOUT));
    const { exhausted } = await search(runner, { maxLength: 4, best: () => ofArea(33) });
    expect(exhausted).toBe(true);
    for (const length of [1, 2, 3, 4]) {
      const ofLength = jobs.filter(({ size }) => size.length === length);
      expect(ofLength.filter(({ size }) => size.width === 8)).toHaveLength(1);
      expect(ofLength.at(-1)!.size.width).toBe(8);
    }
  });

  test('an impossible shape says nothing about wider ones', async () => {
    const { runner, jobs } = fakeSolver(() => IMPOSSIBLE);
    await search(runner, { maxLength: 4, best: () => ofArea(33) });
    for (const length of [1, 2, 3, 4]) expect(jobs.map(shapeOf)).toContain(`8×${length}`);
  });

  test('an impossible shape cancels the running ones it rules out', async () => {
    // The first job is narrow and never ends. A wider one of the same length rules it out.
    const cancelledBefore: boolean[] = [];
    const solver = fakeSolver((_, index) => {
      cancelledBefore.push(solver.cancelled.length > 0);
      return index === 0 ? null : IMPOSSIBLE;
    }, 2);
    await search(solver.runner, { best: () => ofArea(33), maxLength: 4 });
    const [first, ...others] = solver.jobs;
    const ruledOutBy = 1 + others.findIndex(({ size }) => size.length === first.size.length && size.width > first.size.width);
    expect(ruledOutBy).toBeGreaterThan(0);
    expect(cancelledBefore.indexOf(true)).toBe(ruledOutBy + 1);
  });

  test('a layout cancels running jobs that cannot beat it, and leaves the others', async () => {
    let cancelledByLayout: string[] = [];
    const solver = fakeSolver(({ size }, index) => {
      if (index === 5) return found(5, 4);
      if (index < 5) return null;
      // The worker that found the layout goes on. Whatever was cancelled by now, the layout did.
      if (index === 6) cancelledByLayout = solver.cancelled.map(shapeOf).sort();
      return size.length <= 3 ? IMPOSSIBLE : TIMEOUT;
    }, 6);
    await search(solver.runner, { minWidth: 5, maxWidth: 5, maxLength: 6 });
    const before = solver.jobs.slice(0, 5);
    expect(before.map(areaOfJob).some((area) => area < 20)).toBe(true);
    expect(cancelledByLayout).toEqual(
      before
        .filter((job) => areaOfJob(job) >= 20)
        .map(shapeOf)
        .sort(),
    );
  });

  test('a layout found elsewhere also lowers the limit', async () => {
    let limit = 41;
    const { runner, jobs } = fakeSolver((_, index) => {
      limit = 11;
      return index < 4 ? TIMEOUT : IMPOSSIBLE;
    });
    await search(runner, { minWidth: 5, maxWidth: 5, best: () => ofArea(limit) });
    expect(areaOfJob(jobs[0])).toBeGreaterThan(10);
    for (const job of jobs.slice(1)) expect(areaOfJob(job)).toBeLessThanOrEqual(10);
  });

  test('reports the smallest area that is not ruled out', async () => {
    const { runner } = fakeSolver(() => IMPOSSIBLE);
    const { minimumAreas } = await search(runner, { minWidth: 5, maxWidth: 5, maxLength: 4, best: () => ofArea(21) });
    expect(minimumAreas).toEqual([...minimumAreas].sort((a, b) => a - b));
    expect(minimumAreas.length).toBeGreaterThan(0);
    for (const area of minimumAreas) expect([5, 10, 15, 20]).toContain(area);
  });
});

describe('isShortest', () => {
  test('needs every shorter length of that width to be impossible', async () => {
    const { runner } = fakeSolver(({ size }) => (size.length >= 3 ? found(size.width, size.length) : IMPOSSIBLE));
    const { isShortest, layouts } = await search(runner, { minWidth: 5, maxWidth: 5 });
    expect(layouts.at(-1)).toMatchObject({ width: 5, length: 3 });
    expect(isShortest(layoutOf(5, 3))).toBe(true);
    expect(isShortest(layoutOf(5, 4))).toBe(false);
  });

  test('is false for a width or length that was not searched', async () => {
    const { runner } = fakeSolver(() => IMPOSSIBLE);
    const { isShortest } = await search(runner, { minWidth: 5, maxWidth: 5, maxLength: 4 });
    expect(isShortest(layoutOf(5, 5))).toBe(true);
    expect(isShortest(layoutOf(5, 6))).toBe(false);
    expect(isShortest(layoutOf(6, 3))).toBe(false);
  });

  test('is false when time ran out first', async () => {
    const { runner } = fakeSolver(() => {
      const end = performance.now() + 2;
      while (performance.now() < end);
      return TIMEOUT;
    });
    const { isShortest, exhausted } = await search(runner, { timeLimitMs: 20 });
    expect(exhausted).toBe(false);
    expect(isShortest(layoutOf(5, 3))).toBe(false);
  });
});

describe('problems', () => {
  test('gives up when the solver keeps making invalid layouts', async () => {
    const { runner, jobs } = fakeSolver(() => ({ status: 'rejected', reason: 'a belt is missing' }));
    await expect(search(runner)).rejects.toThrow('a belt is missing');
    expect(jobs).toHaveLength(5);
  });

  test('passes on a crash and cancels the other jobs', async () => {
    const { runner, cancelled } = fakeSolver((_, index) => {
      if (index < 2) return null;
      throw new Error('crashed');
    }, 3);
    await expect(search(runner)).rejects.toThrow('crashed');
    expect(cancelled).toHaveLength(2);
  });

  test('stops with the reason when aborted', async () => {
    const controller = new AbortController();
    const reason = new Error('enough');
    const { runner, jobs, cancelled } = fakeSolver((_, index) => {
      if (index === 2) queueMicrotask(() => controller.abort(reason));
      return null;
    }, 3);
    await expect(search(runner, { signal: controller.signal })).rejects.toBe(reason);
    expect(cancelled).toHaveLength(3);
    expect(jobs).toHaveLength(3);
  });
});
