/**
 * Lays out any splitter network without a solver. The result is larger than what the solver can
 * find, but there always is one. Random changes to the placement then make it smaller.
 */
import type { Network } from '../network.ts';
import { createRng, type Rng } from '../random.ts';
import { ChannelRouter } from './channels.ts';
import type { Layout } from './layout.ts';
import { Measurer } from './measurer.ts';
import { assignRows, createPlacement, findEnds, mutate, neededWidth, type Placement } from './placement.ts';

export interface RouteOptions {
  tunnelGap: number;
  seed: number;
  /** How long to keep making the layout smaller. The first layout always gets finished. */
  timeLimitMs: number;
  /** The layout may not be wider than this. Default: no limit. */
  maxWidth?: number | undefined;
}

/** Extra width, as a share of the narrowest possible. Which one gives the smallest area varies. */
const EXTRA_WIDTHS = [0, 0.1];

/** Null only if the network does not fit in `maxWidth`. */
export function routeNetwork(network: Network, options: RouteOptions): Layout | null {
  const { tunnelGap, seed, timeLimitMs, maxWidth = Infinity } = options;
  const end = performance.now() + timeLimitMs;
  const rng = createRng(seed);
  const ends = findEnds(network);

  let rows: number[] | null = null;
  let width = Infinity;
  let smallest = Infinity;
  for (let i = 0; i < 20 && !(rows && performance.now() > end); i++) {
    const candidate = assignRows(network, ends, rng);
    // With one column more than the belts and splitters need, the router never gets stuck.
    const needed = neededWidth(network, ends, candidate) + 1;
    const area = needed * Math.max(...candidate);
    if (needed <= maxWidth && area < smallest) [rows, width, smallest] = [candidate, needed, area];
  }
  if (!rows) return null;
  width = Math.min(maxWidth, Math.ceil(width * (1 + EXTRA_WIDTHS[seed % EXTRA_WIDTHS.length])));
  const router = new ChannelRouter(width, network.arcCount, tunnelGap);
  return router.build(improve(createPlacement(network, ends, rows, width), tunnelGap, end, rng), tunnelGap);
}

/** Shorter runs do not save space by themselves, but lead to placements that do. */
const RUN_COST = 0.05;
/** Temperatures for simulated annealing, in lines. */
const HOT = 1;
const COLD = 0.07;

/** Simulated annealing: accepts changes that make things worse, less and less often. */
function improve(start: Placement, tunnelGap: number, end: number, rng: Rng): Placement {
  const costOf = (size: { length: number; runLength: number } | null) => (size ? size.length + size.runLength * RUN_COST : Infinity);
  const measurer = new Measurer(start, tunnelGap);
  const candidate = measurer.placement;
  const current = start.clone();
  const best = start.clone();
  let cost = costOf(measurer.measure(Infinity));
  let bestCost = cost;
  const begin = performance.now();
  let temperature = HOT;
  for (let i = 0; ; i++) {
    if (i % 16 === 0) {
      const elapsed = performance.now() - begin;
      if (begin + elapsed >= end) return best;
      temperature = HOT * (COLD / HOT) ** (elapsed / (end - begin));
    }
    candidate.copyChanges(current);
    if (!mutate(candidate, rng)) continue;
    // Deciding first how much worse is acceptable means hopeless candidates need not be finished.
    const limit = cost - temperature * Math.log(1 - rng.next());
    const next = costOf(measurer.measure(limit));
    if (next > limit) continue;
    measurer.keep();
    current.copyChanges(candidate);
    cost = next;
    if (cost >= bestCost) continue;
    best.copyFrom(current);
    bestCost = cost;
  }
}
