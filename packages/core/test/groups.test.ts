import { expect, test } from 'vitest';
import { beltOffsets, endsWidth, fitsGroups, outputOffset, spanOf } from '../src/layout/layout.ts';

const bus = { size: 4, gap: 2 };

test('belts in groups leave free tiles between them', () => {
  expect(beltOffsets(6, bus)).toEqual([0, 1, 2, 3, 6, 7]);
  expect(beltOffsets(3)).toEqual([0, 1, 2]);
  expect(spanOf(8, bus)).toBe(10);
  expect(spanOf(4, bus)).toBe(4);
});

test('the width fits the wider row of belts', () => {
  expect(endsWidth(8, 3, bus)).toBe(10);
  expect(endsWidth(3, 5)).toBe(5);
});

test('centred outputs are centred by their columns', () => {
  expect(outputOffset(8, 4, 'center', bus)).toBe(3);
  expect(outputOffset(8, 4, 'left', bus)).toBe(0);
  expect(outputOffset(8, 4, 'none', bus)).toBeNull();
});

test('fitsGroups compares the gaps between columns', () => {
  expect(fitsGroups([3, 4, 5, 6, 9, 10], bus)).toBe(true);
  expect(fitsGroups([3, 4, 5, 6, 7, 8], bus)).toBe(false);
  expect(fitsGroups([3, 4, 5, 6, 7, 8], null)).toBe(true);
});
