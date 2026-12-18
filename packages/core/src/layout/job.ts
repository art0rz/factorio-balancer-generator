import { type Guarantee, meetsGuarantee } from '../flow.ts';
import type { Minimize } from '../minimize.ts';
import { type NetworkPlan, networkFromPlan, splitterCount } from '../plan.ts';
import { createRng } from '../random.ts';
import { synthesizeNetwork } from '../synthesize.ts';
import { encodeLayout, type GridSize } from './encode.ts';
import type { Layout } from './layout.ts';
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
  seed: number;
  timeLimitMs: number;
}

/** Makes a layout of any size without the solver, starting from a plan if there is one. */
export interface RouteJob {
  kind: 'route';
  inputs: number;
  outputs: number;
  guarantee: Guarantee;
  plan: NetworkPlan | null;
  tunnelGap: number;
  minimize: Minimize;
  maxWidth?: number | undefined;
  seed: number;
  /** Large sizes can take longer, because a first layout always gets finished and checked. */
  timeLimitMs: number;
}

/** Plain data, so it can be sent to a worker. */
export type LayoutJob = SolveJob | RouteJob;

export type LayoutJobResult =
  | { status: 'found'; layout: Layout; splitters: number }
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
    return job.kind === 'solve' ? await solve(job) : route(job);
  } catch (error) {
    if (error instanceof LayoutError) return { status: 'rejected', reason: error.message };
    throw error;
  }
}

async function solve(job: SolveJob): Promise<LayoutJobResult> {
  const { plan } = job;
  const { cnf, decode } = encodeLayout(plan, job.size, job.maxBeltCost);
  const result = await solveCnf(cnf, job);
  if (result.status === 'unsatisfiable') return { status: 'impossible' };
  if (result.status === 'unknown') return { status: 'timeout' };
  const splitters = splitterCount(plan);
  return { status: 'found', layout: checkLayout(decode(result.isTrue), { ...plan, splitters }), splitters };
}

/** Share of the time for making the network smaller; the rest is for the layout. */
const NETWORK_TIME = 0.4;

function route(job: RouteJob): LayoutJobResult {
  const { inputs, outputs, guarantee, plan, seed, timeLimitMs } = job;
  const end = performance.now() + timeLimitMs;
  const network = plan
    ? networkFromPlan(plan, createRng(seed))
    : synthesizeNetwork(inputs, outputs, guarantee, { seed, timeLimitMs: timeLimitMs * NETWORK_TIME });
  const layout = routeNetwork(network, { ...job, timeLimitMs: end - performance.now() });
  if (!layout) return { status: 'impossible' };
  const splitters = network.splitters.length;
  return { status: 'found', layout: checkLayout(layout, { inputs, outputs, guarantee, splitters }), splitters };
}

/** Tidies a layout and verifies it from its entities alone. Removes unused belts, needless tunnels and empty sides. */
export function checkLayout(
  layout: Layout,
  expected: { inputs: number; outputs: number; guarantee: Guarantee; splitters: number },
): Layout {
  const { unused } = traceLayout(layout);
  const useful = { ...layout, entities: layout.entities.filter((entity) => !unused.includes(entity)) };
  const clean = trimSides(surfaceTunnels(useful));
  const { network } = traceLayout(clean);
  if (network.inputs.length !== expected.inputs || network.outputs.length !== expected.outputs)
    throw new LayoutError('Wrong number of inputs or outputs');
  if (network.splitters.length !== expected.splitters) throw new LayoutError('Wrong number of splitters');
  if (!meetsGuarantee(network, expected.guarantee)) throw new LayoutError(`The layout is not ${expected.guarantee}`);
  return clean;
}
