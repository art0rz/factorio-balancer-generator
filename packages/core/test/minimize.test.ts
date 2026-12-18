import { describe, expect, test } from 'vitest';
import { Cnf } from '../src/layout/cnf.ts';
import type { Entity, Layout } from '../src/layout/layout.ts';
import { solveCnf } from '../src/layout/solver.ts';
import { beltCostOf, isBetter, MINIMIZE, mainMeasure } from '../src/minimize.ts';

const layoutOf = (width: number, length: number, ...kinds: Entity['kind'][]): Layout => ({
  width,
  length,
  tunnelGap: 4,
  inputColumns: [],
  outputColumns: [],
  entities: kinds.map((kind, x) => ({ kind, x, y: 0, direction: 2 })),
});

describe('isBetter', () => {
  const wide = layoutOf(8, 3, 'belt', 'belt');
  const long = layoutOf(4, 7, 'belt');

  test('compares by what is minimized', () => {
    expect(MINIMIZE.filter((minimize) => isBetter(wide, long, minimize))).toEqual(['area', 'length']);
    expect(MINIMIZE.filter((minimize) => isBetter(long, wide, minimize))).toEqual(['width', 'materials']);
  });

  test('then by what else matters, and equal layouts are not better', () => {
    const cheap = layoutOf(4, 4, 'belt', 'belt');
    const costly = layoutOf(4, 4, 'tunnel-entrance', 'tunnel-exit');
    for (const minimize of MINIMIZE) {
      expect(isBetter(cheap, costly, minimize)).toBe(true);
      expect(isBetter(costly, cheap, minimize)).toBe(false);
      expect(isBetter(cheap, cheap, minimize)).toBe(false);
    }
    expect(isBetter(layoutOf(5, 3), layoutOf(6, 3), 'length')).toBe(true);
    expect(isBetter(layoutOf(5, 3), layoutOf(5, 4), 'width')).toBe(true);
  });
});

test('the main measure is what each goal makes smallest', () => {
  const layout = layoutOf(8, 3, 'belt', 'splitter');
  expect(MINIMIZE.map((minimize) => mainMeasure(layout, minimize))).toEqual([24, 3, 8, 11]);
});

test('the belt cost leaves out splitters', () => {
  expect(beltCostOf(layoutOf(1, 1, 'splitter', 'belt', 'tunnel-entrance', 'tunnel-exit'))).toBe(11);
});

test('a weight limit allows exactly the combinations within it', async () => {
  const weights = [1, 10, 1, 3, 1];
  for (const limit of [0, 1, 4, 5, 12, 16]) {
    for (let chosen = 0; chosen < 2 ** weights.length; chosen++) {
      const cnf = new Cnf();
      const items = weights.map((weight) => ({ literal: cnf.variable(), weight }));
      cnf.atMostWeight(limit, items);
      items.forEach(({ literal }, i) => cnf.add((chosen >> i) & 1 ? literal : -literal));
      const total = weights.reduce((sum, weight, i) => sum + ((chosen >> i) & 1 ? weight : 0), 0);
      const { status } = await solveCnf(cnf, { seed: 1, timeLimitMs: 1_000 });
      expect([limit, chosen, status === 'satisfiable']).toEqual([limit, chosen, total <= limit]);
    }
  }
});
