/**
 * Places a network as a layered diagram: inputs at the top, outputs at the bottom, and every splitter
 * a layer below the deepest splitter that feeds it. Belts that loop back up are drawn apart, and the
 * order within layers is chosen to cross fewer belts.
 */
import type { Network } from '@factorio-balancer/core';

export type Node = { kind: 'input' | 'output' | 'splitter'; index: number };

export interface Edge {
  arc: number;
  from: number;
  to: number;
  /** Which side of a splitter the belt leaves or enters; 0 for inputs and outputs. */
  fromSide: number;
  toSide: number;
  /** Loops back to an earlier layer. */
  back: boolean;
}

export interface Arrangement {
  /** Inputs first, then splitters, then outputs. */
  nodes: Node[];
  /** Per node: its layer and its place in it, counted from 0. */
  layer: number[];
  slot: number[];
  layers: number[][];
  edges: Edge[];
}

/** Rounds of reordering, each down then up. More rarely helps. */
const SWEEPS = 6;

export function arrange(network: Network): Arrangement {
  const { inputs, outputs, splitters } = network;
  const nodes: Node[] = [
    ...inputs.map((_, index) => ({ kind: 'input' as const, index })),
    ...splitters.map((_, index) => ({ kind: 'splitter' as const, index })),
    ...outputs.map((_, index) => ({ kind: 'output' as const, index })),
  ];
  const splitterNode = (splitter: number) => inputs.length + splitter;
  const outputNode = (output: number) => inputs.length + splitters.length + output;

  // Where every arc starts and ends.
  const start = new Map<number, [number, number]>();
  const end = new Map<number, [number, number]>();
  inputs.forEach((arc, i) => start.set(arc, [i, 0]));
  outputs.forEach((arc, i) => end.set(arc, [outputNode(i), 0]));
  splitters.forEach(({ in: from, out }, s) => {
    from.forEach((arc, side) => arc >= 0 && end.set(arc, [splitterNode(s), side]));
    out.forEach((arc, side) => arc >= 0 && start.set(arc, [splitterNode(s), side]));
  });
  const edges: Edge[] = [];
  for (const [arc, [from, fromSide]] of start) {
    const target = end.get(arc);
    if (target) edges.push({ arc, from, to: target[0], fromSide, toSide: target[1], back: false });
  }
  edges.sort((a, b) => a.arc - b.arc);
  const leaving = nodes.map((): Edge[] => []);
  const entering = nodes.map((): Edge[] => []);
  for (const edge of edges) {
    leaving[edge.from].push(edge);
    entering[edge.to].push(edge);
  }

  // A search from the inputs finds the belts that loop back, and an order for the rest.
  const state = new Uint8Array(nodes.length); // 0 new, 1 on the path, 2 done
  const finished: number[] = [];
  const visit = (root: number) => {
    const stack: [number, number][] = [[root, 0]];
    state[root] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const edge = leaving[top[0]][top[1]++];
      if (!edge) {
        state[top[0]] = 2;
        finished.push(top[0]);
        stack.pop();
      } else if (state[edge.to] === 1) edge.back = true;
      else if (state[edge.to] === 0) {
        state[edge.to] = 1;
        stack.push([edge.to, 0]);
      }
    }
  };
  for (let node = 0; node < nodes.length; node++) if (state[node] === 0) visit(node);

  // Longest path from the inputs, over belts that go forward.
  const layer = nodes.map((node): number => (node.kind === 'input' ? 0 : 1));
  for (const node of finished.reverse())
    for (const edge of leaving[node]) if (!edge.back) layer[edge.to] = Math.max(layer[edge.to], layer[node] + 1);
  const deepest = Math.max(0, ...layer.filter((_, node) => nodes[node].kind !== 'output'));
  nodes.forEach((node, i) => {
    if (node.kind === 'output') layer[i] = deepest + 1;
  });

  const layers = Array.from({ length: deepest + 2 }, (): number[] => []);
  for (const node of finished) layers[layer[node]].push(node);
  // Inputs and outputs stay in the order of their belts.
  const byIndex = (a: number, b: number) => nodes[a].index - nodes[b].index;
  layers[0].sort(byIndex);
  layers[deepest + 1].sort(byIndex);

  const slot = new Array<number>(nodes.length).fill(0);
  const width = Math.max(...layers.map((nodesIn) => nodesIn.length));
  /** Positions on a common scale, so that layers of different sizes line up in the middle. */
  const position = (node: number) => ((slot[node] + 0.5) * width) / layers[layer[node]].length;
  const renumber = (nodesIn: number[]) => nodesIn.forEach((node, i) => (slot[node] = i));
  layers.forEach(renumber);
  const reorder = (index: number, neighbours: (node: number) => number[]) => {
    const nodesIn = layers[index];
    const centre = new Map<number, number>();
    for (const node of nodesIn) {
      const near = neighbours(node);
      centre.set(node, near.length === 0 ? position(node) : near.reduce((sum, other) => sum + position(other), 0) / near.length);
    }
    nodesIn.sort((a, b) => centre.get(a)! - centre.get(b)! || slot[a] - slot[b]);
    renumber(nodesIn);
  };
  const above = (node: number) => entering[node].filter((edge) => !edge.back).map((edge) => edge.from);
  const below = (node: number) => leaving[node].filter((edge) => !edge.back).map((edge) => edge.to);
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    for (let index = 1; index <= deepest; index++) reorder(index, above);
    for (let index = deepest; index >= 1; index--) reorder(index, below);
  }
  return { nodes, layer, slot, layers, edges };
}
