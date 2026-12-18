import { describe, expect, test } from 'vitest';
import { findFault, hasFault, passesQuickCheck } from '../src/checker.ts';
import { drawsEvenly, GUARANTEES, implies, meetsGuarantee, steadyState } from '../src/flow.ts';
import {
  buildNetwork,
  buildUniversalNetwork,
  type Network,
  NONE,
  normalize,
  removeArc,
  removeSplitter,
  reverseNetwork,
} from '../src/network.ts';
import { networkFromPlan, planNetwork, splitterCount } from '../src/plan.ts';
import { createRng } from '../src/random.ts';
import { synthesizeNetwork } from '../src/synthesize.ts';
import { planFor, samplePlans } from './plans.ts';

const splitter: Network = { arcCount: 4, splitters: [{ in: [0, 1], out: [2, 3] }], inputs: [0, 1], outputs: [2, 3] };
/** Merging 4 belts with 3 splitters in a row takes half from the last one. */
const chain: Network = {
  arcCount: 7,
  splitters: [
    { in: [0, 1], out: [4, NONE] },
    { in: [4, 2], out: [5, NONE] },
    { in: [5, 3], out: [6, NONE] },
  ],
  inputs: [0, 1, 2, 3],
  outputs: [6],
};
const benes = (size: number) => buildNetwork(size, size, { construction: 'benes', width: size })!;
const butterfly = (size: number) => buildNetwork(size, size, { construction: 'butterfly', width: size })!;

describe('steadyState', () => {
  test('a splitter shares evenly, and sends the rest the other way when one side is full', () => {
    expect([...steadyState(splitter, [1, 0.5], [1, 1])!]).toEqual([1, 0.5, 0.75, 0.75]);
    expect([...steadyState(splitter, [0.75, 0.5], [1, 0.25])!]).toEqual([0.75, 0.5, 1, 0.25]);
  });

  test('a splitter takes evenly from its inputs when its outputs are limited', () => {
    expect([...steadyState(splitter, [1, 1], [1, 0])!]).toEqual([0.5, 0.5, 1, 0]);
    expect([...steadyState(splitter, [1, 0.25], [1, 0])!]).toEqual([0.75, 0.25, 1, 0]);
  });

  test('conserves flow and respects every capacity on random loads', () => {
    const rng = createRng(1);
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
    for (const [inputs, outputs] of [
      [4, 4],
      [3, 5],
      [5, 3],
      [7, 8],
    ]) {
      const network = buildNetwork(inputs, outputs, { construction: 'benes', width: 8, order: rng.shuffle })!;
      for (let i = 0; i < 50; i++) {
        const supply = network.inputs.map(() => rng.next());
        const demand = network.outputs.map(() => rng.next());
        const flow = steadyState(network, supply, demand)!;
        const at = (arc: number) => (arc === NONE ? 0 : flow[arc]);
        for (const s of network.splitters) {
          expect(near(at(s.in[0]) + at(s.in[1]), at(s.out[0]) + at(s.out[1]))).toBe(true);
          for (const arc of [...s.in, ...s.out]) expect(at(arc)).toBeLessThanOrEqual(1 + 1e-9);
        }
        const sum = (arcs: number[]) => arcs.reduce((total, arc) => total + flow[arc], 0);
        expect(near(sum(network.inputs), sum(network.outputs))).toBe(true);
        network.inputs.forEach((arc, j) => expect(flow[arc]).toBeLessThanOrEqual(supply[j] + 1e-9));
        network.outputs.forEach((arc, j) => expect(flow[arc]).toBeLessThanOrEqual(demand[j] + 1e-9));
      }
    }
  });
});

describe('meetsGuarantee', () => {
  test('tells butterfly and Beneš networks apart', () => {
    expect(meetsGuarantee(butterfly(4), 'balanced')).toBe(true);
    expect(meetsGuarantee(butterfly(4), 'throughput-unlimited')).toBe(false);
    expect(meetsGuarantee(benes(4), 'throughput-unlimited')).toBe(true);
  });

  test('rejects a 4→3 network that simply leaves an output unused', () => {
    expect(meetsGuarantee(buildNetwork(4, 3, { construction: 'benes', width: 4 })!, 'balanced')).toBe(false);
  });

  test('rejects every network with one splitter missing from a minimal one', () => {
    const network = butterfly(4);
    for (const i of network.splitters.keys()) {
      const broken = removeSplitter(network, i, false);
      expect(broken === null || !meetsGuarantee(broken, 'balanced')).toBe(true);
    }
  });
});

describe('networks', () => {
  test('have the splitter counts given in the paper', () => {
    expect(butterfly(8).splitters).toHaveLength(12);
    expect(benes(8).splitters).toHaveLength(20);
  });

  test('normalize drops splitters that make no decision', () => {
    const chain: Network = {
      arcCount: 5,
      splitters: [
        { in: [0, NONE], out: [2, NONE] },
        { in: [2, 1], out: [3, 4] },
      ],
      inputs: [0, 1],
      outputs: [3, 4],
    };
    expect(normalize(chain)!.splitters).toHaveLength(1);
  });

  test('normalize refuses a network with a stranded output', () => {
    expect(normalize({ arcCount: 4, splitters: [{ in: [0, 1], out: [2, NONE] }], inputs: [0, 1], outputs: [2, 3] })).toBeNull();
  });

  test('reversing twice changes nothing', () => {
    expect(reverseNetwork(reverseNetwork(benes(4)))).toEqual(benes(4));
  });
});

