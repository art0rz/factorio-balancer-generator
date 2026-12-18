/** Positions are tiles: x grows east, y grows south. Belts enter at the top and leave at the bottom. */

/** North, east, south, west. */
export type Direction = 0 | 1 | 2 | 3;
export const DIRECTIONS: readonly Direction[] = [0, 1, 2, 3];
export const DX = [0, 1, 0, -1] as const;
export const DY = [-1, 0, 1, 0] as const;
export const opposite = (d: Direction) => ((d + 2) % 4) as Direction;
export const rightOf = (d: Direction) => ((d + 1) % 4) as Direction;

export type EntityKind = 'belt' | 'tunnel-entrance' | 'tunnel-exit' | 'splitter';

export interface Entity {
  kind: EntityKind;
  /** For a splitter, the tile on its left when facing its direction. */
  x: number;
  y: number;
  direction: Direction;
}

export interface Layout {
  width: number;
  length: number;
  /** Most tiles an underground belt may skip. */
  tunnelGap: number;
  /** Columns where belts enter at the top and leave at the bottom. */
  inputColumns: number[];
  outputColumns: number[];
  entities: Entity[];
}

/**
 * Where the outputs go: anywhere, or in line with the inputs. `left` lines up the first input and
 * output. For the right edges, mirror the blueprint in the game.
 */
export const ALIGNMENTS = ['none', 'left', 'center'] as const;
export type Align = (typeof ALIGNMENTS)[number];

/**
 * Input and output belts in groups with free tiles between them, such as 4 belts and then 2 free
 * tiles, to match a main bus. Null: all side by side.
 */
export interface BeltGroups {
  /** Belts per group, at least 1. */
  size: number;
  /** Free tiles between two groups, at least 1. */
  gap: number;
}

/** The column of every belt, counted from the first. */
export function beltOffsets(count: number, groups: BeltGroups | null = null): number[] {
  return Array.from({ length: count }, (_, i) => (groups ? i + Math.floor(i / groups.size) * groups.gap : i));
}

/** Columns from the first belt to the last one. */
export const spanOf = (count: number, groups: BeltGroups | null = null) => beltOffsets(count, groups)[count - 1] + 1;

/** How many columns the first output is east of the first input, or null if that is free. */
export function outputOffset(inputs: number, outputs: number, align: Align, groups: BeltGroups | null = null): number | null {
  if (align === 'none') return null;
  return align === 'left' ? 0 : Math.floor((spanOf(inputs, groups) - spanOf(outputs, groups)) / 2);
}

/** The narrowest layout that both rows of belts fit in. Lining them up never needs more. */
export const endsWidth = (inputs: number, outputs: number, groups: BeltGroups | null = null) =>
  Math.max(spanOf(inputs, groups), spanOf(outputs, groups));

/** Whether belts in these columns, sorted, are grouped as asked. */
export const fitsGroups = (columns: readonly number[], groups: BeltGroups | null) =>
  beltOffsets(columns.length, groups).every((offset, i) => columns[i] - columns[0] === offset);

export const areaOf = ({ width, length }: Layout) => width * length;

/** Both tiles of a splitter: left, then right. */
export function splitterTiles({ x, y, direction }: Entity): [number, number][] {
  const right = rightOf(direction);
  return [
    [x, y],
    [x + DX[right], y + DY[right]],
  ];
}
