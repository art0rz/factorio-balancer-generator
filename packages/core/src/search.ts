import type { LayoutJob, LayoutJobResult } from './layout/job.ts';
import type { Layout } from './layout/layout.ts';
import type { NetworkPlan } from './plan.ts';
import { createRng } from './random.ts';
import type { LayoutRunner } from './runner.ts';

export interface SearchOptions {
  minWidth: number;
  maxWidth: number;
  maxLength: number;
  /** Only layouts smaller than this are useful. It can go down while the search runs. */
  areaLimit: () => number;
  tunnelGap: number;
  timeLimitMs: number;
  seed: number;
  runner: LayoutRunner;
  signal?: AbortSignal | undefined;
  onLayout: (layout: Layout) => void;
  /** Called with the smallest area that is not ruled out, for the widths searched. */
  onMinimumArea?: ((area: number) => void) | undefined;
}

export interface SearchResult {
  /** Nothing smaller than the area limit exists for this plan and these widths and lengths. */
  exhausted: boolean;
  /** No layout of this plan is this wide and shorter. */
  isShortest(layout: Layout): boolean;
}

interface Shape {
  width: number;
  length: number;
  area: number;
  tries: number;
  running: number;
  impossible: boolean;
  /** Decides between shapes that are otherwise equally good to try. */
  order: number;
}

const FIRST_TRY_MS = 15_000;
const MAX_REJECTIONS = 5;
/** Shapes far smaller than the best layout rarely have a solution, so they wait for the others. */
const PROMISING_AREA = 0.6;
/** Most networks need a few columns besides the belts' own, but some fit best without them. So every third try is narrow. */
const NARROW_WIDTHS = 2;
const NARROW_EVERY = 3;

/** Picks up to `count` items: 0, 1, 2, 3, then every second, every third, and so on. */
function spread<T>(items: readonly T[], count: number): T[] {
  const picked: T[] = [];
  for (let i = 0, index = 0; i < count && index < items.length; i++, index += 1 + Math.floor(i / 4)) picked.push(items[index]);
  return picked;
}

/**
 * Looks for the smallest layout with the solver, trying many widths and lengths at once. Solve
 * times vary a lot with the random seed, so each try has a time limit that doubles on every retry
 * of the same shape.
 */
export async function searchLayout(plan: NetworkPlan, options: SearchOptions): Promise<SearchResult> {
  const { runner, signal, minWidth, maxWidth, maxLength } = options;
  const end = performance.now() + options.timeLimitMs;
  const { next: random } = createRng(options.seed);
  const shapes: Shape[] = [];
  for (let width = minWidth; width <= maxWidth; width++)
    for (let length = 1; length <= maxLength; length++)
      shapes.push({ width, length, area: width * length, tries: 0, running: 0, impossible: false, order: random() });
  shapes.sort((a, b) => a.area - b.area);
  const running = new Map<AbortController, Shape>();
  let seed = options.seed;
  let rejections = 0;
  let turn = 0;

  const openShapes = () => {
    const limit = options.areaLimit();
    return shapes.filter(({ area, impossible }) => !impossible && area < limit);
  };
  const pickShape = (open: Shape[]) => {
    const limit = options.areaLimit();
    const best = (candidates: Shape[]) =>
      candidates.reduce((a, b) => ((a.running - b.running || a.tries - b.tries || a.order - b.order) <= 0 ? a : b));
    const promising = limit === Infinity ? open : open.filter(({ area }) => area >= limit * PROMISING_AREA);
    const isNarrow = ({ width }: Shape) => width < minWidth + NARROW_WIDTHS;
    const narrow = promising.filter(isNarrow);
    const wide = promising.filter((shape) => !isNarrow(shape));
    const narrowTurn = turn++ % NARROW_EVERY === 0;
    const group = [narrowTurn ? narrow : wide, promising, open].find((shapes) => shapes.length > 0)!;
    if (limit < Infinity) return best(group);
    // Longer layouts are easier to find. So until there is one, also try lengths well past the
    // shortest open one, at growing intervals.
    const lengths = [...new Set(group.map(({ length }) => length))].sort((a, b) => a - b);
    const tried = spread(lengths, Math.max(8, runner.concurrency));
    return best(group.filter(({ length }) => tried.includes(length)));
  };
  const cancel = (matches: (shape: Shape) => boolean) => {
    for (const [controller, shape] of running) if (matches(shape)) controller.abort();
  };

  const handle = (shape: Shape, result: LayoutJobResult) => {
    if (result.status === 'found') {
      options.onLayout(result.layout);
      const limit = options.areaLimit();
      cancel(({ area }) => area >= limit);
    } else if (result.status === 'impossible') {
      // A narrower layout would also fit here, so those are impossible too.
      for (const other of shapes) if (other.length === shape.length && other.width <= shape.width) other.impossible = true;
      cancel(({ impossible }) => impossible);
      const smallest = openShapes()[0];
      if (smallest) options.onMinimumArea?.(smallest.area);
    } else if (result.status === 'rejected' && ++rejections >= MAX_REJECTIONS) {
      throw new Error(`The solver keeps producing invalid layouts. The last one: ${result.reason}`);
    }
  };

  const work = async () => {
    for (;;) {
      signal?.throwIfAborted();
      const open = openShapes();
      if (open.length === 0 || performance.now() >= end) break;
      const shape = pickShape(open);
      const { width, length } = shape;
      const controller = new AbortController();
      const job: LayoutJob = {
        kind: 'solve',
        plan,
        size: { width, length, tunnelGap: options.tunnelGap },
        seed: seed++,
        timeLimitMs: Math.min(FIRST_TRY_MS * 2 ** shape.tries, end - performance.now()),
      };
      shape.tries++;
      shape.running++;
      running.set(controller, shape);
      try {
        handle(shape, await runner.run(job, controller.signal));
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        running.delete(controller);
        shape.running--;
      }
    }
    cancel(() => true);
  };
  const stop = () => cancel(() => true);
  signal?.addEventListener('abort', stop);
  try {
    await Promise.all(Array.from({ length: runner.concurrency }, work));
    signal?.throwIfAborted();
  } finally {
    stop();
    signal?.removeEventListener('abort', stop);
  }
  return {
    exhausted: openShapes().length === 0,
    isShortest: ({ width, length }) => {
      const shorter = shapes.filter((shape) => shape.width === width && shape.length < length);
      return shorter.length === length - 1 && shorter.every(({ impossible }) => impossible);
    },
  };
}
