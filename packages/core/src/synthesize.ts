import { type Fault, findFault, hasFault, passesQuickCheck } from './checker.ts';
import { canTestEveryCombination, guaranteeOf, needsEvenInputs, type Requirement } from './flow.ts';
import {
  buildNetwork,
  buildUniversalNetwork,
  type Construction,
  connectInSeries,
  type Network,
  removeArc,
  removeSplitter,
  reverseNetwork,
} from './network.ts';
import { createRng, type Rng } from './random.ts';

export interface SynthesisOptions {
  /** Random starting networks to try; more attempts can find smaller networks. */
  attempts?: number;
  seed?: number;
  /** Stop making networks smaller after this long. Default: no limit. */
  timeLimitMs?: number;
}

/**
 * Finds a small network that meets the requirement. It builds known constructions with random
 * loop-backs, keeps those that pass, and removes splitters until nothing more can go. If none
 * passes, it falls back to a larger network that is proven to work.
 */
export function synthesizeNetwork(inputs: number, outputs: number, requirement: Requirement, options: SynthesisOptions = {}): Network {
  const { attempts = 40, seed = 1, timeLimitMs = Infinity } = options;
  const end = performance.now() + timeLimitMs;
  const rng = createRng(seed);
  const guarantee = guaranteeOf(requirement);
  const shapes = needsEvenInputs(requirement) ? SHAPES_FOR_EVEN_INPUTS : inputs > outputs ? SHAPES_WHEN_MERGING : SHAPES;

  let best: Network | null = null;
  for (let attempt = 0; attempt < attempts && !(best && performance.now() > end); attempt++) {
    const construction: Construction = guarantee !== 'throughput-unlimited' && attempt % 2 === 0 ? 'butterfly' : 'benes';
    const shape = shapes[Math.floor(attempt / 2) % shapes.length];
    const network = buildCandidate(inputs, outputs, shape, construction, rng);
    if (!network || !passesQuickCheck(network, requirement, rng, 30) || findFault(network, requirement)) continue;
    const small = shrink(network, requirement, rng, end);
    if (!best || small.splitters.length < best.splitters.length) best = small;
  }
  return best ?? shrink(buildFallback(inputs, outputs, needsEvenInputs(requirement)), requirement, rng, end);
}

/**
 * - `direct`: a power-of-two network with spare outputs looped back.
 * - `reversed`: the opposite size, run backwards.
 * - `series`: first merge down to as many belts as there are outputs, then balance those. Looping
 *   alone often fails when there are more inputs than outputs, because the loops back up. The
 *   merge is a balancer run backwards, so it also draws evenly from every input.
 * - `even-first`: a balancer as wide as the inputs, run backwards to draw evenly from them, then
 *   one that spreads those over the outputs. Smaller than `series` when there are more outputs.
 */
type Shape = 'direct' | 'reversed' | 'series' | 'even-first';
const SHAPES: Shape[] = ['direct', 'direct', 'reversed'];
const SHAPES_WHEN_MERGING: Shape[] = ['series', 'reversed', 'series', 'direct'];
const SHAPES_FOR_EVEN_INPUTS: Shape[] = ['series', 'even-first', 'direct', 'series', 'even-first', 'reversed'];

/**
 * The universal network. For even inputs, a universal network run backwards first: it draws evenly
 * from every input, and the second one balances what it gives.
 */
function buildFallback(inputs: number, outputs: number, evenInputs: boolean): Network {
  if (!evenInputs || inputs === 1) return buildUniversalNetwork(inputs, outputs);
  const merge = reverseNetwork(buildUniversalNetwork(outputs, inputs));
  return outputs === 1 ? merge : connectInSeries(merge, buildUniversalNetwork(outputs, outputs))!;
}

function buildCandidate(inputs: number, outputs: number, shape: Shape, construction: Construction, rng: Rng): Network | null {
  const build = (from: number, to: number, kind: Construction) => {
    let width = 2;
    while (width < Math.max(from, to)) width *= 2;
    return buildNetwork(from, to, { construction: kind, width, order: rng.shuffle });
  };
  if (shape === 'direct') return build(inputs, outputs, construction);
  if (shape === 'even-first') {
    const even = inputs > 1 && build(inputs, inputs, construction);
    const spread = build(inputs, outputs, construction);
    return even && spread ? connectInSeries(reverseNetwork(even), spread) : null;
  }
  const opposite = build(outputs, inputs, shape === 'series' ? 'benes' : construction);
  if (!opposite) return null;
  const merged = reverseNetwork(opposite);
  if (shape === 'reversed' || outputs === 1) return merged;
  const balancer = build(outputs, outputs, construction);
  return balancer && connectInSeries(merged, balancer);
}

/**
 * Removes splitters and belts for as long as the network keeps working. `start` must pass the full
 * check. Only the quick check runs on every step; the full one runs when nothing more can go, and
 * undoes steps until it passes. Faults that it finds are tested on every later step, so the next
 * try goes another way. Networks that are too large to test completely are left alone: they are
 * known constructions, and changing them could add faults that testing would miss.
 */
function shrink(start: Network, requirement: Requirement, rng: Rng, end: number): Network {
  const inputs = start.inputs.length;
  const outputs = start.outputs.length;
  if (!canTestEveryCombination(inputs, outputs, guaranteeOf(requirement))) return start;
  if (needsEvenInputs(requirement) && !canTestEveryCombination(outputs, inputs, 'balanced')) return start;
  const faults: Fault[] = [];
  let checked = start;
  while (true) {
    const steps: Network[] = [];
    for (let next = findSmaller(checked, requirement, faults, rng, end); next; next = findSmaller(next, requirement, faults, rng, end))
      steps.push(next);
    if (steps.length === 0) return checked;
    for (let smallest = steps.pop(); smallest; smallest = steps.pop()) {
      if (hasFault(smallest, faults)) continue;
      const fault = findFault(smallest, requirement);
      if (!fault) {
        checked = smallest;
        break;
      }
      faults.push(fault);
    }
  }
}

function findSmaller(network: Network, requirement: Requirement, faults: readonly Fault[], rng: Rng, end: number): Network | null {
  const moves = rng.shuffle([
    ...network.splitters.flatMap((_, i) => [() => removeSplitter(network, i, false), () => removeSplitter(network, i, true)]),
    ...Array.from({ length: network.arcCount }, (_, arc) => () => removeArc(network, arc)),
  ]);
  for (const move of moves) {
    if (performance.now() > end) return null;
    const candidate = move();
    if (
      candidate &&
      candidate.splitters.length < network.splitters.length &&
      !hasFault(candidate, faults) &&
      passesQuickCheck(candidate, requirement, rng, 60)
    )
      return candidate;
  }
  return null;
}
