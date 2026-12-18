/**
 * Finds out quickly whether a candidate network works, by testing several loads at once. The search
 * uses this; `meetsGuarantee` in flow.ts makes the same tests one by one to judge the final result.
 */

import { CHECKER } from './assembly.generated.ts';
import { loadAssembly } from './assembly.ts';
import {
  canTestEveryCombination,
  type Guarantee,
  guaranteeOf,
  needsEvenInputs,
  type Requirement,
  reversedGuarantee,
  setRandom,
} from './flow.ts';
import { type Network, NONE, reverseNetwork } from './network.ts';
import { createRng, type Rng } from './random.ts';

/** See assembly/checker.ts. */
interface Exports {
  memory: WebAssembly.Memory;
  init(arcs: number, splitters: number, inputs: number, outputs: number): void;
  portsAt(): number;
  inputsAt(): number;
  outputsAt(): number;
  loadsAt(): number;
  testLoads(count: number, mode: number): number;
  testSwitches(mode: number): number;
}

/** Belt capacities under which a network does not do what it should. */
export interface Fault {
  supply: Float64Array;
  demand: Float64Array;
  broken: Check;
  /** A load of the network with every belt turned around, see `drawsEvenly`. */
  reversed: boolean;
}

/** What a load tests, as numbered in assembly/checker.ts. */
type Check = 'balance' | 'throughput' | 'even-outputs';
const MODES: Record<Check, number> = { balance: 0, throughput: 1, 'even-outputs': 2 };
/** How the balance part of a guarantee is tested. */
const balanceCheck = (guarantee: Guarantee): Check => (guarantee === 'even-outputs' ? 'even-outputs' : 'balance');

/** Loads tested at the same time, and the most that fit in one call. */
const LANES = 8;
const MAX_LOADS = 64;

const createInstance = loadAssembly<Exports>(CHECKER);
let wasm: Exports | null = null;

/** Puts a network in the memory that all checks share. Use one at a time, without awaiting in between. */
class LoadedNetwork {
  /** Per load: the supply of every input, then the demand of every output. */
  private readonly loads: Float64Array;
  private readonly inputs: number;
  private readonly size: number;
  private readonly wasm: Exports;

  constructor({ arcCount, splitters, inputs, outputs }: Network) {
    this.wasm = wasm ??= createInstance();
    this.inputs = inputs.length;
    this.size = inputs.length + outputs.length;
    this.wasm.init(arcCount, splitters.length, inputs.length, outputs.length);
    const { buffer } = this.wasm.memory;
    const ports = new Int32Array(buffer, this.wasm.portsAt(), splitters.length * 4);
    splitters.forEach((splitter, i) => {
      for (let side = 0; side < 2; side++) {
        ports[i * 4 + side] = splitter.in[side] === NONE ? arcCount : splitter.in[side];
        ports[i * 4 + 2 + side] = splitter.out[side] === NONE ? arcCount : splitter.out[side];
      }
    });
    new Int32Array(buffer, this.wasm.inputsAt(), inputs.length).set(inputs);
    new Int32Array(buffer, this.wasm.outputsAt(), outputs.length).set(outputs);
    this.loads = new Float64Array(buffer, this.wasm.loadsAt(), MAX_LOADS * this.size);
  }

  supply(load: number): Float64Array {
    return this.loads.subarray(load * this.size, load * this.size + this.inputs);
  }

  demand(load: number): Float64Array {
    return this.loads.subarray(load * this.size + this.inputs, (load + 1) * this.size);
  }

  /** Returns one of the first `count` loads that goes wrong. */
  testLoads(count: number, broken: Check): Fault | null {
    const load = this.wasm.testLoads(count, MODES[broken]);
    return load < 0 ? null : { supply: this.supply(load).slice(), demand: this.demand(load).slice(), broken, reversed: false };
  }

  /** Tests every on/off combination, with all outputs open when testing the balance. */
  testSwitches(broken: Check): Fault | null {
    const combination = this.wasm.testSwitches(MODES[broken]);
    if (combination < 0) return null;
    const bits = Float64Array.from({ length: this.size }, (_, i) =>
      i >= this.inputs && broken !== 'throughput' ? 1 : (combination >> i) & 1,
    );
    return { supply: bits.slice(0, this.inputs), demand: bits.slice(this.inputs), broken, reversed: false };
  }

