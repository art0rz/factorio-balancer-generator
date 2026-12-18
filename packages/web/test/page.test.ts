import { type Entity, type Layout, splitterTiles } from '@factorio-balancer/core';
import { describe, expect, test } from 'vitest';
import { pointsFrom, prepareDrawing } from '../src/drawing.ts';
import { editorLink } from '../src/editor.ts';
import { listMaterials } from '../src/materials.ts';
import { DEFAULT_REQUEST, formatRequest, parseRequest, type Request, readNumbers } from '../src/request.ts';

describe('the address', () => {
  test.each<Request>([
    DEFAULT_REQUEST,
    {
      inputs: 7,
      outputs: 12,
      tier: 'green',
      guarantee: 'throughput-unlimited',
      evenInputs: true,
      minimize: 'length',
      align: 'center',
      seconds: 300,
      width: 14,
      length: 90,
      groups: 4,
      gap: 3,
    },
    { ...DEFAULT_REQUEST, guarantee: 'even-outputs' },
  ])('keeps every setting', (request) => {
    expect(parseRequest(formatRequest(request))).toEqual(request);
  });

  test('falls back to the defaults for nonsense', () => {
    expect(parseRequest('?in=0&out=-3&tier=toString&min=height&align=middle&seconds=9999&width=wide&length=1.5&groups=many&gap=0')).toEqual(
      DEFAULT_REQUEST,
    );
  });
});

describe('readNumbers', () => {
  const text = { inputs: '4', outputs: '3', width: '', length: '', groups: '', gap: '' };

  test('reads valid fields, where empty limits mean none', () => {
    expect(readNumbers(text)).toEqual({ inputs: 4, outputs: 3, width: null, length: null, groups: null, gap: 2 });
  });

  test.each([
    [{ inputs: '' }, 'inputs'],
    [{ outputs: '2.5' }, 'outputs'],
    [{ inputs: '1', outputs: '1' }, 'outputs'],
    [{ width: '3' }, 'width'],
    [{ length: '0' }, 'length'],
    [{ groups: 'four' }, 'groups'],
    [{ gap: '0' }, 'gap'],
    // Groups of 2 with 2 free tiles: 4 belts take 6 tiles.
    [{ groups: '2', width: '5' }, 'width'],
  ])('points at the wrong field in %o', (changes, field) => {
    expect(readNumbers({ ...text, ...changes })).toMatchObject({ field });
  });

  test('leaves room for belts in groups', () => {
    expect(readNumbers({ ...text, groups: '2', width: '6' })).toMatchObject({ width: 6, groups: 2, gap: 2 });
  });
});

const entity = (kind: Entity['kind'], x: number, y: number, direction: Entity['direction']): Entity => ({ kind, x, y, direction });
const layout: Layout = {
  width: 2,
  length: 5,
  tunnelGap: 4,
  inputColumns: [0, 1],
  outputColumns: [0, 1],
  entities: [
    entity('splitter', 1, 0, 2),
    entity('tunnel-entrance', 0, 1, 2),
    entity('belt', 1, 1, 2),
    entity('belt', 1, 2, 3),
    entity('belt', 0, 2, 2),
    entity('tunnel-exit', 0, 4, 2),
  ],
};

test('counts materials by their names in the game', () => {
  expect(listMaterials(layout, 'red')).toEqual([
    { name: 'fast transport belt', count: 3 },
    { name: 'fast underground belt', count: 2 },
    { name: 'fast splitter', count: 1 },
  ]);
});

test('finds where belts turn and how long tunnels are', () => {
  const { entersFrom, tunnelLength, usedSides, rows } = prepareDrawing(layout);
  const [, entrance, straight, turn, after] = layout.entities;
  expect([straight, turn, after].map((belt) => entersFrom.get(belt))).toEqual([2, 2, 3]);
  expect(tunnelLength.get(entrance)).toBe(3);
  expect(usedSides.get(layout.entities[0])).toEqual([true, true, true, true]);
  expect(rows.map((row) => row.length)).toEqual([1, 2, 2, 0, 1]);
});

test('knows which sides of a splitter are unused', () => {
  const splitter = entity('splitter', 1, 1, 2);
  const oneInTwoOut: Layout = {
    ...layout,
    length: 2,
    inputColumns: [1],
    outputColumns: [0, 1],
    entities: [entity('belt', 1, 0, 2), splitter],
  };
  expect(prepareDrawing(oneInTwoOut).usedSides.get(splitter)).toEqual([true, false, true, true]);
});

test.each([0, 1, 2, 3] as const)('draws the right half of a splitter where the blueprint has it, facing %i', (direction) => {
  const [left, right] = splitterTiles(entity('splitter', 5, 5, direction));
  const drawn = pointsFrom(left[0], left[1], direction)(1, 0);
  expect([drawn[0] - right[0], drawn[1] - right[1]].map(Math.abs)).toEqual([0, 0]);
});

test('links to the editor, except for what it cannot show', () => {
  expect(editorLink('0eN+/=', 'blue')).toBe('https://fbe.teoxoy.com/?source=0eN+/=');
  expect(editorLink('0eN+/=', 'green')).toBeNull();
  expect(editorLink('A'.repeat(60_001), 'yellow')).toBeNull();
});
