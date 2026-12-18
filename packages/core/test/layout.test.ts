import { describe, expect, test } from 'vitest';
import { decodeBlueprint, encodeBlueprint, toBlueprint } from '../src/blueprint.ts';
import { CATALOG } from '../src/catalog.generated.ts';
import { drawsEvenly, meetsGuarantee } from '../src/flow.ts';
import { type Balancer, balancerName, generateBalancer, NoBalancerError } from '../src/generate.ts';
import { checkLayout, runLayoutJob } from '../src/layout/job.ts';
import { areaOf, beltOffsets, DIRECTIONS, type Entity, type Layout, splitterTiles } from '../src/layout/layout.ts';
import { surfaceTunnels, trimSides } from '../src/layout/tidy.ts';
import { traceLayout } from '../src/layout/trace.ts';
import { beltCostOf, isBetter, type Minimize } from '../src/minimize.ts';
import { createNodeRunner } from '../src/node.ts';
import { createInlineRunner } from '../src/runner.ts';

const planFor = (inputs: number, outputs: number) =>
  CATALOG.find((plan) => plan.inputs === inputs && plan.outputs === outputs && plan.guarantee === 'balanced' && !plan.evenInputs)!;
const entity = (kind: Entity['kind'], x: number, y: number, direction: Entity['direction']): Entity => ({ kind, x, y, direction });
const layoutOf = (width: number, length: number, columns: number[], entities: Entity[]): Layout => ({
  width,
  length,
  tunnelGap: 4,
  inputColumns: columns,
  outputColumns: columns,
  entities,
});

describe('traceLayout', () => {
  test('reads a splitter', () => {
    // Facing south, the left tile is the eastern one.
    const { network } = traceLayout(layoutOf(2, 1, [0, 1], [entity('splitter', 1, 0, 2)]));
    expect(network.splitters).toHaveLength(1);
    expect(meetsGuarantee(network, 'balanced')).toBe(true);
  });

  test('says which arc every belt and tunnel piece carries', () => {
    const splitter = entity('splitter', 1, 1, 2);
    const entrance = entity('tunnel-entrance', 0, 2, 2);
    const exit = entity('tunnel-exit', 0, 4, 2);
    const belts = [
      entity('belt', 0, 0, 2),
      entity('belt', 1, 0, 2),
      entity('belt', 1, 2, 2),
      entity('belt', 1, 3, 2),
      entity('belt', 1, 4, 2),
    ];
    const { network, arcOf, splitterOf } = traceLayout(layoutOf(2, 5, [0, 1], [...belts, splitter, entrance, exit]));
    expect(splitterOf.get(splitter)).toBe(0);
    const [inputA, inputB] = network.inputs;
    expect([arcOf.get(belts[0]), arcOf.get(belts[1])]).toEqual([inputA, inputB]);
    // Facing south, the left half is the eastern tile.
    const [left, right] = network.splitters[0].out;
    expect(arcOf.get(belts[2])).toBe(left);
    expect([arcOf.get(entrance), arcOf.get(exit)]).toEqual([right, right]);
    expect(network.outputs).toEqual([right, left]);
  });

  test.each<[string, Layout]>([
    [
      'side-loading',
      layoutOf(2, 2, [0, 1], [entity('belt', 0, 0, 2), entity('belt', 0, 1, 2), entity('belt', 1, 0, 2), entity('belt', 1, 1, 3)]),
    ],
    ['overlap', layoutOf(1, 1, [0], [entity('belt', 0, 0, 2), entity('belt', 0, 0, 2)])],
    ['a spill', layoutOf(2, 1, [0], [entity('belt', 0, 0, 1)])],
    ['a tunnel that is too long', layoutOf(1, 7, [0], [entity('tunnel-entrance', 0, 0, 2), entity('tunnel-exit', 0, 6, 2)])],
    [
      'a tunnel blocked by another on its line',
      layoutOf(1, 4, [0], [entity('tunnel-entrance', 0, 0, 2), entity('tunnel-exit', 0, 1, 0), entity('tunnel-exit', 0, 3, 2)]),
    ],
  ])('rejects %s', (_, layout) => {
    expect(() => traceLayout(layout)).toThrow();
  });
});

