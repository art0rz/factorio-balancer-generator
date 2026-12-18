import type { Guarantee } from './flow.ts';
import type { NetworkJob, RouteJob } from './layout/job.ts';
import { type Align, type BeltGroups, endsWidth, type Layout } from './layout/layout.ts';
import { isBetter, type Minimize } from './minimize.ts';
import { difficulty, type NetworkPlan, splitterCount } from './plan.ts';
import type { LayoutRunner } from './runner.ts';
import { searchLayout } from './search.ts';
import { TIERS, type Tier } from './tiers.ts';

export interface GenerateOptions {
  inputs: number;
  outputs: number;
  runner: LayoutRunner;
  /** Default: `balanced`. */
  guarantee?: Guarantee;
  /** Also draw the same from every input when the outputs are backed up. Default: false. */
  evenInputs?: boolean;
  /** Default: `yellow`. Higher tiers have longer underground belts. */
  tier?: Tier;
  /** Widest layout to accept. Default: no limit. A limit can make a size impossible. */
  width?: number;
  /** Longest layout to accept. Default: no limit. A limit can make a size impossible. */
  maxLength?: number;
  /** Default: 60,000. Very large sizes can take longer, because a first layout always gets finished. */
  timeLimitMs?: number;
  /** What to make as small as possible. Default: `area`. */
  minimize?: Minimize;
  /** Where the outputs go. Default: `none`, anywhere. */
  align?: Align;
  /** Belts in groups with free tiles between, to match a main bus. Default: all side by side. */
  groups?: BeltGroups | null;
  /** `smallest` (default) uses all the time to save space. `quick` returns after a few seconds. */
  goal?: 'quick' | 'smallest';
  seed?: number;
  signal?: AbortSignal;
  onProgress?: (progress: GenerateProgress) => void;
}

export interface GenerateProgress {
  /** The best balancer so far. It is complete and checked, so it is safe to use right away. */
  best: Balancer | null;
  /** The smallest area the solver has not ruled out for this splitter network, or 0 if it did not run. */
  minimumArea: number;
}

export interface Balancer {
  inputs: number;
  outputs: number;
  guarantee: Guarantee;
  evenInputs: boolean;
  tier: Tier;
  splitters: number;
  layout: Layout;
  /** No shorter layout of this splitter network exists at this width. Another network or width could be smaller. */
  provenShortest: boolean;
}

const GUARANTEE_NAMES: Record<Guarantee, string | null> = {
  'even-outputs': 'even outputs only',
  balanced: null,
  'throughput-unlimited': 'throughput-unlimited',
};

/** A short name, such as "4→3 balancer (throughput-unlimited, even inputs)". */
export const balancerName = ({
  inputs,
  outputs,
  guarantee,
  evenInputs,
}: Pick<Balancer, 'inputs' | 'outputs' | 'guarantee' | 'evenInputs'>) => {
  const traits = [GUARANTEE_NAMES[guarantee], evenInputs && 'even inputs'].filter(Boolean);
  return `${inputs}→${outputs} balancer${traits.length > 0 ? ` (${traits.join(', ')})` : ''}`;
};

/** No balancer fits in the given width and length. */
export class NoBalancerError extends Error {
  override name = 'NoBalancerError';
}

/** The solver rarely finds anything for larger networks, so leave those to the router. */
const MAX_SOLVER_SPLITTERS = 12;
/** Longest layout to ask the solver for; problems grow with the length. */
const MAX_SOLVER_LENGTH = 60;
/** Widest layout to ask the solver for, in tiles more than the belts side by side need. */
const EXTRA_SOLVER_WIDTH: Record<Minimize, number> = {
  area: 4,
  length: 12,
  width: 4,
  materials: 4,
};
const QUICK_MS = 5_000;
/**
 * Time for finding a splitter network, before any layout. Every worker searches from its own seed,
 * and the best network wins; longer searches rarely find a smaller one.
 */
const NETWORK_MS = 1_500;

/**
 * Makes a balancer of any size. A router quickly finds a first layout, which is not the smallest.
 * The remaining time goes to the router, for smaller ones, and for small networks to a solver.
 */
