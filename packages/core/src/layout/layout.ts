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

/** How many columns the first output is east of the first input, or null if that is free. */
export function outputOffset(inputs: number, outputs: number, align: Align): number | null {
  if (align === 'none') return null;
  return align === 'left' ? 0 : Math.floor((inputs - outputs) / 2);
}

export const areaOf = ({ width, length }: Layout) => width * length;

/** Both tiles of a splitter: left, then right. */
export function splitterTiles({ x, y, direction }: Entity): [number, number][] {
  const right = rightOf(direction);
  return [
    [x, y],
    [x + DX[right], y + DY[right]],
  ];
}
