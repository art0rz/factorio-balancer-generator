/**
 * Splitter networks: which splitter feeds which, with no positions.
 *
 * An arc is one belt connection, identified by a number. It has one producer (a network input
 * or a splitter output) and one consumer (a network output or a splitter input).
 */

/** Marks a splitter port that has no belt attached. */
export const NONE = -1;

export type Pair = [number, number];

export interface Splitter {
  in: Pair;
  out: Pair;
}

export interface Network {
  arcCount: number;
  splitters: Splitter[];
  inputs: number[];
  outputs: number[];
}

class NetworkBuilder {
  arcCount = 0;
  readonly splitters: Splitter[] = [];

  arc(): number {
    return this.arcCount++;
  }

  splitter(a: number, b: number): Pair {
    const out: Pair = [this.arc(), this.arc()];
    this.splitters.push({ in: [a, b], out });
    return out;
  }
}

type Wiring = (builder: NetworkBuilder, wires: number[]) => number[];

/** Recursive butterfly: balanced, but loses throughput when some outputs are blocked. */
const butterfly: Wiring = (builder, wires) => {
  if (wires.length === 1) return wires;
  const half = wires.length / 2;
  const left = butterfly(builder, wires.slice(0, half));
  const right = butterfly(builder, wires.slice(half));
  return left.flatMap((wire, i) => builder.splitter(wire, right[i]));
};

/** Beneš network: balanced and throughput-unlimited. */
const benes: Wiring = (builder, wires) => {
  if (wires.length === 2) return builder.splitter(wires[0], wires[1]);
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < wires.length; i += 2) {
    const [a, b] = builder.splitter(wires[i], wires[i + 1]);
    left.push(a);
    right.push(b);
  }
  const top = benes(builder, left);
  const bottom = benes(builder, right);
  return top.flatMap((wire, i) => builder.splitter(wire, bottom[i]));
};

const WIRINGS = { butterfly, benes };
export type Construction = keyof typeof WIRINGS;

export interface BuildOptions {
  construction: Construction;
  /** Power of two, at least max(inputs, outputs). */
  width: number;
  /** Reorders the ports, which decides where spare outputs are looped back to. */
  order?: (ports: number[]) => number[];
}

/**
 * Builds a power-of-two network and loops spare outputs back into spare inputs.
 * The result is only a candidate: looping can break balancing, so it must be checked.
 */
export function buildNetwork(inputs: number, outputs: number, options: BuildOptions): Network | null {
  const { construction, width, order = (ports) => ports } = options;
  const builder = new NetworkBuilder();
  const wires = Array.from({ length: width }, () => builder.arc());
  const ends = order(WIRINGS[construction](builder, wires));
  const starts = order(wires);
  const spareStarts = starts.slice(inputs);
  const replacement = new Map<number, number>();
  ends.slice(outputs).forEach((arc, i) => replacement.set(arc, spareStarts[i] ?? NONE));
  return normalize({
    arcCount: builder.arcCount,
    splitters: builder.splitters.map((s) => ({
      in: s.in,
      out: s.out.map((arc) => replacement.get(arc) ?? arc) as Pair,
    })),
    inputs: starts.slice(0, inputs),
    outputs: ends.slice(0, outputs),
  });
}

/**
 * The universal network from the paper (definitions 4.6 and 4.8): proven to balance every size and
 * every load, but several times larger than what usually works. Each input is split over two
 * halves. Each half is a Beneš network of twice the width, with every second output looped back.
 */
export function buildUniversalNetwork(inputs: number, outputs: number): Network {
  let width = 2;
  while (width < Math.max(inputs, outputs)) width *= 2;
  const builder = new NetworkBuilder();
  const starts = Array.from({ length: width }, () => builder.arc());
  const halves = starts.map((arc) => builder.splitter(arc, NONE));
  const merged = [0, 1].map((half) => {
    const loops = starts.map(() => builder.arc());
    const ends = benes(
      builder,
      halves.flatMap((pair, i) => [pair[half], loops[i]]),
    );
    for (const { out } of builder.splitters) {
      for (const side of [0, 1]) {
        const end = ends.indexOf(out[side]);
        if (end % 2 === 1) out[side] = loops[(end - 1) / 2];
      }
    }
    return ends.filter((_, i) => i % 2 === 0);
  });
  const ends = starts.map((_, i) => {
    const [end] = builder.splitter(merged[0][i], merged[1][i]);
    builder.splitters.at(-1)!.out[1] = NONE;
    return end;
  });
  const unused = new Set([...starts.slice(inputs), ...ends.slice(outputs)]);
  const keep = (pair: Pair) => pair.map((arc) => (unused.has(arc) ? NONE : arc)) as Pair;
  return normalize({
    arcCount: builder.arcCount,
    splitters: builder.splitters.map((s) => ({ in: keep(s.in), out: keep(s.out) })),
    inputs: starts.slice(0, inputs),
    outputs: ends.slice(0, outputs),
  })!;
}

/** Feeds the outputs of the first network into the inputs of the second. */
export function connectInSeries(first: Network, second: Network): Network | null {
  const shift = (arc: number) => {
    if (arc === NONE) return NONE;
    const input = second.inputs.indexOf(arc);
    return input >= 0 ? first.outputs[input] : arc + first.arcCount;
  };
  return normalize({
    arcCount: first.arcCount + second.arcCount,
    splitters: [
      ...first.splitters,
      ...second.splitters.map((s): Splitter => ({ in: [shift(s.in[0]), shift(s.in[1])], out: [shift(s.out[0]), shift(s.out[1])] })),
    ],
    inputs: first.inputs,
    outputs: second.outputs.map(shift),
  });
}

