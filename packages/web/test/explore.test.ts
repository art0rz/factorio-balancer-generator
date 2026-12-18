import type { Entity, Layout, Network } from '@factorio-balancer/core';
import { describe, expect, test } from 'vitest';
import { allOn, analyse, describeFlow, flowOf, highlightOf, type Switches } from '../src/analysis.ts';
import { arrange } from '../src/arrange.ts';
import { MARGIN, movingPoint, prepareDrawing, targetAt } from '../src/drawing.ts';
import { Explorer } from '../src/explorer.ts';
import { addImprovement, pickPoint, stepPath, timeFraction, timeTicks, valueRange } from '../src/progress-chart.ts';

const entity = (kind: Entity['kind'], x: number, y: number, direction: Entity['direction']): Entity => ({ kind, x, y, direction });
/** Two belts into one splitter. Its eastern half goes straight down, its western half through a tunnel. */
const belts = [entity('belt', 0, 0, 2), entity('belt', 1, 0, 2), entity('belt', 1, 2, 2), entity('belt', 1, 3, 2), entity('belt', 1, 4, 2)];
const splitter = entity('splitter', 1, 1, 2);
const entrance = entity('tunnel-entrance', 0, 2, 2);
const layout: Layout = {
  width: 2,
  length: 5,
  tunnelGap: 4,
  inputColumns: [0, 1],
  outputColumns: [0, 1],
  entities: [...belts, splitter, entrance, entity('tunnel-exit', 0, 4, 2)],
};
const analysis = analyse(layout);
const switched = (inputs: (boolean | number)[], outputs: boolean[]): Switches => ({ inputs: inputs.map(Number), outputs });

describe('live flow', () => {
  test('knows which splitter feeds and takes every belt', () => {
    const { network, consumer, producer } = analysis;
    expect(network.inputs.map((arc) => [producer[arc], consumer[arc]])).toEqual([
      [-1, 0],
      [-1, 0],
    ]);
    expect(network.outputs.map((arc) => [producer[arc], consumer[arc]])).toEqual([
      [0, -1],
      [0, -1],
    ]);
  });

  test('shares what comes in over the open outputs', () => {
    const outputsOf = (switches: Switches) => [...analysis.network.outputs.map((arc) => flowOf(analysis, switches)![arc])];
    expect(outputsOf(allOn(analysis))).toEqual([1, 1]);
    expect(outputsOf(switched([false, true], [true, true]))).toEqual([0.5, 0.5]);
    expect(outputsOf(switched([true, true], [false, true]))).toEqual([0, 1]);
    expect(outputsOf(switched([0.5, 1], [true, true]))).toEqual([0.75, 0.75]);
  });

  test('switches an input back on to what it supplied before', () => {
    const explorer = new Explorer();
    explorer.load(layout);
    explorer.supply(0, 0.3);
    explorer.toggle('input', 0);
    expect(explorer.switches.inputs).toEqual([0, 1]);
    explorer.toggle('input', 0);
    expect(explorer.switches.inputs).toEqual([0.3, 1]);
    explorer.toggle('input', 1);
    explorer.toggle('input', 1);
    expect(explorer.switches.inputs).toEqual([0.3, 1]);
    explorer.reset();
    explorer.toggle('input', 0);
    explorer.toggle('input', 0);
    expect(explorer.switches.inputs).toEqual([1, 1]);
  });

  test('keeps the settings when a better layout of the same size comes', () => {
    const explorer = new Explorer();
    explorer.load(layout);
    explorer.supply(1, 0.5);
    explorer.load(layout);
    expect(explorer.switches.inputs).toEqual([1, 0.5]);
  });

  test.each([
    [switched([true, true], [true, true]), '2 of 2 full belts go through. Every output gets 100%.'],
    [switched([false, true], [true, true]), '1 of 1 full belt goes through. Every output gets 50%.'],
    [switched([true, true], [false, true]), '1 of 2 full belts goes through. Every open output gets 100%.'],
    [switched([true, true], [false, false]), '0 of 2 full belts go through. Every output is blocked.'],
    [switched([0.5, 1], [true, true]), '1.5 of 1.5 full belts go through. Every output gets 75%.'],
  ])('describes the flow', (switches, text) => {
    expect(describeFlow(analysis, switches, flowOf(analysis, switches))).toBe(text);
  });

  test('says so when the flow does not settle', () => {
    expect(describeFlow(analysis, allOn(analysis), null)).toBe('The flow does not settle for these belts.');
  });
});

describe('following a belt', () => {
  const { network, arcOf } = analysis;
  const [left, right] = network.splitters[0].out;

  test('an input lights up everything its items can reach', () => {
    const { arcs, splitters } = highlightOf(analysis, { kind: 'input', index: 0 })!;
    expect([...arcs].sort()).toEqual([network.inputs[0], left, right].sort());
    expect([...splitters]).toEqual([0]);
  });

  test('an output lights up everything its items can come from', () => {
    const { arcs } = highlightOf(analysis, { kind: 'output', index: 0 })!;
    expect([...arcs].sort()).toEqual([...network.inputs, network.outputs[0]].sort());
  });

  test('a belt after the last splitter lights up only itself', () => {
    expect(highlightOf(analysis, { kind: 'entity', entity: belts[3] })).toEqual({
      arcs: new Set([arcOf.get(belts[3])]),
      splitters: new Set(),
    });
  });

  test('a splitter lights up the belts in and out', () => {
    const { arcs } = highlightOf(analysis, { kind: 'entity', entity: splitter })!;
    expect(arcs.size).toBe(4);
    expect(highlightOf(analysis, { kind: 'splitter', index: 0 })).toEqual(highlightOf(analysis, { kind: 'entity', entity: splitter }));
  });

  test('a tunnel carries one belt from end to end', () => {
    expect(highlightOf(analysis, { kind: 'entity', entity: entrance })!.arcs).toEqual(new Set([right]));
  });
});

