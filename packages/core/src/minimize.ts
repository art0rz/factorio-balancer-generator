import { areaOf, type Layout } from './layout/layout.ts';

/** What makes one layout better than another: less ground, fewer rows, fewer columns or cheaper parts. */
export const MINIMIZE = ['area', 'length', 'width', 'materials'] as const;
export type Minimize = (typeof MINIMIZE)[number];

/** What parts cost, in belts. The real costs differ per tier; these are close to the metal they take. */
const BELT_COST = 1;
export const TUNNEL_PIECE_COST = 5;
const SPLITTER_COST = 10;

const COSTS = {
  belt: BELT_COST,
  'tunnel-entrance': TUNNEL_PIECE_COST,
  'tunnel-exit': TUNNEL_PIECE_COST,
  splitter: SPLITTER_COST,
} as const;

/** The cost of everything except splitters, which the network decides. */
export const beltCostOf = ({ entities }: Layout) =>
  entities.reduce((total, { kind }) => total + (kind === 'splitter' ? 0 : COSTS[kind]), 0);
const costOf = ({ entities }: Layout) => entities.reduce((total, { kind }) => total + COSTS[kind], 0);

/** What counts, most important first. The rest decides between layouts that are equal in that. */
const MEASURES: Record<Minimize, ((layout: Layout) => number)[]> = {
  area: [areaOf, costOf],
  length: [({ length }) => length, ({ width }) => width, costOf],
  width: [({ width }) => width, ({ length }) => length, costOf],
  materials: [costOf, areaOf],
};

/** The number that a goal makes as small as it can: tiles, rows, columns or cost in belts. */
export const mainMeasure = (layout: Layout, minimize: Minimize) => MEASURES[minimize][0](layout);

export function isBetter(a: Layout, b: Layout, minimize: Minimize): boolean {
  for (const measure of MEASURES[minimize]) {
    const difference = measure(a) - measure(b);
    if (difference !== 0) return difference < 0;
  }
  return false;
}
