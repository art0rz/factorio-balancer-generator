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

export const areaOf = ({ width, length }: Layout) => width * length;

/** Removes empty columns on both sides. */
export function trimSides(layout: Layout): Layout {
  const { inputColumns, outputColumns, entities } = layout;
  const columns = [...inputColumns, ...outputColumns];
  for (const entity of entities) for (const [x] of entity.kind === 'splitter' ? splitterTiles(entity) : [[entity.x]]) columns.push(x);
  const first = columns.reduce((a, b) => Math.min(a, b));
  const last = columns.reduce((a, b) => Math.max(a, b));
  return {
    ...layout,
    width: last - first + 1,
    inputColumns: inputColumns.map((x) => x - first),
    outputColumns: outputColumns.map((x) => x - first),
    entities: entities.map((entity) => ({ ...entity, x: entity.x - first })),
  };
}

/** Both tiles of a splitter: left, then right. */
export function splitterTiles({ x, y, direction }: Entity): [number, number][] {
  const right = rightOf(direction);
  return [
    [x, y],
    [x + DX[right], y + DY[right]],
  ];
}