export async function generateBalancer(options: GenerateOptions): Promise<Balancer> {
  const {
    inputs,
    outputs,
    runner,
    guarantee = 'balanced',
    evenInputs = false,
    tier = 'yellow',
    minimize = 'area',
    align = 'none',
    groups = null,
    goal = 'smallest',
    seed = 1,
    width,
    maxLength = Infinity,
    timeLimitMs = 60_000,
    signal,
    onProgress,
  } = options;
  for (const [name, value] of Object.entries({ inputs, outputs, width, maxLength }))
    if (value !== undefined && value !== Infinity && (!Number.isInteger(value) || value < 1))
      throw new RangeError(`${name} must be a whole number of at least 1`);
  if (inputs === 1 && outputs === 1) throw new RangeError('A single belt needs no balancer');
  if (groups && (!Number.isInteger(groups.size) || groups.size < 1 || !Number.isInteger(groups.gap) || groups.gap < 1))
    throw new RangeError('Groups need a whole number of belts and of free tiles, each at least 1');
  const minimumWidth = endsWidth(inputs, outputs, groups);
  if (width !== undefined && width < minimumWidth) throw new RangeError(`width must be at least ${minimumWidth}`);

  const end = performance.now() + timeLimitMs;
  const { tunnelGap } = TIERS[tier];
  const plan = await findPlan(
    { kind: 'network', inputs, outputs, guarantee, evenInputs, seed, timeLimitMs: Math.min(NETWORK_MS, timeLimitMs / 10) },
    runner,
    signal,
  );
  const solverPlan = goal === 'smallest' && splitterCount(plan) <= MAX_SOLVER_SPLITTERS ? plan : null;

  let best: Balancer | null = null;
  let minimumArea = 0;
  const report = () => onProgress?.({ best, minimumArea });
  const consider = (layout: Layout, splitters: number) => {
    if (layout.length > maxLength || (best && !isBetter(layout, best.layout, minimize))) return;
    best = { inputs, outputs, guarantee, evenInputs, tier, splitters, layout, provenShortest: false };
    report();
  };
  const router = new Router(
    { kind: 'route', inputs, outputs, guarantee, evenInputs, plan, tunnelGap, minimize, align, groups, maxWidth: width },
    runner,
    seed,
    consider,
  );

  report();
  const firstRound = Math.min(QUICK_MS, splitterCount(plan) * 100, solverPlan ? timeLimitMs / 4 : timeLimitMs);
  await router.round(firstRound, runner.concurrency, signal);

  let provenShortest = false;
  if (solverPlan) {
    const routerShare = Math.floor(runner.concurrency / 4);
    const solverDone = new AbortController();
    const search = async () => {
      const result = await searchLayout(solverPlan, {
        minWidth: minimumWidth,
        maxWidth: Math.min(width ?? Infinity, minimumWidth + EXTRA_SOLVER_WIDTH[minimize]),
        maxLength: Math.min(maxLength, MAX_SOLVER_LENGTH),
        minimize,
        align,
        groups,
        best: () => best?.layout ?? null,
        tunnelGap,
        timeLimitMs: end - performance.now(),
        seed,
        runner: { ...runner, concurrency: runner.concurrency - routerShare },
        signal,
        onLayout: (layout) => consider(layout, splitterCount(solverPlan)),
        onMinimumArea(area) {
          minimumArea = area;
          report();
        },
      });
      provenShortest = best !== null && result.isShortest(best.layout);
      if (result.exhausted) solverDone.abort();
    };
    const keepRouting =
      routerShare === 0
        ? null
        : router.rounds(firstRound * 2, end, routerShare, signal ? AbortSignal.any([signal, solverDone.signal]) : solverDone.signal);
    try {
      await Promise.all([
        search(),
        keepRouting?.catch((error: unknown) => {
          if (!solverDone.signal.aborted) throw error;
        }),
      ]);
    } finally {
      solverDone.abort();
    }
  } else if (goal === 'smallest') await router.rounds(firstRound * 2, end, runner.concurrency, signal);

  // Assigned inside callbacks, which the type checker does not follow.
  const result = best as Balancer | null;
  if (!result) {
    const limits = [width && `${width} wide`, maxLength < Infinity && `${maxLength} long`].filter(Boolean).join(' and ');
    throw new NoBalancerError(`No ${inputs}→${outputs} layout found that is at most ${limits}`);
  }
  return { ...result, provenShortest };
}

/** Searches for a network on every worker, each from its own seed, and returns the best. */
async function findPlan(job: NetworkJob, runner: LayoutRunner, signal?: AbortSignal): Promise<NetworkPlan> {
  const results = await Promise.all(
    Array.from({ length: runner.concurrency }, (_, i) =>
      runner.run({ ...job, seed: job.seed * 1000 + i }, signal ?? new AbortController().signal),
    ),
  );
  const plans = results.flatMap((result) => (result.status === 'network' ? [result.plan] : []));
  if (plans.length === 0) throw new Error('No splitter network was found');
  return plans.reduce((best, plan) => (difficulty(plan) < difficulty(best) ? plan : best));
}

/** Runs router jobs in rounds. Every job uses another seed, and longer jobs find smaller layouts. */
class Router {
  private readonly job: Omit<RouteJob, 'seed' | 'timeLimitMs'>;
  private readonly runner: LayoutRunner;
  private readonly onLayout: (layout: Layout, splitters: number) => void;
  private seed: number;

  constructor(job: Router['job'], runner: LayoutRunner, seed: number, onLayout: Router['onLayout']) {
    this.job = job;
    this.runner = runner;
    this.seed = seed * 1000;
    this.onLayout = onLayout;
  }

  /** Returns false if the network did not fit in the width. */
  async round(timeLimitMs: number, jobs: number, signal = new AbortController().signal): Promise<boolean> {
    const results = await Promise.all(
      Array.from({ length: jobs }, async () => {
        const run = () => this.runner.run({ ...this.job, seed: this.seed++, timeLimitMs }, signal);
        let result = await run();
        // The network of a large size can, very rarely, pass its own test but not the one on the layout.
        for (let retry = 0; result.status === 'rejected' && retry < 3; retry++) result = await run();
        if (result.status === 'rejected') throw new Error(`The router keeps making invalid layouts. The last one: ${result.reason}`);
        if (result.status === 'found') this.onLayout(result.layout, result.splitters);
        return result.status === 'found';
      }),
    );
    return results.includes(true);
  }

  /** Keeps starting rounds, each twice as long as the last, until the time is up. */
  async rounds(firstMs: number, end: number, jobs: number, signal?: AbortSignal): Promise<void> {
    for (let timeLimitMs = firstMs; ; timeLimitMs *= 2) {
      const left = end - performance.now();
      if (left < firstMs / 2) return;
      // A round too short to follow the next one is better spent on making this one longer.
      if (!(await this.round(left < timeLimitMs * 1.5 ? left : timeLimitMs, jobs, signal))) return;
    }
  }
}
