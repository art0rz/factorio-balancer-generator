import { canTestEveryCombination, meetsGuarantee, passesQuickCheck, type Guarantee } from './flow.ts';
import { buildNetwork, buildUniversalNetwork, connectInSeries, removeArc, removeSplitter, reverseNetwork, type Construction, type Network } from './network.ts';
import { createRng, type Rng } from './random.ts';

export interface SynthesisOptions {
  /** Random starting networks to try; more attempts can find smaller networks. */
  attempts?: number;
  seed?: number;
  /** Stop making networks smaller after this long. Default: no limit. */
  timeLimitMs?: number;
}

/**
 * Finds a small network that meets the guarantee. It builds known constructions with random
 * loop-backs, keeps those that pass, and removes splitters until nothing more can go. If none
 * passes, it falls back to a larger network that is proven to work.
 */
export function synthesizeNetwork(inputs: number, outputs: number, guarantee: Guarantee, options: SynthesisOptions = {}): Network {
  const { attempts = 40, seed = 1, timeLimitMs = Infinity } = options;
  const end = performance.now() + timeLimitMs;
  const rng = createRng(seed);
  const shapes = inputs > outputs ? SHAPES_WHEN_MERGING : SHAPES;

  let best: Network | null = null;
  for (let attempt = 0; attempt < attempts && !(best && performance.now() > end); attempt++) {
    const construction: Construction = guarantee === 'balanced' && attempt % 2 === 0 ? 'butterfly' : 'benes';
    const shape = shapes[Math.floor(attempt / 2) % shapes.length];
    const network = buildCandidate(inputs, outputs, shape, construction, rng);
    if (!network || !passesQuickCheck(network, guarantee, rng, 30) || !meetsGuarantee(network, guarantee)) continue;
    const small = shrink(network, guarantee, rng, end);
    if (!best || small.splitters.length < best.splitters.length) best = small;
  }
  return best ?? shrink(buildUniversalNetwork(inputs, outputs), guarantee, rng, end);
}

/**
 * - `direct`: a power-of-two network with spare outputs looped back.
 * - `reversed`: the opposite size, run backwards.
 * - `series`: first merge down to as many belts as there are outputs, then balance those. Looping
 *   alone often fails when there are more inputs than outputs, because the loops back up.
 */
type Shape = 'direct' | 'reversed' | 'series';
const SHAPES: Shape[] = ['direct', 'direct', 'reversed'];
const SHAPES_WHEN_MERGING: Shape[] = ['series', 'reversed', 'series', 'direct'];

function buildCandidate(inputs: number, outputs: number, shape: Shape, construction: Construction, rng: Rng): Network | null {
  const build = (from: number, to: number, kind: Construction) => {
    let width = 2;
    while (width < Math.max(from, to)) width *= 2;
    return buildNetwork(from, to, { construction: kind, width, order: rng.shuffle });
  };
  if (shape === 'direct') return build(inputs, outputs, construction);
  const opposite = build(outputs, inputs, shape === 'series' ? 'benes' : construction);
  if (!opposite) return null;
  const merged = reverseNetwork(opposite);
  if (shape === 'reversed' || outputs === 1) return merged;
  const balancer = build(outputs, outputs, construction);
  return balancer && connectInSeries(merged, balancer);
}

/**
 * Removes splitters and belts for as long as the network keeps working. Only the quick check runs
 * on every step. The full one runs at the end, and undoes steps until it passes. Networks that are
 * too large to test completely are left alone: they are known constructions, and changing them
 * could add faults that testing would miss.
 */
function shrink(start: Network, guarantee: Guarantee, rng: Rng, end: number): Network {
  if (!canTestEveryCombination(start.inputs.length, start.outputs.length, guarantee)) return start;
  const steps = [start];
  for (let smaller: Network | null = start; smaller; smaller = findSmaller(smaller, guarantee, rng, end)) steps.push(smaller);
  while (steps.length > 1 && !meetsGuarantee(steps.at(-1)!, guarantee)) steps.pop();
  return steps.at(-1)!;
}

function findSmaller(network: Network, guarantee: Guarantee, rng: Rng, end: number): Network | null {
  const moves = rng.shuffle([
    ...network.splitters.flatMap((_, i) => [() => removeSplitter(network, i, false), () => removeSplitter(network, i, true)]),
    ...Array.from({ length: network.arcCount }, (_, arc) => () => removeArc(network, arc)),
  ]);
  for (const move of moves) {
    if (performance.now() > end) return null;
    const candidate = move();
    if (candidate && candidate.splitters.length < network.splitters.length && passesQuickCheck(candidate, guarantee, rng, 60)) return candidate;
  }
  return null;
}
