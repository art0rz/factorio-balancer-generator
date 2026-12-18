import type { LayoutJob, LayoutJobResult } from './layout/job.ts';
import { type Align, areaOf, type BeltGroups, type Layout } from './layout/layout.ts';
import { beltCostOf, type Minimize } from './minimize.ts';
import type { NetworkPlan } from './plan.ts';
import { createRng } from './random.ts';
import type { LayoutRunner } from './runner.ts';

export interface SearchOptions {
  minWidth: number;
  maxWidth: number;
  maxLength: number;
  minimize: Minimize;
  align: Align;
  groups: BeltGroups | null;
  /** The layout to beat, or null. It can change while the search runs. */
  best: () => Layout | null;
  tunnelGap: number;
  timeLimitMs: number;
  seed: number;
  runner: LayoutRunner;
  signal?: AbortSignal | undefined;
  onLayout: (layout: Layout) => void;
  /** When minimizing the area: called with the smallest one that is not ruled out, for the widths searched. */
  onMinimumArea?: ((area: number) => void) | undefined;
}

export interface SearchResult {
  /** Nothing better exists for this plan and these widths and lengths. */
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
const PROMISING_SIZE = 0.6;
/** The same for narrower layouts. The first one is often wide and far from the smallest, so this is lower. */
const PROMISING_NARROW_SIZE = 0.4;
/** Plain belts need more space than tunnels, so cheaper layouts can be larger. */
const CHEAP_SIZE = 1.3;
/** How much cheaper than the best layout the next one must be. Smaller steps would take too long. */
const COST_STEP = 0.97;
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
 * Looks for better layouts with the solver, trying many widths and lengths at once. Solve
 * times vary a lot with the random seed, so each try has a time limit that doubles on every retry
 * of the same shape.
 */
export async function searchLayout(plan: NetworkPlan, options: SearchOptions): Promise<SearchResult> {
  const { runner, signal, minimize, minWidth, maxWidth, maxLength } = options;
  const end = performance.now() + options.timeLimitMs;
  const { next: random } = createRng(options.seed);
  const shapes: Shape[] = [];
  for (let width = minWidth; width <= maxWidth; width++)
    for (let length = 1; length <= maxLength; length++)
      shapes.push({ width, length, area: width * length, tries: 0, running: 0, impossible: false, order: random() });
  shapes.sort((a, b) => a.area - b.area);
  const running = new Map<AbortController, { shape: Shape; maxBeltCost: number }>();
  let seed = options.seed;
  let rejections = 0;
  let turn = 0;

  /** Whether a layout of this shape could be better than the best one. */
  const canImprove = ({ width, length, area }: Shape, best: Layout) => {
    if (minimize === 'area') return area < areaOf(best);
    if (minimize === 'length') return length < best.length || (length === best.length && width < best.width);
    if (minimize === 'width') return width < best.width || (width === best.width && length < best.length);
    return area <= areaOf(best) * CHEAP_SIZE;
  };
  const openShapes = () => {
    const best = options.best();
    return shapes.filter((shape) => !shape.impossible && (!best || canImprove(shape, best)));
  };
  const fairest = (candidates: Shape[]) =>
    candidates.reduce((a, b) => ((a.running - b.running || a.tries - b.tries || a.order - b.order) <= 0 ? a : b));
  const firstOf = (...groups: Shape[][]) => groups.find((group) => group.length > 0)!;
  /** Longer layouts are easier to find. So also try lengths well past the shortest open one, at growing intervals. */
  const anyLength = (group: Shape[]) => {
    const lengths = [...new Set(group.map(({ length }) => length))].sort((a, b) => a - b);
    const tried = spread(lengths, Math.max(8, runner.concurrency));
    return fairest(group.filter(({ length }) => tried.includes(length)));
  };
  const pickShape = (open: Shape[]) => {
    const best = options.best();
    const thisTurn = turn++;
    const promising = best ? open.filter(({ area }) => area >= areaOf(best) * PROMISING_SIZE) : open;
    if (best && minimize === 'width') {
      // Narrower is better at any length. Aim for the narrowest, but that may not exist or take too long to find.
      const narrower = open.filter(({ width, area }) => width < best.width && area >= areaOf(best) * PROMISING_NARROW_SIZE);
      const narrowest = Math.min(...narrower.map(({ width }) => width));
      const shorter = promising.filter(({ width }) => width === best.width);
      if (narrower.length === 0 || (shorter.length > 0 && thisTurn % 8 === 0)) return fairest(firstOf(shorter, open));
      return anyLength(thisTurn % 8 === 4 ? narrower : narrower.filter(({ width }) => width === narrowest));
    }
    const isNarrow = ({ width }: Shape) => width < minWidth + NARROW_WIDTHS;
    const narrowTurn = thisTurn % NARROW_EVERY === 0;
    const group = firstOf(
      promising.filter((shape) => isNarrow(shape) === narrowTurn),
      promising,
      open,
    );
    return best ? fairest(group) : anyLength(group);
  };
  /** For `materials`, the solver must find something cheaper. Otherwise the shape alone decides. */
  const nextBeltCost = () => {
    const best = options.best();
    if (minimize !== 'materials' || !best) return Infinity;
    const cost = beltCostOf(best);
    return Math.min(cost - 1, Math.floor(cost * COST_STEP));
  };
  const cancel = (matches: (shape: Shape, maxBeltCost: number) => boolean) => {
    for (const [controller, { shape, maxBeltCost }] of running) if (matches(shape, maxBeltCost)) controller.abort();
  };

  const handle = (shape: Shape, result: LayoutJobResult) => {
    if (result.status === 'found') {
      options.onLayout(result.layout);
      const best = options.best() ?? result.layout;
      cancel((shape, maxBeltCost) => !canImprove(shape, best) || (minimize === 'materials' && maxBeltCost >= beltCostOf(best)));
    } else if (result.status === 'impossible') {
      // A narrower layout would also fit here, so those are impossible too.
      for (const other of shapes) if (other.length === shape.length && other.width <= shape.width) other.impossible = true;
      cancel(({ impossible }) => impossible);
      const smallest = openShapes()[0];
      if (smallest && minimize === 'area') options.onMinimumArea?.(smallest.area);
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
      const maxBeltCost = nextBeltCost();
      const job: LayoutJob = {
        kind: 'solve',
        plan,
        size: { width, length, tunnelGap: options.tunnelGap },
        ...(maxBeltCost < Infinity && { maxBeltCost }),
        align: options.align,
        groups: options.groups,
        seed: seed++,
        timeLimitMs: Math.min(FIRST_TRY_MS * 2 ** shape.tries, end - performance.now()),
      };
      shape.tries++;
      shape.running++;
      running.set(controller, { shape, maxBeltCost });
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
      // With a cost limit, "impossible" only means that nothing cheaper exists.
      if (minimize === 'materials') return false;
      const shorter = shapes.filter((shape) => shape.width === width && shape.length < length);
      return shorter.length === length - 1 && shorter.every(({ impossible }) => impossible);
    },
  };
}