/** Swaps the direction of every belt, so inputs become outputs. */
export function reverseNetwork(network: Network): Network {
  return {
    arcCount: network.arcCount,
    splitters: network.splitters.map((s) => ({ in: [...s.out], out: [...s.in] })),
    inputs: [...network.outputs],
    outputs: [...network.inputs],
  };
}

/** Removes a splitter, joining its inputs straight (or crossed) to its outputs. */
export function removeSplitter(network: Network, index: number, crossed: boolean): Network | null {
  const removed = network.splitters[index];
  const splitters = network.splitters.filter((_, i) => i !== index).map(cloneSplitter);
  const outputs = [...network.outputs];
  const targets: Pair = crossed ? [removed.out[1], removed.out[0]] : [...removed.out];
  for (const side of [0, 1]) {
    let from = removed.in[side];
    const to = targets[side];
    if (from === to) from = NONE; // The splitter fed itself.
    joinArcs(splitters, outputs, from, to);
    // Joining may have renamed the arc that the other side still refers to.
    if (removed.in[1 - side] === to) removed.in = side === 0 ? [removed.in[0], from] : [from, removed.in[1]];
  }
  return normalize({ arcCount: network.arcCount, splitters, inputs: [...network.inputs], outputs });
}

/** Cuts one belt, leaving both of its ends unconnected. */
export function removeArc(network: Network, arc: number): Network | null {
  if (network.inputs.includes(arc) || network.outputs.includes(arc)) return null;
  const cut = (pair: Pair): Pair => [pair[0] === arc ? NONE : pair[0], pair[1] === arc ? NONE : pair[1]];
  return normalize({ ...network, splitters: network.splitters.map((s) => ({ in: cut(s.in), out: cut(s.out) })) });
}

const cloneSplitter = (s: Splitter): Splitter => ({ in: [...s.in], out: [...s.out] });

/** Makes the consumer of arc `to` consume `from` instead. */
function joinArcs(splitters: Splitter[], outputs: number[], from: number, to: number): void {
  if (to === NONE) return;
  for (const s of splitters) {
    if (s.in[0] === to) s.in[0] = from;
    if (s.in[1] === to) s.in[1] = from;
  }
  outputs.forEach((arc, i) => {
    if (arc === to) outputs[i] = from;
  });
}

/**
 * Removes everything that carries no flow or makes no decision: half-connected belts,
 * splitters with one belt in and one out, and parts no input can reach.
 * Returns null when an input or output is cut off, or an input runs straight to an output.
 */
export function normalize(network: Network): Network | null {
  const splitters = network.splitters.map(cloneSplitter);
  const inputs = [...network.inputs];
  const outputs = [...network.outputs];

  for (let changed = true; changed; ) {
    changed = false;

    const reached = reachableArcs(splitters, inputs);
    const consumed = new Set([...outputs, ...splitters.flatMap((s) => s.in)]);
    for (const s of splitters) {
      for (const side of [0, 1]) {
        if (s.in[side] !== NONE && !reached.has(s.in[side])) {
          s.in[side] = NONE;
          changed = true;
        }
        if (s.out[side] !== NONE && !(reached.has(s.out[side]) && consumed.has(s.out[side]))) {
          s.out[side] = NONE;
          changed = true;
        }
      }
    }
    if (inputs.some((arc) => !consumed.has(arc)) || outputs.some((arc) => !reached.has(arc))) return null;

    const index = splitters.findIndex(
      (s) => countConnected(s.in) === 0 || countConnected(s.out) === 0 || (countConnected(s.in) === 1 && countConnected(s.out) === 1),
    );
    if (index >= 0) {
      const [removed] = splitters.splice(index, 1);
      const from = Math.max(...removed.in);
      const to = Math.max(...removed.out);
      if (from !== NONE && to !== NONE) joinArcs(splitters, outputs, from === to ? NONE : from, to);
      changed = true;
    }
  }
  if (inputs.some((arc) => outputs.includes(arc))) return null;

  const ids = new Map<number, number>([[NONE, NONE]]);
  const id = (arc: number) => {
    if (!ids.has(arc)) ids.set(arc, ids.size - 1);
    return ids.get(arc)!;
  };
  const renamed: Network = {
    inputs: inputs.map(id),
    splitters: splitters.map((s) => ({ in: s.in.map(id) as Pair, out: s.out.map(id) as Pair })),
    outputs: outputs.map(id),
    arcCount: 0,
  };
  renamed.arcCount = ids.size - 1;
  return renamed;
}

const countConnected = (pair: Pair) => Number(pair[0] !== NONE) + Number(pair[1] !== NONE);

function reachableArcs(splitters: Splitter[], inputs: number[]): Set<number> {
  const reached = new Set(inputs);
  for (let size = -1; size !== reached.size; ) {
    size = reached.size;
    for (const s of splitters) {
      if (s.in.some((arc) => reached.has(arc))) for (const arc of s.out) if (arc !== NONE) reached.add(arc);
    }
  }
  return reached;
}
