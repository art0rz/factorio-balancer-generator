/**
 * Lays out any splitter network without a solver. The result is larger than what the solver can
 * find, but there always is one. Random changes to the placement then make it smaller.
 */
import type { Minimize } from '../minimize.ts';
import type { Network } from '../network.ts';
import { createRng, type Rng } from '../random.ts';
import { ChannelRouter } from './channels.ts';
import { type Align, type BeltGroups, endsWidth, type Layout, outputOffset } from './layout.ts';
import { Measurer } from './measurer.ts';
import { assignRows, createPlacement, findEnds, mutate, neededWidth, type Placement } from './placement.ts';

export interface RouteOptions {
  tunnelGap: number;
  seed: number;
  /** How long to keep making the layout smaller. The first layout always gets finished. */
  timeLimitMs: number;
  /** The layout may not be wider than this. Default: no limit. */
  maxWidth?: number | undefined;
  /** Default: `area`. */
  minimize?: Minimize;
  /** Default: `none`. */
  align?: Align | undefined;
  /** Default: none, all side by side. */
  groups?: BeltGroups | null | undefined;
}

/** Extra width, as a share of the narrowest possible. Which one gives the best layout varies, so the seed picks one. */
const EXTRA_WIDTHS: Record<Minimize, number[]> = {
  area: [0, 0.1],
  length: [0.1, 0.3, 0.6, 1],
  width: [0],
  materials: [0, 0.1],
};

/** Null only if the network does not fit in `maxWidth`. */
export function routeNetwork(network: Network, options: RouteOptions): Layout | null {
  const { tunnelGap, seed, timeLimitMs, maxWidth = Infinity, minimize = 'area', align = 'none', groups = null } = options;
  const end = performance.now() + timeLimitMs;
  const rng = createRng(seed);
  const ends = findEnds(network);
  const inputs = network.inputs.length;
  const outputs = network.outputs.length;

  let rows: number[] | null = null;
  let width = Infinity;
  let smallest = Infinity;
  for (let i = 0; i < 20 && !(rows && performance.now() > end); i++) {
    const candidate = assignRows(network, ends, rng);
    // With one column more than the belts and splitters need, the router never gets stuck.
    const needed = Math.max(neededWidth(network, ends, candidate, groups) + 1, endsWidth(inputs, outputs, groups));
    const length = Math.max(...candidate);
    const size = minimize === 'width' ? needed : minimize === 'length' ? length : needed * length;
    if (needed <= maxWidth && size < smallest) [rows, width, smallest] = [candidate, needed, size];
  }
  if (!rows) return null;
  width = Math.min(maxWidth, Math.ceil(width * (1 + EXTRA_WIDTHS[minimize][seed % EXTRA_WIDTHS[minimize].length])));
  const router = new ChannelRouter(width, network.arcCount, tunnelGap);
  return router.build(
    improve(createPlacement(network, ends, rows, width, outputOffset(inputs, outputs, align, groups), groups), tunnelGap, end, rng),
    tunnelGap,
  );
}

/**
 * What a tile of horizontal run costs, in lines. Shorter runs do not save space by themselves, but
 * lead to placements that do. They also save belts, and tunnels below the run.
 */
const RUN_COST = 0.15;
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
