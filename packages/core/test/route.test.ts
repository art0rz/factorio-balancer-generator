import { describe, expect, test } from 'vitest';
import { CATALOG } from '../src/catalog.generated.ts';
import { checkLayout } from '../src/layout/job.ts';
import { ChannelRouter } from '../src/layout/channels.ts';
import { assignRows, createPlacement, findEnds, mutate, neededWidth } from '../src/layout/placement.ts';
import { routeNetwork } from '../src/layout/route.ts';
import { buildNetwork, buildUniversalNetwork, connectInSeries, reverseNetwork, type Network } from '../src/network.ts';
import { networkFromPlan } from '../src/plan.ts';
import { createRng } from '../src/random.ts';

const describeNetwork = (network: Network, guarantee: 'balanced' | 'throughput-unlimited') => ({ inputs: network.inputs.length, outputs: network.outputs.length, splitters: network.splitters.length, guarantee });

describe('routeNetwork', () => {
  test('lays out every network in the catalog, even without time to improve', () => {
    for (const plan of CATALOG) {
      const network = networkFromPlan(plan, createRng(1));
      const layout = routeNetwork(network, { tunnelGap: 4, seed: 1, timeLimitMs: 0 })!;
      expect(() => checkLayout(layout, describeNetwork(network, plan.guarantee))).not.toThrow();
    }
  }, 120_000);

  test.each([4, 6, 8, 10])('lays out a large network with loops, with tunnels of %i', (tunnelGap) => {
    const merge = reverseNetwork(buildNetwork(11, 24, { construction: 'benes', width: 32 })!);
    const network = connectInSeries(merge, buildNetwork(11, 11, { construction: 'butterfly', width: 16 })!)!;
    const layout = routeNetwork(network, { tunnelGap, seed: 1, timeLimitMs: 200 })!;
    expect(() => checkLayout(layout, describeNetwork(network, 'balanced'))).not.toThrow();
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
  const width = neededWidth(network, ends, rows) + 3;
  const router = new ChannelRouter(width, network.arcCount, 4);
  let placement = createPlacement(network, ends, rows, width);
  let checked = 0;
  for (let i = 0; i < 3000; i++) {
    const changed = placement.clone();
    if (!mutate(changed, rng)) continue;
    const size = router.measure(changed, Infinity);
    if (!size) continue;
    placement = changed;
    if (i % 10 !== 0) continue;
    const layout = router.build(placement, 4)!;
    expect(layout.length).toBe(size.length);
    expect(() => checkLayout(layout, describeNetwork(network, 'throughput-unlimited'))).not.toThrow();
    checked++;
  }
  expect(checked).toBeGreaterThan(50);
}, 120_000);