describe('the drawing', () => {
  const drawing = prepareDrawing(layout);

  test('finds what is under the pointer, with the inputs and outputs in the margins', () => {
    expect(targetAt(drawing, 0.5, -1)).toEqual({ kind: 'input', index: 0 });
    expect(targetAt(drawing, 1.5, layout.length + 2)).toEqual({ kind: 'output', index: 1 });
    expect(targetAt(drawing, 1.5, -MARGIN.top - 1)).toBeNull();
    expect(targetAt(drawing, 0.5, 1.5)).toEqual({ kind: 'entity', entity: splitter });
    expect(targetAt(drawing, 0.5, 3.5)).toBeNull();
  });

  test('moves arrows from the edge they enter at to the edge they leave at', () => {
    // A belt that turns from going east to going south.
    const turn = entity('belt', 3, 3, 2);
    const at = (travelled: number) => movingPoint(turn, 1, travelled)(0, 0);
    expect(at(0)).toEqual([3, 3.5]);
    expect(at(0.5)).toEqual([3.5, 3.5]);
    expect(at(1.75)).toEqual([3.5, 3.75]);
  });
});

describe('the network view', () => {
  test('puts splitters below what feeds them, and finds belts that loop back', () => {
    // The second splitter sends one belt back to the first. -1 is a side without a belt.
    const looping: Network = {
      arcCount: 5,
      inputs: [0],
      outputs: [2, 3],
      splitters: [
        { in: [0, 4], out: [1, 2] },
        { in: [1, -1], out: [3, 4] },
      ],
    };
    const { layer, edges } = arrange(looping);
    expect(layer).toEqual([0, 1, 2, 3, 3]);
    expect(edges.filter((edge) => edge.back).map((edge) => edge.arc)).toEqual([4]);
  });

  test('orders splitters to cross fewer belts', () => {
    // Fed the other way round from the inputs, and leading the other way round to the outputs.
    const crossed: Network = {
      arcCount: 6,
      inputs: [0, 1],
      outputs: [4, 5, 2, 3],
      splitters: [
        { in: [1, -1], out: [2, 3] },
        { in: [0, -1], out: [4, 5] },
      ],
    };
    const { layers } = arrange(crossed);
    expect(layers).toEqual([
      [0, 1],
      [3, 2],
      [4, 5, 6, 7],
    ]);
  });
});

describe('the search progress chart', () => {
  test('draws the best value as steps that run on to now', () => {
    const points = [
      { seconds: 1, value: 50 },
      { seconds: 3, value: 40 },
    ];
    expect(
      stepPath(
        points,
        5,
        (s) => s * 10,
        (v) => v,
      ),
    ).toBe('M10 50H30V40H50');
    expect(
      stepPath(
        [],
        5,
        (s) => s,
        (v) => v,
      ),
    ).toBe('');
  });

  test('shows the range of values, and what was ruled out when it is near them', () => {
    const points = [
      { seconds: 0, value: 50 },
      { seconds: 2, value: 40 },
    ];
    expect(valueRange([{ seconds: 0, value: 40 }], 0)).toEqual({ low: 39, high: 41, showsFloor: false });
    expect(valueRange(points, 35)).toEqual({ low: 32.75, high: 52.25, showsFloor: true });
    expect(valueRange(points, 8)).toEqual({ low: 38.5, high: 51.5, showsFloor: false });
  });

  test('spreads out the first seconds, and labels powers of ten', () => {
    expect(timeFraction(0, 30)).toBe(0);
    expect(timeFraction(30, 30)).toBe(1);
    expect(timeFraction(1, 30)).toBeGreaterThan(0.3);
    expect(timeTicks(30)).toEqual([1, 10]);
    expect(timeTicks(5)).toEqual([1]);
    expect(timeTicks(300)).toEqual([1, 10]);
  });
});

describe('progress points', () => {
  test('a layout with the same value takes the place of the last point', () => {
    const points: { seconds: number; value: number }[] = [];
    expect(addImprovement(points, 0.5, 60)).toBe(0);
    expect(addImprovement(points, 1.5, 48)).toBe(1);
    expect(addImprovement(points, 2.5, 48)).toBe(1);
    expect(addImprovement(points, 3, 40)).toBe(2);
    expect(points).toEqual([
      { seconds: 0.5, value: 60 },
      { seconds: 1.5, value: 48 },
      { seconds: 3, value: 40 },
    ]);
  });

  test('picking the newest point follows the search', () => {
    expect(pickPoint(0, 3)).toBe(0);
    expect(pickPoint(1, 3)).toBe(1);
    expect(pickPoint(2, 3)).toBeNull();
    expect(pickPoint(0, 1)).toBeNull();
  });
});
