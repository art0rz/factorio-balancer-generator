/**
 * A network plan is what the layout step needs: how many splitters of each kind to place, where
 * belts are named by colour. Belts of the same colour are interchangeable, which gives the layout
 * many more ways to succeed.
 */
import { findFault, passesQuickCheck } from './checker.ts';
import { type Guarantee, guaranteeOf, needsEvenInputs, type Requirement } from './flow.ts';
import { type Network, NONE, normalize, type Pair, type Splitter } from './network.ts';
import type { Rng } from './random.ts';

export interface SplitterKind {
  /** Colours of the two input belts, or -1 for an unused side. */
  in: Pair;
  out: Pair;
  count: number;
}

export interface NetworkPlan {
  inputs: number;
  outputs: number;
  guarantee: Guarantee;
  /** Also draws the same from every input. Left out when false. */
  evenInputs?: boolean;
  colours: number;
  inputColour: number;
  outputColour: number;
  kinds: SplitterKind[];
}

export const splitterCount = (plan: NetworkPlan) => plan.kinds.reduce((total, kind) => total + kind.count, 0);

/** Fewer splitters first; then fewer colours and kinds, which makes layouts much faster to find. */
export const difficulty = (plan: NetworkPlan) => splitterCount(plan) * 1e6 + plan.colours * 1e3 + plan.kinds.length;

/**
 * Up to this many splitters, finding interchangeable belts takes well under a second. Larger
 * networks are too large for the solver, which is what needs them most.
 */
const MAX_COLOURED_SPLITTERS = 40;

/** Randomly swaps belts that share a colour. */
export function rewire(network: Network, colours: readonly number[], rng: Rng): Network {
  const groups = new Map<number, number[]>();
  for (let arc = 0; arc < network.arcCount; arc++) groups.set(colours[arc], [...(groups.get(colours[arc]) ?? []), arc]);
  const swapped: number[] = [];
  for (const arcs of groups.values()) {
    const shuffled = rng.shuffle(arcs);
    arcs.forEach((arc, i) => (swapped[arc] = shuffled[i]));
  }
  const swap = (arc: number) => (arc === NONE ? NONE : swapped[arc]);
  return {
    ...network,
    splitters: network.splitters.map((s) => ({ in: [swap(s.in[0]), swap(s.in[1])], out: s.out })),
    outputs: network.outputs.map(swap),
  };
}

/**
 * Gives every belt its own colour, except that all inputs share one, and all outputs another: a
 * balancer treats every input alike, and every output.
 */
function ownColours(network: Network): number[] {
  const colours = Array.from({ length: network.arcCount }, (_, arc) => arc);
  for (const arc of network.inputs) colours[arc] = network.inputs[0];
  for (const arc of network.outputs) colours[arc] = network.outputs[0];
  return colours;
}

/** Finds interchangeable belts by merging colours for as long as random rewirings keep working. */
function findColours(network: Network, requirement: Requirement, rng: Rng): number[] {
  let colours = ownColours(network);

  const works = (candidate: number[]) => {
    for (let i = 0; i < 60; i++) {
      const rewired = rewire(network, candidate, rng);
      // A rewiring that strands a splitter would change the splitter count.
      if (normalize(rewired)?.splitters.length !== network.splitters.length) return false;
      if (!passesQuickCheck(rewired, requirement, rng, i < 5 ? 10 : 25)) return false;
    }
    return true;
  };
  const distinct = [...new Set(colours)];
  for (let i = 0; i < distinct.length; i++) {
    for (let j = i + 1; j < distinct.length; j++) {
      const merged = colours.map((colour) => (colour === distinct[j] ? distinct[i] : colour));
      if (!works(merged)) continue;
      colours = merged;
      distinct.splice(j--, 1);
    }
  }
  return colours.map((colour) => distinct.indexOf(colour));
}

export function planNetwork(network: Network, requirement: Requirement, rng: Rng): NetworkPlan {
  const own = ownColours(network);
  const distinct = [...new Set(own)];
  const colours =
    network.splitters.length <= MAX_COLOURED_SPLITTERS
      ? findColours(network, requirement, rng)
      : own.map((colour) => distinct.indexOf(colour));
  const pair = (arcs: Pair): Pair => {
    const [a, b] = arcs.map((arc) => (arc === NONE ? NONE : colours[arc]));
    return a <= b ? [a, b] : [b, a];
  };
  const kinds = new Map<string, SplitterKind>();
  for (const s of network.splitters) {
    const kind: SplitterKind = { in: pair(s.in), out: pair(s.out), count: 1 };
    const key = [...kind.in, ...kind.out].join();
    const existing = kinds.get(key);
    if (existing) existing.count++;
    else kinds.set(key, kind);
  }
  return {
    inputs: network.inputs.length,
    outputs: network.outputs.length,
    guarantee: guaranteeOf(requirement),
    ...(needsEvenInputs(requirement) && { evenInputs: true }),
    colours: Math.max(...colours) + 1,
    inputColour: colours[network.inputs[0]],
    outputColour: colours[network.outputs[0]],
    kinds: [...kinds.values()],
  };
}

/** Picks one network that the plan describes, by pairing up the belts of each colour at random. */
export function networkFromPlan(plan: NetworkPlan, rng: Rng): Network {
  for (let attempt = 0; attempt < 100; attempt++) {
    const unpaired = new Map<number, number[]>();
    let arcCount = 0;
    const start = (colour: number) => {
      if (colour === NONE) return NONE;
      unpaired.set(colour, [...(unpaired.get(colour) ?? []), arcCount]);
      return arcCount++;
    };
    const inputs = Array.from({ length: plan.inputs }, () => start(plan.inputColour));
    const splitters = plan.kinds.flatMap((kind) =>
      Array.from({ length: kind.count }, (): Splitter => ({ in: [...kind.in], out: [start(kind.out[0]), start(kind.out[1])] })),
    );
    for (const [colour, arcs] of unpaired) unpaired.set(colour, rng.shuffle(arcs));
    const finish = (colour: number) => (colour === NONE ? NONE : unpaired.get(colour)!.pop()!);
    for (const splitter of splitters) splitter.in = [finish(splitter.in[0]), finish(splitter.in[1])];
    const outputs = Array.from({ length: plan.outputs }, () => finish(plan.outputColour));
    const network = normalize({ arcCount, splitters, inputs, outputs });
    // Some pairings cut off a part of the network, and a few rare ones do not keep the guarantee.
    if (network?.splitters.length === splitterCount(plan) && !findFault(network, plan)) return network;
  }
  throw new Error(`The ${plan.inputs}→${plan.outputs} plan does not describe a working network`);
}
