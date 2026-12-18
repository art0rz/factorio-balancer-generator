/**
 * Steady-state flow through a splitter network, following Couëtoux, Gastaldi and Naves,
 * "The steady-states of splitter networks" (arXiv 2404.05472). Flow 1 is one full belt.
 */
import { type Network, NONE, reverseNetwork } from './network.ts';
import { createRng, type Rng } from './random.ts';

/**
 * From weakest to strongest:
 * - `even-outputs`: with every output open, all outputs get the same flow. With every input full,
 *   that is a full belt each; with some inputs empty, it can be less than they supply.
 * - `balanced`: also, no input is held back until the outputs are full.
 * - `throughput-unlimited`: also, total flow is always as high as the open inputs and outputs allow,
 *   whichever belts are blocked.
 */
export const GUARANTEES = ['even-outputs', 'balanced', 'throughput-unlimited'] as const;
export type Guarantee = (typeof GUARANTEES)[number];

/** Whether a network that meets `stronger` also meets `weaker`. */
export const implies = (stronger: Guarantee, weaker: Guarantee) => GUARANTEES.indexOf(stronger) >= GUARANTEES.indexOf(weaker);

/** What draws evenly from every input means for a guarantee, with every belt turned around. */
export const reversedGuarantee = (guarantee: Guarantee): Guarantee => (guarantee === 'even-outputs' ? 'even-outputs' : 'balanced');

/**
 * What a network must do: meet its guarantee and, with `evenInputs`, also draw the same from every
 * input when the outputs are backed up. A guarantee alone means no even inputs.
 */
export type Requirement = Guarantee | { guarantee: Guarantee; evenInputs?: boolean | undefined };

export const guaranteeOf = (requirement: Requirement): Guarantee => (typeof requirement === 'string' ? requirement : requirement.guarantee);
export const needsEvenInputs = (requirement: Requirement): boolean => typeof requirement !== 'string' && requirement.evenInputs === true;

const SETTLED = 1e-12;
const TOLERANCE = 1e-6;
const MAX_ROUNDS = 20_000;

/**
 * Simulates one network under different loads. Checks run this many times, so it reuses flat arrays
 * instead of creating anything per load. assembly/checker.ts has a faster copy for the search. Keep
 * the two equal; the tests compare them.
 *
 * Each arc has an offer (what its producer could send) and an acceptance (what its consumer could
 * take). Starting from empty belts, offers only rise and acceptances only fall, so this settles.
 * Networks with loops can settle very slowly when supply and demand are almost equal.
 */
class Simulation {
  /** Capacity of every input and output belt, 0 to 1. Set these before a run. */
  readonly supply: Float64Array;
  readonly demand: Float64Array;
  private readonly inputs: Int32Array;
  private readonly outputs: Int32Array;
  /** Four arcs per splitter: both inputs, then both outputs. */
  private readonly ports: Int32Array;
  private readonly offer: Float64Array;
  private readonly accept: Float64Array;

  constructor({ arcCount, splitters, inputs, outputs }: Network) {
    this.supply = new Float64Array(inputs.length);
    this.demand = new Float64Array(outputs.length);
    this.inputs = Int32Array.from(inputs);
    this.outputs = Int32Array.from(outputs);
    // One extra slot, at the end, stands in for unconnected ports: it offers and accepts nothing.
    this.offer = new Float64Array(arcCount + 1);
    this.accept = new Float64Array(arcCount + 1);
    this.ports = Int32Array.from(
      splitters.flatMap((splitter) => [...splitter.in, ...splitter.out]),
      (arc) => (arc === NONE ? arcCount : arc),
    );
  }

  /** The flow on every arc once nothing changes any more, or null if that takes too long. */
  settle(): Float64Array | null {
    this.reset();
    for (let round = 0; this.step() > SETTLED; round++) if (round >= MAX_ROUNDS) return null;
    return this.offer.subarray(0, -1).map((value, arc) => Math.min(value, this.accept[arc]));
  }

