/**
 * Steady-state flow through a splitter network, following Couëtoux, Gastaldi and Naves,
 * "The steady-states of splitter networks" (arXiv 2404.05472). Flow 1 is one full belt.
 */
import { NONE, type Network } from './network.ts';
import { createRng, type Rng } from './random.ts';

/**
 * - `balanced`: with every output open, all outputs get the same flow and no input is held back
 *   until the outputs are full.
 * - `throughput-unlimited`: also, total flow is always as high as the open inputs and outputs allow,
 *   whichever belts are blocked.
 */
export type Guarantee = 'balanced' | 'throughput-unlimited';

const SETTLED = 1e-12;
const TOLERANCE = 1e-6;
const MAX_ROUNDS = 20_000;

/**
 * Returns the flow on every arc for the given belt capacities (0 to 1).
 *
 * Each arc has an offer (what its producer could send) and an acceptance (what its consumer could
 * take). Starting from empty belts, offers only rise and acceptances only fall, so this settles.
 * Networks with loops can settle very slowly when supply and demand are almost equal. Returns null
 * if that takes too long.
 */
export function steadyState(network: Network, inputCapacity: readonly number[], outputCapacity: readonly number[]): Float64Array | null {
  return settle(network, inputCapacity, outputCapacity, () => false);
}

/**
 * Like `steadyState`, but also stops once `isDecided` is true for the offers so far. The offers at
 * the network's outputs only rise, so they can settle a question long before the rest is stable.
 */
function settle(network: Network, inputCapacity: readonly number[], outputCapacity: readonly number[], isDecided: (offer: Float64Array) => boolean): Float64Array | null {
  // One extra slot, at the end, stands in for unconnected ports: it offers and accepts nothing.
  const unused = network.arcCount;
  const offer = new Float64Array(unused + 1);
  const accept = new Float64Array(unused + 1).fill(1);
  accept[unused] = 0;
  network.inputs.forEach((arc, i) => (offer[arc] = inputCapacity[i]));
  network.outputs.forEach((arc, i) => (accept[arc] = outputCapacity[i]));
  const ports = network.splitters.map((s) => [...s.in, ...s.out].map((arc) => (arc === NONE ? unused : arc)));

  let change = 1;
  const update = (values: Float64Array, arc: number, value: number) => {
    if (arc === unused) return;
    const next = value > 1 ? 1 : value;
    const delta = Math.abs(next - values[arc]);
    if (delta > change) change = delta;
    values[arc] = next;
  };
  for (let round = 0; change > SETTLED; round++) {
    if (round > MAX_ROUNDS) return null;
    change = 0;
    for (const [a, b, c, d] of ports) {
      const offered = offer[a] + offer[b];
      const accepted = accept[c] + accept[d];
      const offerC = Math.max(offered / 2, offered - accept[d]);
      const offerD = Math.max(offered / 2, offered - accept[c]);
      const acceptA = Math.max(accepted / 2, accepted - offer[b]);
      const acceptB = Math.max(accepted / 2, accepted - offer[a]);
      update(offer, c, offerC);
      update(offer, d, offerD);
      update(accept, a, acceptA);
      update(accept, b, acceptB);
    }
    if (isDecided(offer)) break;
  }
  return offer.subarray(0, unused).map((value, arc) => Math.min(value, accept[arc]));
}

const near = (a: number, b: number) => Math.abs(a - b) < TOLERANCE;
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

function isBalancedFor(network: Network, inputCapacity: number[]): boolean {
  const { outputs } = network;
  const expected = Math.min(sum(inputCapacity), outputs.length) / outputs.length;
  const isAbove = (offer: Float64Array) => outputs.some((arc) => offer[arc] > expected + TOLERANCE);
  const isReached = (offer: Float64Array) => outputs.every((arc) => near(offer[arc], expected));
  const flow = settle(network, inputCapacity, outputs.map(() => 1), (offer) => isAbove(offer) || isReached(offer));
  return flow !== null && isReached(flow);
}

function hasFullThroughputFor(network: Network, inputCapacity: number[], outputCapacity: number[]): boolean {
  const { outputs } = network;
  const expected = Math.min(sum(inputCapacity), sum(outputCapacity));
  const isReached = (offer: Float64Array) => near(outputs.reduce((total, arc, i) => total + Math.min(offer[arc], outputCapacity[i]), 0), expected);
  const flow = settle(network, inputCapacity, outputCapacity, isReached);
  return flow !== null && isReached(flow);
}

/** Blocked, full or partly full belts, in a mix that tends to expose faults quickly. */
function randomCapacities(count: number, rng: Rng): number[] {
  return Array.from({ length: count }, () => {
    const kind = rng.next();
    return kind < 0.35 ? 0 : kind < 0.75 ? 1 : rng.next();
  });
}

/** Cheap test for rejecting bad candidates: full load, then random loads. */
export function passesQuickCheck(network: Network, guarantee: Guarantee, rng: Rng, samples: number): boolean {
  if (!isBalancedFor(network, network.inputs.map(() => 1))) return false;
  for (let i = 0; i < samples; i++) {
    const inputCapacity = randomCapacities(network.inputs.length, rng);
    if (!isBalancedFor(network, inputCapacity)) return false;
    if (guarantee === 'throughput-unlimited' && !hasFullThroughputFor(network, inputCapacity, randomCapacities(network.outputs.length, rng))) return false;
  }
  return true;
}

/** Most on/off belt combinations that `meetsGuarantee` will try one by one. */
const MAX_COMBINATIONS = 2 ** 16;

/**
 * Whether `meetsGuarantee` tries every on/off combination for a network of this size. Random loads
 * alone miss faults that only a few combinations expose.
 */
export function canTestEveryCombination(inputs: number, outputs: number, guarantee: Guarantee): boolean {
  return 2 ** (guarantee === 'balanced' ? inputs : inputs + outputs) <= MAX_COMBINATIONS;
}

/**
 * Tests a network against a guarantee: every on/off combination of belts when there are at most
 * 65,536, plus random partial loads. This is a numerical test, not a proof.
 */
export function meetsGuarantee(network: Network, guarantee: Guarantee, seed = 1): boolean {
  const rng = createRng(seed);
  const inputs = network.inputs.length;
  const outputs = network.outputs.length;
  const switches = (bits: number, count: number) => Array.from({ length: count }, (_, i) => Math.floor(bits / 2 ** i) % 2);

  if (!passesQuickCheck(network, guarantee, rng, 200)) return false;
  if (canTestEveryCombination(inputs, outputs, 'balanced')) {
    for (let on = 1; on < 2 ** inputs; on++) if (!isBalancedFor(network, switches(on, inputs))) return false;
  } else if (!passesQuickCheck(network, guarantee, rng, 2000)) return false;

  if (guarantee === 'balanced') return true;
  if (!canTestEveryCombination(inputs, outputs, guarantee)) return passesQuickCheck(network, guarantee, rng, 2000);
  for (let on = 1; on < 2 ** inputs; on++) {
    for (let open = 1; open < 2 ** outputs; open++) if (!hasFullThroughputFor(network, switches(on, inputs), switches(open, outputs))) return false;
  }
  return true;
}