describe('buildUniversalNetwork', () => {
  test.each([
    [1, 3],
    [4, 3],
    [2, 4],
    [4, 4],
  ])('works for %i→%i', (inputs, outputs) => {
    expect(meetsGuarantee(buildUniversalNetwork(inputs, outputs), 'throughput-unlimited')).toBe(true);
  });

  test('works for a size that simple loops cannot do', () => {
    expect(passesQuickCheck(buildUniversalNetwork(8, 7), 'throughput-unlimited', createRng(1), 100)).toBe(true);
  });
});

describe('synthesizeNetwork', () => {
  test('does not shrink networks that are too large to test completely', () => {
    // Shrunk versions of these passed thousands of random loads and still had faults.
    const network = synthesizeNetwork(2, 16, 'throughput-unlimited', { attempts: 1 });
    expect(network.splitters.length).toBeGreaterThan(35);
    expect(passesQuickCheck(network, 'throughput-unlimited', createRng(3), 3000)).toBe(true);
  }, 60_000);

  test('gives a working network even without time to shrink it', () => {
    for (const [inputs, outputs] of [
      [16, 9],
      [9, 16],
    ]) {
      const network = synthesizeNetwork(inputs, outputs, 'throughput-unlimited', { timeLimitMs: 0 });
      expect(passesQuickCheck(network, 'throughput-unlimited', createRng(2), 100)).toBe(true);
    }
  }, 60_000);

  test.each([
    [1, 3, 3],
    [1, 4, 3],
    [4, 4, 4],
    [4, 3, 8],
  ])('finds a small %i→%i balancer', (inputs, outputs, splitters) => {
    const network = synthesizeNetwork(inputs, outputs, 'balanced', { attempts: 24 });
    expect(meetsGuarantee(network, 'balanced')).toBe(true);
    expect(network.splitters.length).toBeLessThanOrEqual(splitters);
  });

  test.each([
    [3, 2, 'balanced', 6],
    [2, 3, 'balanced', 6],
    [5, 3, 'throughput-unlimited', 18],
    [4, 7, 'balanced', 16],
    [5, 1, 'throughput-unlimited', 10],
  ] as const)('finds a small %i→%i %s balancer with even inputs', (inputs, outputs, guarantee, splitters) => {
    const network = synthesizeNetwork(inputs, outputs, { guarantee, evenInputs: true }, { attempts: 8 });
    expect(meetsGuarantee(network, guarantee)).toBe(true);
    expect(drawsEvenly(network)).toBe(true);
    expect(network.splitters.length).toBeLessThanOrEqual(splitters);
  });

  test('gives a network with even inputs even without time to shrink it', () => {
    for (const [inputs, outputs] of [
      [16, 9],
      [9, 16],
    ]) {
      const requirement = { guarantee: 'balanced', evenInputs: true } as const;
      const network = synthesizeNetwork(inputs, outputs, requirement, { timeLimitMs: 0 });
      expect(passesQuickCheck(network, requirement, createRng(2), 100)).toBe(true);
    }
  }, 60_000);
});

describe('even outputs only', () => {
  test('keeps the outputs even, but can be slower when inputs are empty', () => {
    const network = synthesizeNetwork(5, 3, 'even-outputs', { attempts: 8 });
    expect(network.splitters.length).toBeLessThanOrEqual(7);
    expect(meetsGuarantee(network, 'even-outputs')).toBe(true);
    expect(meetsGuarantee(network, 'balanced')).toBe(false);
    // With every input full, every output is full.
    const full = steadyState(network, [1, 1, 1, 1, 1], [1, 1, 1])!;
    for (const arc of network.outputs) expect(full[arc]).toBeCloseTo(1);
  });

  test('is met by every balanced network, but not by uneven ones', () => {
    expect(meetsGuarantee(benes(4), 'even-outputs')).toBe(true);
    expect(meetsGuarantee(buildNetwork(4, 3, { construction: 'benes', width: 4 })!, 'even-outputs')).toBe(false);
    expect(implies('throughput-unlimited', 'even-outputs')).toBe(true);
    expect(implies('even-outputs', 'balanced')).toBe(false);
  });
});

describe('drawsEvenly', () => {
  test('a splitter takes the same from both inputs', () => {
    expect(drawsEvenly(splitter)).toBe(true);
  });

  test('is balance with every belt turned around', () => {
    expect(meetsGuarantee(chain, 'balanced')).toBe(true);
    expect(drawsEvenly(chain)).toBe(false);
    expect(meetsGuarantee(reverseNetwork(chain), 'balanced')).toBe(false);
    expect(drawsEvenly(benes(4))).toBe(true);
    expect(meetsGuarantee(chain, { guarantee: 'balanced', evenInputs: true })).toBe(false);
  });
});