  // The checks below stop as soon as the offers at the outputs settle the question. Those only
  // rise, so that can be long before the rest is stable.

  /** Whether all outputs, which must be fully open, get the same share of the supply. */
  isBalanced(): boolean {
    const { offer, outputs } = this;
    const expected = Math.min(sum(this.supply), outputs.length) / outputs.length;
    this.reset();
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const change = this.step();
      let isReached = true;
      for (let i = 0; i < outputs.length; i++) {
        const missing = expected - offer[outputs[i]];
        if (missing < -TOLERANCE) return false;
        if (missing >= TOLERANCE) isReached = false;
      }
      if (isReached) return true;
      if (change <= SETTLED) return false;
    }
    return false;
  }

  /** Whether all outputs, which must be fully open, get the same flow once nothing changes any more. */
  hasEvenOutputs(): boolean {
    const { offer, outputs } = this;
    this.reset();
    for (let round = 0; this.step() > SETTLED; round++) if (round >= MAX_ROUNDS) return false;
    let least = Infinity;
    let most = -Infinity;
    for (let i = 0; i < outputs.length; i++) {
      least = Math.min(least, offer[outputs[i]]);
      most = Math.max(most, offer[outputs[i]]);
    }
    return most - least < TOLERANCE;
  }

  /** The balance part of a guarantee, for the current supply with every output open. */
  isEven(guarantee: Guarantee): boolean {
    return guarantee === 'even-outputs' ? this.hasEvenOutputs() : this.isBalanced();
  }

  /** Whether the total flow is as high as the supply and demand allow. */
  hasFullThroughput(): boolean {
    const { offer, outputs, demand } = this;
    const expected = Math.min(sum(this.supply), sum(demand));
    this.reset();
    for (let round = 0; round <= MAX_ROUNDS; round++) {
      const change = this.step();
      let total = 0;
      for (let i = 0; i < outputs.length; i++) total += Math.min(offer[outputs[i]], demand[i]);
      if (Math.abs(total - expected) < TOLERANCE) return true;
      if (change <= SETTLED) return false;
    }
    return false;
  }

  private reset(): void {
    const { offer, accept, inputs, outputs, supply, demand } = this;
    offer.fill(0);
    accept.fill(1);
    accept[accept.length - 1] = 0;
    for (let i = 0; i < inputs.length; i++) offer[inputs[i]] = supply[i];
    for (let i = 0; i < outputs.length; i++) accept[outputs[i]] = demand[i];
  }

  /** Updates every splitter once. Returns the largest change. */
  private step(): number {
    const { offer, accept, ports } = this;
    const unused = offer.length - 1;
    let change = 0;
    for (let port = 0; port < ports.length; port += 4) {
      const a = ports[port];
      const b = ports[port + 1];
      const c = ports[port + 2];
      const d = ports[port + 3];
      const offerA = offer[a];
      const offerB = offer[b];
      const acceptC = accept[c];
      const acceptD = accept[d];
      const offered = offerA + offerB;
      const accepted = acceptC + acceptD;
      // An even split, or more to one side if the other cannot take its half.
      if (c !== unused) {
        const next = Math.min(1, Math.max(offered / 2, offered - acceptD));
        change = Math.max(change, next - offer[c]);
        offer[c] = next;
      }
      if (d !== unused) {
        const next = Math.min(1, Math.max(offered / 2, offered - acceptC));
        change = Math.max(change, next - offer[d]);
        offer[d] = next;
      }
      if (a !== unused) {
        const next = Math.min(1, Math.max(accepted / 2, accepted - offerB));
        change = Math.max(change, accept[a] - next);
        accept[a] = next;
      }
      if (b !== unused) {
        const next = Math.min(1, Math.max(accepted / 2, accepted - offerA));
        change = Math.max(change, accept[b] - next);
        accept[b] = next;
      }
    }
    return change;
  }
}

