import { DX, DY, type Entity, type Layout, splitterTiles } from './layout.ts';

const tilesOf = (entity: Entity) => (entity.kind === 'splitter' ? splitterTiles(entity) : [[entity.x, entity.y]]);

/**
 * Replaces tunnels that pass below nothing with belts, which are cheaper. The layout must be valid
 * and have no unused pieces.
 */
export function surfaceTunnels(layout: Layout): Layout {
  const key = (x: number, y: number) => y * layout.width + x;
  const taken = new Map<number, Entity>();
  // An unused splitter output must stay a dead end, so nothing may be placed in front of it.
  const blocked = new Set<number>();
  for (const entity of layout.entities)
    for (const [x, y] of tilesOf(entity)) {
      taken.set(key(x, y), entity);
      if (entity.kind === 'splitter') blocked.add(key(x + DX[entity.direction], y + DY[entity.direction]));
    }

  const entities: Entity[] = [];
  const surfaced = new Set<Entity>();
  for (const entrance of layout.entities) {
    if (entrance.kind !== 'tunnel-entrance') continue;
    const { x, y, direction } = entrance;
    const belts: Entity[] = [{ kind: 'belt', x, y, direction }];
    let next: Entity;
    do next = { kind: 'belt', x: x + belts.length * DX[direction], y: y + belts.length * DY[direction], direction };
    while (!taken.has(key(next.x, next.y)) && !blocked.has(key(next.x, next.y)) && belts.push(next));
    const end = taken.get(key(next.x, next.y));
    if (end?.kind !== 'tunnel-exit' || end.direction !== direction) continue;
    belts.push(next);
    for (const belt of belts) taken.set(key(belt.x, belt.y), belt);
    entities.push(...belts);
    surfaced.add(entrance).add(end);
  }
  return { ...layout, entities: [...layout.entities.filter((entity) => !surfaced.has(entity)), ...entities] };
}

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
