import type { LayoutJob, LayoutJobResult } from './layout/job.ts';
import type { Layout } from './layout/layout.ts';
import type { NetworkPlan } from './plan.ts';
import type { LayoutRunner } from './runner.ts';

export interface SearchOptions {
  width: number;
  tunnelGap: number;
  maxLength: number;
  timeLimitMs: number;
  seed: number;
  runner: LayoutRunner;
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: SolverProgress) => void) | undefined;
}

export interface SolverProgress {
  layout: Layout | null;
  /** Every shorter length has been ruled out. */
  minimumLength: number;
}

export interface SearchResult {
  /** Null if none was found. */
  layout: Layout | null;
  /** No shorter layout of this plan exists at this width. If `layout` is null, none exists up to `maxLength`. */
  exhausted: boolean;
}

const FIRST_TRY_MS = 15_000;
const MAX_REJECTIONS = 5;

/** Picks up to `count` items: 0, 1, 2, 3, then every second, every third, and so on. */
function spread<T>(items: readonly T[], count: number): T[] {
  const picked: T[] = [];
  for (let i = 0, index = 0; i < count && index < items.length; i++, index += 1 + Math.floor(i / 4)) picked.push(items[index]);
  return picked;
}

/**
 * Looks for the shortest layout of one width with the solver, trying many lengths at once. Solve
 * times vary a lot with the random seed, so each try has a time limit that doubles on every retry
 * of the same length.
 */
export async function searchLayout(plan: NetworkPlan, options: SearchOptions): Promise<SearchResult> {
  const { runner, signal, maxLength } = options;
  const end = performance.now() + options.timeLimitMs;
  const impossible = new Set<number>();
  const tries = new Map<number, number>();
  const running = new Map<AbortController, number>();
  let best: Layout | null = null;
  let seed = options.seed;
  let rejections = 0;

  const openLengths = () => {
    const limit = best ? best.length - 1 : maxLength;
    return Array.from({ length: limit }, (_, i) => i + 1).filter((length) => !impossible.has(length));
  };
  const runningAt = (length: number) => [...running.values()].filter((other) => other === length).length;
  const pickLength = () => {
    const open = openLengths();
    // Longer layouts are easier to find. So until there is one, also try lengths well past the
    // shortest open one, at growing intervals.
    const candidates = best ? open : spread(open, Math.max(4, runner.concurrency));
    return candidates.sort((a, b) => runningAt(a) - runningAt(b) || (tries.get(a) ?? 0) - (tries.get(b) ?? 0) || a - b)[0];
  };
  const cancel = (matches: (length: number) => boolean) => {
    for (const [controller, length] of running) if (matches(length)) controller.abort();
  };
  const report = () => options.onProgress?.({ layout: best, minimumLength: openLengths()[0] ?? best?.length ?? maxLength + 1 });

  const handle = (length: number, result: LayoutJobResult) => {
    if (result.status === 'found' && (!best || length < best.length)) {
      best = result.layout;
      cancel((other) => other >= length);
    } else if (result.status === 'impossible') {
      impossible.add(length);
      cancel((other) => other === length);
    } else if (result.status === 'rejected' && ++rejections >= MAX_REJECTIONS) {
      throw new Error(`The solver keeps producing invalid layouts. The last one: ${result.reason}`);
    }
  };
  const finished = () => openLengths().length === 0 || performance.now() >= end;

  const work = async () => {
    while (!finished()) {
      signal?.throwIfAborted();
      const length = pickLength();
      const attempt = tries.get(length) ?? 0;
      tries.set(length, attempt + 1);
      const controller = new AbortController();
      running.set(controller, length);
      report();
      const job: LayoutJob = {
        kind: 'solve',
        plan,
        size: { width: options.width, length, tunnelGap: options.tunnelGap },
        seed: seed++,
        timeLimitMs: Math.min(FIRST_TRY_MS * 2 ** attempt, end - performance.now()),
      };
      try {
        handle(length, await runner.run(job, controller.signal));
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      } finally {
        running.delete(controller);
      }
      if (finished()) cancel(() => true);
    }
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
  report();
  return { layout: best, exhausted: openLengths().length === 0 };
}