function sum(values: Float64Array): number {
  let total = 0;
  for (let i = 0; i < values.length; i++) total += values[i];
  return total;
}

/**
 * Returns the flow on every arc for the given belt capacities (0 to 1). Returns null if the network
 * takes too long to settle.
 */
export function steadyState(network: Network, inputCapacity: readonly number[], outputCapacity: readonly number[]): Float64Array | null {
  const simulation = new Simulation(network);
  simulation.supply.set(inputCapacity);
  simulation.demand.set(outputCapacity);
  return simulation.settle();
}

/** Blocked, full or partly full belts, in a mix that tends to expose faults quickly. */
export function setRandom(capacities: Float64Array, rng: Rng): void {
  for (let i = 0; i < capacities.length; i++) {
    const kind = rng.next();
    capacities[i] = kind < 0.35 ? 0 : kind < 0.75 ? 1 : rng.next();
  }
}

/** Opens the belts whose bit is set, and blocks the others. */
function setSwitches(capacities: Float64Array, bits: number): void {
  for (let i = 0; i < capacities.length; i++) capacities[i] = (bits >> i) & 1;
}

/** Tests the full load, then random ones. */
function passesRandomLoads(simulation: Simulation, guarantee: Guarantee, rng: Rng, samples: number): boolean {
  const { supply, demand } = simulation;
  supply.fill(1);
  demand.fill(1);
  if (!simulation.isBalanced()) return false;
  for (let i = 0; i < samples; i++) {
    setRandom(supply, rng);
    demand.fill(1);
    if (!simulation.isEven(guarantee)) return false;
    if (guarantee !== 'throughput-unlimited') continue;
    setRandom(demand, rng);
    if (!simulation.hasFullThroughput()) return false;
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
  return 2 ** (guarantee === 'throughput-unlimited' ? inputs + outputs : inputs) <= MAX_COMBINATIONS;
}

/**
 * Whether, with every input full, each input gives the same flow whichever outputs are blocked.
 * Splitters treat their inputs as they treat their outputs, so this is balance with every belt
 * turned around.
 */
export function drawsEvenly(network: Network, seed = 1, guarantee: Guarantee = 'balanced'): boolean {
  return meetsGuarantee(reverseNetwork(network), reversedGuarantee(guarantee), seed);
}

/**
 * Tests a network against a requirement: every on/off combination of belts when there are at most
 * 65,536, plus random partial loads. This is a numerical test, not a proof.
 */
export function meetsGuarantee(network: Network, requirement: Requirement, seed = 1): boolean {
  const guarantee = guaranteeOf(requirement);
  if (needsEvenInputs(requirement) && !drawsEvenly(network, seed, guarantee)) return false;
  const rng = createRng(seed);
  const inputs = network.inputs.length;
  const outputs = network.outputs.length;
  const simulation = new Simulation(network);
  const { supply, demand } = simulation;

  const canTestEveryInput = canTestEveryCombination(inputs, outputs, 'balanced');
  if (!passesRandomLoads(simulation, guarantee, rng, canTestEveryInput ? 200 : 2200)) return false;
  if (canTestEveryInput) {
    demand.fill(1);
    for (let on = 1; on < 2 ** inputs; on++) {
      setSwitches(supply, on);
      if (!simulation.isEven(guarantee)) return false;
    }
  }
  if (guarantee !== 'throughput-unlimited') return true;
  if (!canTestEveryCombination(inputs, outputs, guarantee)) return passesRandomLoads(simulation, guarantee, rng, 2000);
  for (let on = 1; on < 2 ** inputs; on++) {
    setSwitches(supply, on);
    for (let open = 1; open < 2 ** outputs; open++) {
      setSwitches(demand, open);
      if (!simulation.hasFullThroughput()) return false;
    }
  }
  return true;
}