  /** Tests the full load, then random ones. Bad networks often fail early, so it starts with few. */
  testRandomLoads(guarantee: Guarantee, rng: Rng, samples: number): Fault | null {
    const balance = balanceCheck(guarantee);
    this.supply(0).fill(1);
    this.demand(0).fill(1);
    // The full load must always be balanced; below, it is tested with the others.
    const full = balance === 'balance' ? null : this.testLoads(1, 'balance');
    if (full) return full;
    let count = 1;
    let most = LANES;
    for (let left = samples; left > 0 || count > 0; count = 0, most = MAX_LOADS) {
      for (; count < most && left > 0; count++, left--) {
        setRandom(this.supply(count), rng);
        if (guarantee === 'throughput-unlimited') setRandom(this.demand(count), rng);
      }
      const fault = guarantee === 'throughput-unlimited' ? this.testLoads(count, 'throughput') : null;
      if (fault) return fault;
      for (let load = 0; load < count; load++) this.demand(load).fill(1);
      const imbalance = this.testLoads(count, balance);
      if (imbalance) return imbalance;
    }
    return null;
  }
}

/** Whether a network fails under any of these loads, which made similar networks fail. */
export function hasFault(network: Network, faults: readonly Fault[]): boolean {
  const failsAny = (reversed: boolean, broken: Check) => {
    const relevant = faults.filter((fault) => fault.reversed === reversed && fault.broken === broken);
    if (relevant.length === 0) return false;
    const loaded = new LoadedNetwork(reversed ? reverseNetwork(network) : network);
    for (let first = 0; first < relevant.length; first += MAX_LOADS) {
      const batch = relevant.slice(first, first + MAX_LOADS);
      batch.forEach(({ supply, demand }, load) => {
        loaded.supply(load).set(supply);
        loaded.demand(load).set(demand);
      });
      if (loaded.testLoads(batch.length, broken)) return true;
    }
    return false;
  };
  return [false, true].some((reversed) => (Object.keys(MODES) as Check[]).some((broken) => failsAny(reversed, broken)));
}

/** Cheap test for rejecting bad candidates: full load, then random loads. */
export function passesQuickCheck(network: Network, requirement: Requirement, rng: Rng, samples: number): boolean {
  const guarantee = guaranteeOf(requirement);
  if (new LoadedNetwork(network).testRandomLoads(guarantee, rng, samples)) return false;
  return (
    !needsEvenInputs(requirement) || !new LoadedNetwork(reverseNetwork(network)).testRandomLoads(reversedGuarantee(guarantee), rng, samples)
  );
}

/** Like `meetsGuarantee`, but much faster. Returns a load that goes wrong, or null if there is none. */
export function findFault(network: Network, requirement: Requirement, seed = 1): Fault | null {
  const guarantee = guaranteeOf(requirement);
  const fault = findGuaranteeFault(network, guarantee, seed);
  if (fault || !needsEvenInputs(requirement)) return fault;
  const reversed = findGuaranteeFault(reverseNetwork(network), reversedGuarantee(guarantee), seed);
  return reversed && { ...reversed, reversed: true };
}

function findGuaranteeFault(network: Network, guarantee: Guarantee, seed: number): Fault | null {
  const rng = createRng(seed);
  const { inputs, outputs } = network;
  const loaded = new LoadedNetwork(network);
  const canTestEveryInput = canTestEveryCombination(inputs.length, outputs.length, 'balanced');
  const fault =
    loaded.testRandomLoads(guarantee, rng, canTestEveryInput ? 200 : 2200) ??
    (canTestEveryInput ? loaded.testSwitches(balanceCheck(guarantee)) : null);
  if (fault || guarantee !== 'throughput-unlimited') return fault;
  return canTestEveryCombination(inputs.length, outputs.length, guarantee)
    ? loaded.testSwitches('throughput')
    : loaded.testRandomLoads(guarantee, rng, 2000);
}
