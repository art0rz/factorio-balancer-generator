/**
 * What the drawing needs to know about a layout beyond its entities: which belt of the network every
 * tile carries, how much flows on it, and what to light up when the reader points at something.
 */
import { type Entity, type Layout, type Network, steadyState, traceLayout } from '@factorio-balancer/core';

export interface Analysis {
  network: Network;
  /** The arc of every used belt and tunnel piece. */
  arcOf: Map<Entity, number>;
  /** The index of every splitter in `network.splitters`. */
  splitterOf: Map<Entity, number>;
  /** Per arc: the splitter that it feeds, or -1 for an output. */
  consumer: Int32Array;
  /** Per arc: the splitter that feeds it, or -1 for an input. */
  producer: Int32Array;
}

/** What every input supplies, in full belts from 0 to 1, and which outputs are open. The reader sets them. */
export interface Switches {
  inputs: number[];
  outputs: boolean[];
}

/** Arcs and splitters to light up; everything else is dimmed. */
export interface Highlight {
  arcs: Set<number>;
  splitters: Set<number>;
}

/** What the reader points at: something in the layout, or in the network view. */
export type Target =
  | { kind: 'entity'; entity: Entity }
  | { kind: 'input'; index: number }
  | { kind: 'output'; index: number }
  | { kind: 'splitter'; index: number }
  | { kind: 'arc'; index: number };

export function analyse(layout: Layout): Analysis {
  const { network, arcOf, splitterOf } = traceLayout(layout);
  const consumer = new Int32Array(network.arcCount).fill(-1);
  const producer = new Int32Array(network.arcCount).fill(-1);
  network.splitters.forEach(({ in: from, out }, splitter) => {
    for (const arc of from) if (arc >= 0) consumer[arc] = splitter;
    for (const arc of out) if (arc >= 0) producer[arc] = splitter;
  });
  return { network, arcOf, splitterOf, consumer, producer };
}

export const allOn = ({ network }: Analysis): Switches => ({
  inputs: network.inputs.map(() => 1),
  outputs: network.outputs.map(() => true),
});

/** The flow on every arc, in full belts, or null if it does not settle. */
export function flowOf({ network }: Analysis, { inputs, outputs }: Switches): Float64Array | null {
  return steadyState(
    network,
    inputs,
    outputs.map((open) => (open ? 1 : 0)),
  );
}

/**
 * - An input or a belt: everything its items can reach.
 * - An output: everything its items can come from.
 * - A splitter: the belts that go in and out.
 */
export function highlightOf(analysis: Analysis, target: Target): Highlight | null {
  const { network, arcOf, splitterOf } = analysis;
  if (target.kind === 'input') return follow(analysis, network.inputs[target.index], 'down');
  if (target.kind === 'output') return follow(analysis, network.outputs[target.index], 'up');
  if (target.kind === 'arc') return follow(analysis, target.index, 'down');
  const splitter = target.kind === 'splitter' ? target.index : splitterOf.get(target.entity);
  if (splitter !== undefined) {
    const { in: from, out } = network.splitters[splitter];
    return { arcs: new Set([...from, ...out].filter((arc) => arc >= 0)), splitters: new Set([splitter]) };
  }
  const arc = target.kind === 'entity' ? arcOf.get(target.entity) : undefined;
  return arc === undefined ? null : follow(analysis, arc, 'down');
}

function follow({ network, consumer, producer }: Analysis, start: number, way: 'down' | 'up'): Highlight {
  const arcs = new Set<number>();
  const splitters = new Set<number>();
  const waiting = [start];
  for (let arc = waiting.pop(); arc !== undefined; arc = waiting.pop()) {
    if (arcs.has(arc)) continue;
    arcs.add(arc);
    const splitter = way === 'down' ? consumer[arc] : producer[arc];
    if (splitter < 0) continue;
    splitters.add(splitter);
    const { in: from, out } = network.splitters[splitter];
    for (const next of way === 'down' ? out : from) if (next >= 0) waiting.push(next);
  }
  return { arcs, splitters };
}

/** A short description of the flow, such as "3 of 4 full belts go through. Every output gets 75%." */
export function describeFlow(analysis: Analysis, switches: Switches, flow: Float64Array | null): string {
  if (!flow) return 'The flow does not settle for these belts.';
  const { network } = analysis;
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  const supplied = switches.inputs.reduce((sum, supply) => sum + supply, 0);
  const total = network.outputs.reduce((sum, arc) => sum + flow[arc], 0);
  const open = network.outputs.filter((_, i) => switches.outputs[i]).map((arc) => flow[arc]);
  const through = `${formatBelts(total)} of ${formatBelts(supplied)} full belt${supplied === 1 ? '' : 's'} go${formatBelts(total) === '1' ? 'es' : ''} through.`;
  if (open.length === 0) return `${through} Every output is blocked.`;
  const [least, most] = [Math.min(...open), Math.max(...open)];
  const shares =
    most - least < 0.005
      ? `${open.length === network.outputs.length ? 'Every' : 'Every open'} output gets ${percent(most)}.`
      : `Open outputs get ${percent(least)} to ${percent(most)}.`;
  return `${through} ${shares}`;
}

/** Up to two decimals, without trailing zeros: 1, 1.5 or 0.33. */
const formatBelts = (value: number) => String(Math.round(value * 100) / 100);