describe('runLayoutJob', () => {
  const run = (inputs: number, outputs: number, length: number, tunnelGap = 4) =>
    runLayoutJob({
      kind: 'solve',
      plan: planFor(inputs, outputs),
      size: { width: Math.max(inputs, outputs), length, tunnelGap },
      seed: 1,
      timeLimitMs: 60_000,
    });

  test('finds the known shortest 4→4 and rules out shorter ones', async () => {
    for (let length = 1; length < 7; length++) expect((await run(4, 4, length)).status).toBe('impossible');
    expect((await run(4, 4, 7)).status).toBe('found');
  });

  test('every corrupted copy of a layout is rejected', async () => {
    const result = await run(4, 4, 7);
    if (result.status !== 'found') throw new Error('no layout');
    const { layout } = result;
    const isValid = (entities: Entity[]) => {
      try {
        return checkLayout({ ...layout, entities }, { ...planFor(4, 4), splitters: 4 }).entities.length === layout.entities.length;
      } catch {
        return false;
      }
    };
    expect(isValid(layout.entities)).toBe(true);
    layout.entities.forEach((original, i) => {
      expect(isValid(layout.entities.toSpliced(i, 1))).toBe(false);
      for (const direction of DIRECTIONS)
        if (direction !== original.direction) expect(isValid(layout.entities.with(i, { ...original, direction }))).toBe(false);
    });
  });
});

