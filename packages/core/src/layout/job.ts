import { drawsEvenly, type Guarantee, meetsGuarantee } from '../flow.ts';
import type { Minimize } from '../minimize.ts';
import { type NetworkPlan, networkFromPlan, planNetwork, splitterCount } from '../plan.ts';
import { createRng } from '../random.ts';
import { synthesizeNetwork } from '../synthesize.ts';
import { encodeLayout, type GridSize } from './encode.ts';
import { type Align, type BeltGroups, fitsGroups, type Layout, outputOffset } from './layout.ts';
import { routeNetwork } from './route.ts';
import { solveCnf } from './solver.ts';
import { surfaceTunnels, trimSides } from './tidy.ts';
import { LayoutError, traceLayout } from './trace.ts';

/** One attempt to lay out a plan on one grid size with the solver. */
export interface SolveJob {
  kind: 'solve';
  plan: NetworkPlan;
  size: GridSize;
  /** The most that belts and tunnels may cost. Default: no limit. */
  maxBeltCost?: number | undefined;
  align?: Align | undefined;
  groups?: BeltGroups | null | undefined;
  seed: number;
  timeLimitMs: number;
}

/** Searches for a small splitter network, and finds which of its belts are interchangeable. */
export interface NetworkJob {
  kind: 'network';
  inputs: number;
  outputs: number;
  guarantee: Guarantee;
  evenInputs?: boolean | undefined;
  seed: number;
  /** Large sizes can take longer, because a first network always gets finished. */
  timeLimitMs: number;
}

/** Makes a layout of any size without the solver. */
export interface RouteJob {
  kind: 'route';
  inputs: number;
  outputs: number;
  guarantee: Guarantee;
  evenInputs?: boolean | undefined;
  plan: NetworkPlan;
  tunnelGap: number;
  minimize: Minimize;
  align?: Align | undefined;
  groups?: BeltGroups | null | undefined;
  maxWidth?: number | undefined;
  seed: number;
  /** Large sizes can take longer, because a first layout always gets finished and checked. */
  timeLimitMs: number;
}

/** Plain data, so it can be sent to a worker. */
export type LayoutJob = NetworkJob | SolveJob | RouteJob;

export type LayoutJobResult =
  | { status: 'found'; layout: Layout; splitters: number }
  | { status: 'network'; plan: NetworkPlan }
  /**
   * For the solver: no layout fits this width and has exactly this length, not counting ones with removable first or
   * last rows. For the router: it needs more width.
   */
  | { status: 'impossible' }
  | { status: 'timeout' }
  /** The layout failed the independent check. */
  | { status: 'rejected'; reason: string };

/** Runs a job to the end, blocking the current thread. Workers call this. */
export async function runLayoutJob(job: LayoutJob): Promise<LayoutJobResult> {
  try {
    if (job.kind === 'network') return findNetwork(job);
    return job.kind === 'solve' ? await solve(job) : route(job);
  } catch (error) {
    if (error instanceof LayoutError) return { status: 'rejected', reason: error.message };
    throw error;
  }
}

async function solve(job: SolveJob): Promise<LayoutJobResult> {
  const { plan } = job;
  const { cnf, decode } = encodeLayout(plan, job.size, job);
  const result = await solveCnf(cnf, job);
  if (result.status === 'unsatisfiable') return { status: 'impossible' };
  if (result.status === 'unknown') return { status: 'timeout' };
  const splitters = splitterCount(plan);
  return {
    status: 'found',
    layout: checkLayout(decode(result.isTrue), { ...plan, splitters, align: job.align, groups: job.groups }),
    splitters,
  };
}

function findNetwork(job: NetworkJob): LayoutJobResult {
  const { inputs, outputs, seed, timeLimitMs } = job;
  // Finding interchangeable belts takes a little time too, so the search gets most of it.
  const network = synthesizeNetwork(inputs, outputs, job, { seed, timeLimitMs: timeLimitMs * 0.8 });
  return { status: 'network', plan: planNetwork(network, job, createRng(seed)) };
}

function route(job: RouteJob): LayoutJobResult {
  const { inputs, outputs, guarantee, plan, seed, timeLimitMs } = job;
  const end = performance.now() + timeLimitMs;
  const network = networkFromPlan(plan, createRng(seed));
  const layout = routeNetwork(network, { ...job, timeLimitMs: end - performance.now() });
  if (!layout) return { status: 'impossible' };
  const splitters = network.splitters.length;
  return {
    status: 'found',
    layout: checkLayout(layout, {
      inputs,
      outputs,
      guarantee,
      evenInputs: job.evenInputs,
      splitters,
      align: job.align,
      groups: job.groups,
    }),
    splitters,
  };
}

/** Tidies a layout and verifies it from its entities alone. Removes unused belts, needless tunnels and empty sides. */
export function checkLayout(
  layout: Layout,
  expected: {
    inputs: number;
    outputs: number;
    guarantee: Guarantee;
    evenInputs?: boolean | undefined;
    splitters: number;
    align?: Align | undefined;
    groups?: BeltGroups | null | undefined;
  },
): Layout {
  const { unused } = traceLayout(layout);
  const useful = { ...layout, entities: layout.entities.filter((entity) => !unused.includes(entity)) };
  const clean = trimSides(surfaceTunnels(useful));
  const { network } = traceLayout(clean);
  if (network.inputs.length !== expected.inputs || network.outputs.length !== expected.outputs)
    throw new LayoutError('Wrong number of inputs or outputs');
  const groups = expected.groups ?? null;
  if (!fitsGroups(clean.inputColumns, groups) || !fitsGroups(clean.outputColumns, groups))
    throw new LayoutError('The belts are not in the groups asked for');
  const offset = outputOffset(expected.inputs, expected.outputs, expected.align ?? 'none', groups);
  if (offset !== null && clean.outputColumns[0] - clean.inputColumns[0] !== offset)
    throw new LayoutError('The outputs are not in line with the inputs');
  if (network.splitters.length !== expected.splitters) throw new LayoutError('Wrong number of splitters');
  if (!meetsGuarantee(network, expected.guarantee)) throw new LayoutError(`The layout is not ${expected.guarantee}`);
  if (expected.evenInputs && !drawsEvenly(network)) throw new LayoutError('The layout does not draw evenly from every input');
  return clean;
}
