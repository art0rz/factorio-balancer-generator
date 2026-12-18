import { describe, expect, test } from 'vitest';
import { CATALOG } from '../src/catalog.generated.ts';
import type { Guarantee } from '../src/flow.ts';
import { ChannelRouter } from '../src/layout/channels.ts';
import { checkLayout } from '../src/layout/job.ts';
import { Measurer } from '../src/layout/measurer.ts';
import { assignRows, createPlacement, findEnds, mutate, neededWidth } from '../src/layout/placement.ts';
import { routeNetwork } from '../src/layout/route.ts';
import { surfaceTunnels } from '../src/layout/tidy.ts';
import { buildNetwork, buildUniversalNetwork, connectInSeries, type Network, reverseNetwork } from '../src/network.ts';
import { networkFromPlan } from '../src/plan.ts';
import { createRng } from '../src/random.ts';

const describeNetwork = (network: Network, guarantee: Guarantee) => ({
  inputs: network.inputs.length,
  outputs: network.outputs.length,
  splitters: network.splitters.length,
  guarantee,
});

describe('routeNetwork', () => {
  test('lays out every network in the catalog, even without time to improve', () => {
    for (const plan of CATALOG) {
      const network = networkFromPlan(plan, createRng(1));
      const layout = routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs: 0 })!;
      const checked = checkLayout(layout, describeNetwork(network, plan.guarantee));
      expect(surfaceTunnels(checked)).toEqual(checked);
    }
  }, 120_000);

  test.each([4, 6, 8, 10])(
    'lays out a large network with loops, with tunnels of %i',
    (tunnelGap) => {
      const merge = reverseNetwork(buildNetwork(11, 24, { construction: 'benes', width: 32 })!);
      const network = connectInSeries(merge, buildNetwork(11, 11, { construction: 'butterfly', width: 16 })!)!;
      const layout = routeNetwork(network, { tunnelGap, seed: 1, timeLimitMs: 200 })!;
      expect(() => checkLayout(layout, describeNetwork(network, 'balanced'))).not.toThrow();
    },
    120_000,
  );

  test.each(['left', 'center'] as const)(
    'puts the outputs in line with the inputs: %s',
    (align) => {
      for (const plan of CATALOG.filter(({ evenInputs }) => !evenInputs)) {
        const network = networkFromPlan(plan, createRng(1));
        for (const timeLimitMs of [0, 20]) {
          const layout = routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs, align })!;
          expect(() => checkLayout(layout, { ...describeNetwork(network, plan.guarantee), align })).not.toThrow();
        }
      }
    },
    120_000,
  );

  test('puts the belts in groups', () => {
    const groups = { size: 2, gap: 1 };
    for (const plan of CATALOG.filter(({ evenInputs, inputs, outputs }) => !evenInputs && inputs + outputs >= 6)) {
      const network = networkFromPlan(plan, createRng(1));
      for (const align of ['none', 'center'] as const) {
        const layout = routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs: 10, align, groups })!;
        expect(() => checkLayout(layout, { ...describeNetwork(network, plan.guarantee), align, groups })).not.toThrow();
      }
    }
  }, 120_000);

  test('keeps to the widest width, or returns null', () => {
    const network = buildNetwork(8, 8, { construction: 'butterfly', width: 8 })!;
    expect(routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs: 50, maxWidth: 9 })!.width).toBe(9);
    expect(routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs: 50, maxWidth: 8 })).toBeNull();
  });
});

test('every random change to a placement still gives a valid layout', () => {
  const network = buildUniversalNetwork(3, 2);
  const ends = findEnds(network);
  const rng = createRng(1);
  const rows = assignRows(network, ends, rng);
  const groups = { size: 2, gap: 2 };
  const width = neededWidth(network, ends, rows, groups) + 3;
  const router = new ChannelRouter(width, network.arcCount, 4);
  let placement = createPlacement(network, ends, rows, width, -1, groups);
  let checked = 0;
  for (let i = 0; i < 3000; i++) {
    const changed = placement.clone();
    if (!mutate(changed, rng)) continue;
    const size = router.measure(changed);
    if (!size) continue;
    placement = changed;
    if (i % 10 !== 0) continue;
    const layout = router.build(placement, 4)!;
    expect(layout.length).toBe(size.length);
    expect(() => checkLayout(layout, { ...describeNetwork(network, 'throughput-unlimited'), groups })).not.toThrow();
    // The ends move together, so the outputs stay one column west of the inputs.
    expect(layout.outputColumns[0] - layout.inputColumns[0]).toBe(-1);
    checked++;
  }
  expect(checked).toBeGreaterThan(50);
}, 120_000);

/** Name, network, tunnel gap, extra width and seed. */
const COMPARED: [string, Network, number, number, number][] = [
  ['wide, without loops', buildNetwork(16, 16, { construction: 'benes', width: 16 })!, 4, 2, 1],
  ['with loops, where some changes do not fit', buildUniversalNetwork(4, 3), 4, 0, 3],
  ['with long tunnels', buildUniversalNetwork(4, 4), 10, 1, 1],
  [
    'with unused sides of splitters',
    networkFromPlan(CATALOG.find((plan) => plan.inputs === 7 && plan.outputs === 5)!, createRng(1)),
    8,
    1,
    1,
  ],
];

test.each(COMPARED)('the fast measurer agrees with the router: %s', (_, network, tunnelGap, extraWidth, seed) => {
  const ends = findEnds(network);
  const rng = createRng(seed);
  const rows = assignRows(network, ends, rng);
  const width = neededWidth(network, ends, rows) + extraWidth;
  const router = new ChannelRouter(width, network.arcCount, tunnelGap);
  const current = createPlacement(network, ends, rows, width);
  const measurer = new Measurer(current, tunnelGap);
  const candidate = measurer.placement;
  expect(measurer.measure(Infinity)).toEqual(router.measure(current));
  let kept = 0;
  for (let i = 0; i < 5000; i++) {
    candidate.copyChanges(current);
    if (!mutate(candidate, rng)) continue;
    const size = router.measure(candidate);
    if (size) expect(measurer.measure(size.length - 1)).toBeNull();
    expect(measurer.measure(size?.length ?? Infinity)).toEqual(size);
    // Skipping some checks that the next change builds on the kept placement, not on the last one.
    if (!size || rng.int(2) === 0) continue;
    measurer.keep();
    current.copyChanges(candidate);
    kept++;
  }
  expect(kept).toBeGreaterThan(200);
});