describe('plans', () => {
  test('describe networks that meet their guarantee, and draw evenly where they say so', () => {
    for (const plan of samplePlans()) {
      const network = networkFromPlan(plan, createRng(1));
      expect(network.splitters).toHaveLength(splitterCount(plan));
      expect(meetsGuarantee(network, plan.guarantee)).toBe(true);
      if (plan.evenInputs) expect(drawsEvenly(network, 1, plan.guarantee)).toBe(true);
    }
  }, 120_000);

  test('find interchangeable belts in small networks, and skip that for large ones', () => {
    expect(planFor(8, 8).colours).toBeLessThan(networkFromPlan(planFor(8, 8), createRng(1)).arcCount);
    const large = buildNetwork(24, 24, { construction: 'butterfly', width: 32 })!;
    const start = performance.now();
    const plan = planNetwork(large, 'balanced', createRng(1));
    expect(performance.now() - start).toBeLessThan(1000);
    // Every belt keeps its own colour, except that the inputs share one, and the outputs another.
    expect(plan.colours).toBe(large.arcCount - 24 - 24 + 2);
    expect(networkFromPlan(plan, createRng(1)).splitters).toHaveLength(large.splitters.length);
  });

  test('have matching colour totals: every belt has one start and one end', () => {
    for (const plan of samplePlans()) {
      const balance = new Array<number>(plan.colours).fill(0);
      balance[plan.inputColour] += plan.inputs;
      balance[plan.outputColour] -= plan.outputs;
      for (const kind of plan.kinds) {
        for (const colour of kind.out) if (colour !== NONE) balance[colour] += kind.count;
        for (const colour of kind.in) if (colour !== NONE) balance[colour] -= kind.count;
      }
      expect(balance.every((n) => n === 0)).toBe(true);
      expect(splitterCount(plan)).toBeGreaterThan(0);
    }
  });
});

test('a fault describes a load that the network fails under, and others do not', () => {
  const balance = buildNetwork(4, 3, { construction: 'benes', width: 4 })!;
  expect(hasFault(balance, [findFault(balance, 'balanced')!])).toBe(true);
  const throughput = findFault(butterfly(4), 'throughput-unlimited')!;
  expect(throughput.broken).toBe('throughput');
  expect(hasFault(butterfly(4), [throughput])).toBe(true);
  expect(hasFault(benes(4), [throughput])).toBe(false);
  expect(findFault(benes(4), 'throughput-unlimited')).toBeNull();
  const uneven = findFault(chain, { guarantee: 'balanced', evenInputs: true })!;
  expect(uneven).toMatchObject({ broken: 'balance', reversed: true });
  expect(hasFault(chain, [uneven])).toBe(true);
  expect(hasFault(benes(4), [uneven])).toBe(false);
});

test('the fast checker agrees with the simulation, for good and broken networks', () => {
  const rng = createRng(7);
  const verdicts = { true: 0, false: 0 };
  for (let i = 0; i < 1500; i++) {
    const inputs = 1 + rng.int(6);
    const outputs = 1 + rng.int(6);
    const requirement = { guarantee: GUARANTEES[rng.int(3)], evenInputs: rng.int(2) === 0 };
    const construction = rng.int(2) === 0 ? 'butterfly' : 'benes';
    let network: Network | null = buildNetwork(inputs, outputs, { construction, width: 8, order: rng.shuffle });
    for (let broken = rng.int(3); network && broken > 0; broken--) network = removeArc(network, rng.int(network.arcCount)) ?? network;
    if (!network) continue;
    const works = meetsGuarantee(network, requirement, i);
    const fault = findFault(network, requirement, i);
    expect(fault === null).toBe(works);
    verdicts[`${works}`]++;
    if (!fault) continue;
    expect(hasFault(network, [fault])).toBe(true);
    // The simulation must agree on this very load. A load for the inputs is one with every belt turned around.
    const isForInputs = fault.reversed;
    const [supply, demand] = isForInputs ? [fault.demand, fault.supply] : [fault.supply, fault.demand];
    const flow = steadyState(network, [...supply], [...demand]);
    // Evenness is only known once the flow settles. Both checkers count a load that never does as a fault.
    if (!flow) {
      expect(fault.broken).toBe('even-outputs');
      continue;
    }
    const ends = isForInputs ? network.inputs : network.outputs;
    const received = ends.map((arc) => flow[arc]);
    const total = (values: Iterable<number>) => [...values].reduce((sum, value) => sum + value, 0);
    const possible = Math.min(total(supply), total(demand));
    if (fault.broken === 'throughput') expect(total(received)).toBeLessThan(possible - 1e-7);
    else expect(Math.max(...received.map((value) => Math.abs(value - possible / ends.length)))).toBeGreaterThan(1e-7);
  }
  expect(Math.min(verdicts.true, verdicts.false)).toBeGreaterThan(100);
}, 60_000);