describe('generateBalancer', () => {
  test.each([
    [1, 2],
    [2, 1],
    [1, 3],
    [3, 1],
    [2, 3],
    [3, 2],
    [2, 4],
    [4, 2],
    [4, 4],
  ])(
    '%i→%i',
    async (inputs, outputs) => {
      const runner = createNodeRunner();
      try {
        const balancer = await generateBalancer({ inputs, outputs, runner });
        expect(balancer.layout.entities.length).toBeGreaterThan(0);
        const { network } = traceLayout(balancer.layout);
        expect([network.inputs.length, network.outputs.length]).toEqual([inputs, outputs]);
        expect(meetsGuarantee(network, 'balanced')).toBe(true);
      } finally {
        runner.dispose();
      }
    },
    150_000,
  );

  test('proves the shortest layout for a width', async () => {
    const runner = createNodeRunner();
    try {
      const balancer = await generateBalancer({ inputs: 4, outputs: 4, width: 4, runner });
      expect(balancer).toMatchObject({ provenShortest: true, layout: { width: 4, length: 7 } });
    } finally {
      runner.dispose();
    }
  }, 60_000);

  test('uses more width when that makes a smaller layout', async () => {
    const runner = createNodeRunner();
    try {
      // Both searches stop once the solver proves their layout smallest, within seconds on a fast machine.
      // The long limits are for slow ones, such as CI runners with few cores.
      const narrow = await generateBalancer({ inputs: 4, outputs: 3, width: 4, timeLimitMs: 60_000, runner });
      const free = await generateBalancer({ inputs: 4, outputs: 3, timeLimitMs: 60_000, runner });
      expect(narrow.layout.width).toBe(4);
      expect(free.layout.width).toBeGreaterThan(4);
      expect(areaOf(free.layout)).toBeLessThan(areaOf(narrow.layout));
    } finally {
      runner.dispose();
    }
  }, 150_000);

  test('minimizes what is asked for', async () => {
    const runner = createNodeRunner();
    try {
      const make = async (minimize: Minimize) =>
        (await generateBalancer({ inputs: 4, outputs: 4, minimize, timeLimitMs: 5_000, runner })).layout;
      const [area, length, width, materials] = [await make('area'), await make('length'), await make('width'), await make('materials')];
      expect(areaOf(area)).toBe(24);
      expect(length.length).toBe(3);
      expect([width.width, width.length]).toEqual([4, 7]);
      for (const layout of [area, length, width]) expect(beltCostOf(materials)).toBeLessThanOrEqual(beltCostOf(layout));
    } finally {
      runner.dispose();
    }
  }, 60_000);

  test.each([
    [2, 4, 'center', -1],
    [5, 2, 'center', 1],
    [5, 2, 'left', 0],
  ] as const)(
    'lines up %i→%i outputs with the inputs: %s',
    async (inputs, outputs, align, offset) => {
      const runner = createNodeRunner();
      try {
        const balancer = await generateBalancer({ inputs, outputs, align, timeLimitMs: 3_000, runner });
        const { layout } = balancer;
        expect(layout.outputColumns[0] - layout.inputColumns[0]).toBe(offset);
        if (offset !== 0) expect(() => checkLayout(layout, { ...balancer, align: 'left' })).toThrow('not in line');
      } finally {
        runner.dispose();
      }
    },
    60_000,
  );

  test('draws evenly from every input when asked', async () => {
    const runner = createNodeRunner();
    try {
      const balancer = await generateBalancer({ inputs: 3, outputs: 2, evenInputs: true, timeLimitMs: 3_000, runner });
      expect(balancerName(balancer)).toBe('3→2 balancer (even inputs)');
      expect(drawsEvenly(traceLayout(balancer.layout).network)).toBe(true);
      expect(() => checkLayout(balancer.layout, balancer)).not.toThrow();
      const plain = await generateBalancer({ inputs: 3, outputs: 2, timeLimitMs: 3_000, runner });
      expect(() => checkLayout(plain.layout, { ...plain, evenInputs: true })).toThrow('evenly');
    } finally {
      runner.dispose();
    }
  }, 60_000);

  test.each([
    [4, 4, 'none'],
    [3, 5, 'left'],
  ] as const)(
    'puts %i→%i belts in groups, aligned: %s',
    async (inputs, outputs, align) => {
      const runner = createNodeRunner();
      try {
        const groups = { size: 2, gap: 1 };
        const balancer = await generateBalancer({ inputs, outputs, align, groups, timeLimitMs: 4_000, runner });
        const { layout } = balancer;
        for (const [columns, count] of [
          [layout.inputColumns, inputs],
          [layout.outputColumns, outputs],
        ] as const)
          expect(columns.map((column) => column - columns[0])).toEqual(beltOffsets(count, groups));
        expect(() => checkLayout(layout, { ...balancer, groups: { size: 3, gap: 1 } })).toThrow('groups');
      } finally {
        runner.dispose();
      }
    },
    60_000,
  );

  test('never goes over the width limit', async () => {
    const runner = createNodeRunner();
    try {
      const { layout } = await generateBalancer({ inputs: 2, outputs: 6, width: 7, runner });
      expect(layout.width).toBeLessThanOrEqual(7);
      for (const entity of layout.entities)
        for (const [x] of entity.kind === 'splitter' ? splitterTiles(entity) : [[entity.x]]) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThan(layout.width);
        }
    } finally {
      runner.dispose();
    }
  }, 90_000);

  test('reports every improvement as a complete balancer', async () => {
    const seen: Balancer[] = [];
    const result = await generateBalancer({
      inputs: 2,
      outputs: 4,
      runner: createInlineRunner(),
      timeLimitMs: 2_000,
      onProgress: ({ best }) => best && best !== seen.at(-1) && seen.push(best),
    });
    seen.slice(1).forEach(({ layout }, i) => expect(isBetter(layout, seen[i].layout, 'area')).toBe(true));
    expect(seen.at(-1)!.layout).toBe(result.layout);
    expect(() => checkLayout(seen[0].layout, seen[0])).not.toThrow();
  }, 60_000);

  test('works without workers', async () => {
    const balancer = await generateBalancer({ inputs: 2, outputs: 2, runner: createInlineRunner() });
    expect(balancer.layout.length).toBe(1);
  });

  test.each([
    [9, 9, 'balanced'],
    [13, 6, 'balanced'],
    [1, 20, 'balanced'],
    [8, 8, 'throughput-unlimited'],
    [10, 7, 'throughput-unlimited'],
  ] as const)(
    'makes larger sizes without the solver: %i→%i %s',
    async (inputs, outputs, guarantee) => {
      const runner = createNodeRunner();
      try {
        const balancer = await generateBalancer({ inputs, outputs, guarantee, goal: 'quick', timeLimitMs: 2_000, runner });
        const { network } = traceLayout(balancer.layout);
        expect([network.inputs.length, network.outputs.length, network.splitters.length]).toEqual([inputs, outputs, balancer.splitters]);
        expect(meetsGuarantee(network, guarantee, 2)).toBe(true);
      } finally {
        runner.dispose();
      }
    },
    120_000,
  );

  test('reports when nothing fits', async () => {
    await expect(generateBalancer({ inputs: 4, outputs: 4, width: 4, maxLength: 3, runner: createInlineRunner() })).rejects.toThrow(
      NoBalancerError,
    );
  }, 60_000);

  test('stops when aborted', async () => {
    const runner = createNodeRunner(2);
    const reason = new Error('enough');
    const started = performance.now();
    try {
      await expect(
        generateBalancer({
          inputs: 8,
          outputs: 8,
          guarantee: 'throughput-unlimited',
          runner,
          signal: AbortSignal.any([AbortSignal.timeout(300)]),
          onProgress: () => {},
        }),
      ).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(5_000);
      await expect(generateBalancer({ inputs: 2, outputs: 2, runner, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    } finally {
      runner.dispose();
    }
  });

  test('refuses impossible requests', async () => {
    const runner = createInlineRunner();
    await expect(generateBalancer({ inputs: 1, outputs: 1, runner })).rejects.toThrow(RangeError);
    await expect(generateBalancer({ inputs: 4, outputs: 4, width: 3, runner })).rejects.toThrow(RangeError);
    await expect(generateBalancer({ inputs: 4, outputs: 4, width: 4, groups: { size: 2, gap: 1 }, runner })).rejects.toThrow(RangeError);
    await expect(generateBalancer({ inputs: 4, outputs: 4, groups: { size: 0, gap: 1 }, runner })).rejects.toThrow(RangeError);
    await expect(generateBalancer({ inputs: 0, outputs: 2, runner })).rejects.toThrow(RangeError);
  });
});

describe('trimSides', () => {
  test('removes empty columns and keeps the network', () => {
    const wide = layoutOf(5, 1, [2, 3], [entity('splitter', 3, 0, 2)]);
    const layout = trimSides(wide);
    expect(layout).toMatchObject({ width: 2, length: 1, inputColumns: [0, 1], outputColumns: [0, 1] });
    expect(traceLayout(layout).network).toEqual(traceLayout(wide).network);
  });

  test('leaves a layout without empty sides alone', () => {
    const layout = layoutOf(2, 1, [0, 1], [entity('splitter', 1, 0, 2)]);
    expect(trimSides(layout)).toEqual(layout);
  });
});

describe('surfaceTunnels', () => {
  const down = (x: number, ...rows: [Entity['kind'], number][]) => rows.map(([kind, y]) => entity(kind, x, y, 2));
  const tidy = (layout: Layout) => {
    const result = surfaceTunnels(layout);
    expect(() => traceLayout(result)).not.toThrow();
    return result.entities.filter(({ kind }) => kind !== 'belt' && kind !== 'splitter');
  };

  test('replaces tunnels that pass below nothing, with or without a gap', () => {
    expect(tidy(layoutOf(1, 2, [0], down(0, ['tunnel-entrance', 0], ['tunnel-exit', 1])))).toEqual([]);
    const result = surfaceTunnels(layoutOf(1, 5, [0], down(0, ['belt', 0], ['tunnel-entrance', 1], ['tunnel-exit', 4])));
    expect(result.entities).toEqual([0, 1, 2, 3, 4].map((y) => entity('belt', 0, y, 2)));
  });

  test('keeps tunnels that cross something', () => {
    const layout: Layout = {
      ...layoutOf(2, 3, [], [...down(0, ['tunnel-entrance', 0], ['tunnel-exit', 2]), entity('belt', 1, 0, 2), entity('belt', 1, 1, 3)]),
      inputColumns: [0, 1],
      outputColumns: [0],
    };
    layout.entities.push(entity('belt', 0, 1, 2));
    expect(surfaceTunnels(layout)).toEqual(layout);
  });

  test('of two tunnels that cross, one stays', () => {
    const crossing = [
      entity('tunnel-entrance', 0, 1, 1),
      entity('tunnel-exit', 2, 1, 1),
      ...down(1, ['tunnel-entrance', 0], ['tunnel-exit', 2]),
    ];
    const kinds = surfaceTunnels(layoutOf(3, 3, [1], crossing)).entities.map(({ kind }) => kind);
    expect(kinds.filter((kind) => kind !== 'belt')).toEqual(['tunnel-entrance', 'tunnel-exit']);
    expect(kinds).toHaveLength(5);
  });

  test('keeps a tunnel that passes in front of an unused splitter output', () => {
    // The splitter faces east, towards the empty tile below which the tunnel passes.
    const tunnel = down(1, ['tunnel-entrance', 0], ['tunnel-exit', 2]);
    const layout = layoutOf(2, 3, [1], [...tunnel, entity('splitter', 0, 0, 1)]);
    expect(surfaceTunnels(layout)).toEqual(layout);
  });
});

describe('blueprints', () => {
  const layout = layoutOf(
    2,
    3,
    [0, 1],
    [
      entity('splitter', 1, 0, 2),
      entity('tunnel-entrance', 0, 1, 2),
      entity('belt', 1, 1, 2),
      entity('tunnel-exit', 0, 2, 2),
      entity('belt', 1, 2, 2),
    ],
  );

  test('survive a round trip', () => {
    const blueprint = toBlueprint(layout, 'red', 'Test 2→2');
    expect(decodeBlueprint(encodeBlueprint({ ...blueprint, label: 'Test' }))).toEqual({ ...blueprint, label: 'Test' });
  });

  test('keep labels that are not plain ASCII', () => {
    expect(decodeBlueprint(encodeBlueprint(toBlueprint(layout, 'yellow', '2→2'))).label).toBe('2→2');
  });

  test('use Factorio 2 names, directions and positions', () => {
    const { entities } = toBlueprint(layout, 'red', '');
    expect(entities[0]).toEqual({ entity_number: 1, name: 'fast-splitter', direction: 8, position: { x: 1, y: 0.5 } });
    expect(entities[1]).toEqual({
      entity_number: 2,
      name: 'fast-underground-belt',
      direction: 8,
      position: { x: 0.5, y: 1.5 },
      type: 'input',
    });
    expect(entities[3].type).toBe('output');
  });
});
