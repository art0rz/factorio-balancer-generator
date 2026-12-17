import { type Direction, type Entity, type Layout, splitterTiles } from '@factorio-balancer/core';

export interface Drawing {
  layout: Layout;
  /** Entities by the row they are in. */
  rows: Entity[][];
  /** For belts: the direction that items move in when they enter the tile. */
  entersFrom: Map<Entity, Direction>;
  /** Tiles that an entrance's tunnel covers, up to and including its exit. */
  tunnelLength: Map<Entity, number>;
  /** For splitters: which sides have a belt, as left and right input, then left and right output. */
  usedSides: Map<Entity, boolean[]>;
}

export interface Colours {
  belt: string;
  accent: string;
  arrow: string;
  muted: string;
}

const STEP = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;
/** Free tiles around the layout, for the arrows at the inputs and outputs. */
export const MARGIN = 1;

/** Works out once what every redraw needs. */
export function prepareDrawing(layout: Layout): Drawing {
  const key = (x: number, y: number) => `${x},${y}`;
  const at = new Map<string, Entity>();
  const tilesOf = (entity: Entity): (readonly [number, number])[] =>
    entity.kind === 'splitter' ? splitterTiles(entity) : [[entity.x, entity.y]];
  for (const entity of layout.entities) for (const [x, y] of tilesOf(entity)) at.set(key(x, y), entity);

  const rows = Array.from({ length: layout.length }, (): Entity[] => []);
  const entersFrom = new Map<Entity, Direction>();
  const tunnelLength = new Map<Entity, number>();
  /** Tiles that something moves items into. */
  const fed = new Set<string>();
  for (const entity of layout.entities) {
    rows[entity.y].push(entity);
    const [dx, dy] = STEP[entity.direction];
    if (entity.kind === 'tunnel-entrance') {
      for (let distance = 1; distance <= layout.tunnelGap + 1; distance++) {
        const end = at.get(key(entity.x + dx * distance, entity.y + dy * distance));
        if (end?.kind !== 'tunnel-exit' || end.direction !== entity.direction) continue;
        tunnelLength.set(entity, distance);
        break;
      }
      continue;
    }
    for (const [x, y] of tilesOf(entity)) {
      const next = at.get(key(x + dx, y + dy));
      if (next) fed.add(key(x + dx, y + dy));
      if (next?.kind === 'belt') entersFrom.set(next, entity.direction);
    }
  }
  for (const x of layout.inputColumns) {
    fed.add(key(x, 0));
    const entity = at.get(key(x, 0));
    if (entity?.kind === 'belt') entersFrom.set(entity, 2);
  }

  const usedSides = new Map<Entity, boolean[]>();
  for (const splitter of layout.entities) {
    if (splitter.kind !== 'splitter') continue;
    const tiles = splitterTiles(splitter);
    const [dx, dy] = STEP[splitter.direction];
    const leaves = ([x, y]: readonly [number, number]) =>
      at.has(key(x + dx, y + dy)) || (y + dy === layout.length && layout.outputColumns.includes(x));
    usedSides.set(splitter, [...tiles.map(([x, y]) => fed.has(key(x, y))), ...tiles.map(leaves)]);
  }
  return { layout, rows, entersFrom, tunnelLength, usedSides };
}

/**
 * Draws the part of the layout in a window. All measures are in pixels; `tile` is the size of one
 * tile. Shapes are collected first, so that arrows end up on top of belts. Filled shapes keep their
 * own paths: one path with thousands of them takes browsers more than ten times as long.
 */
export function draw(
  context: CanvasRenderingContext2D,
  drawing: Drawing,
  view: { left: number; top: number; width: number; height: number; tile: number },
  colours: Colours,
): void {
  const { layout, rows, entersFrom, tunnelLength, usedSides } = drawing;
  const { tile } = view;
  const tunnels = new Path2D();
  const belts = new Path2D();
  const bodies: Path2D[] = [];
  const beltArrows: Path2D[] = [];
  const bodyArrows: Path2D[] = [];
  const portArrows: Path2D[] = [];

  // Tunnels can start above the window, so look a little further up and down.
  const first = Math.max(0, Math.floor(view.top / tile) - MARGIN - layout.tunnelGap - 2);
  const last = Math.min(layout.length - 1, Math.ceil((view.top + view.height) / tile) - MARGIN + layout.tunnelGap + 2);
  for (const entity of rows.slice(first, last + 1).flat()) {
    const { kind, direction } = entity;
    const [centreX, centreY] = [entity.x + 0.5, entity.y + 0.5];
    const point = pointsFrom(centreX, centreY, direction);
    if (kind === 'splitter') {
      const used = usedSides.get(entity)!;
      // The entity's own tile is the splitter's left half.
      for (const side of [0, 1]) {
        if (used[side]) addLine(belts, point(side, -0.5), point(side, 0));
        if (used[side + 2]) addLine(belts, point(side, 0), point(side, 0.5));
        bodyArrows.push(arrow(pointsFrom(...point(side, -0.02), direction), 0.17));
      }
      bodies.push(box(point(-0.44, -0.3), point(1.44, 0.3)));
    } else if (kind === 'belt') {
      const [inX, inY] = STEP[entersFrom.get(entity) ?? direction];
      addLine(belts, [centreX - inX * 0.5, centreY - inY * 0.5], [centreX, centreY], point(0, 0.5));
      beltArrows.push(arrow(point, 0.2));
    } else {
      const inside = kind === 'tunnel-entrance' ? 1 : -1;
      addLine(belts, point(0, -0.5 * inside), [centreX, centreY]);
      bodies.push(box(point(-0.42, -0.08 * inside), point(0.42, 0.4 * inside)));
      bodyArrows.push(arrow(pointsFrom(...point(0, 0.16 * inside), direction), 0.15));
      const distance = tunnelLength.get(entity);
      if (distance) addLine(tunnels, [centreX, centreY], point(0, distance));
    }
  }
  for (const x of layout.inputColumns) portArrows.push(arrow(pointsFrom(x + 0.5, -0.55, 2), 0.24));
  for (const x of layout.outputColumns) portArrows.push(arrow(pointsFrom(x + 0.5, layout.length + 0.55, 2), 0.24));

  context.clearRect(0, 0, view.width, view.height);
  context.save();
  context.translate(MARGIN * tile - view.left, MARGIN * tile - view.top);
  context.scale(tile, tile);
  context.lineJoin = 'round';
  const stroke = (path: Path2D, colour: string, width: number) => {
    context.strokeStyle = colour;
    context.lineWidth = width;
    context.stroke(path);
  };
  const fill = (paths: Path2D[], colour: string) => {
    context.fillStyle = colour;
    for (const path of paths) context.fill(path);
  };
  context.globalAlpha = 0.45;
  context.setLineDash([0.22, 0.18]);
  stroke(tunnels, colours.accent, 0.1);
  context.setLineDash([]);
  context.globalAlpha = 1;
  stroke(belts, colours.belt, 0.68);
  fill(bodies, colours.accent);
  // Arrows on tiny tiles are only noise.
  if (tile >= 8) {
    fill(beltArrows, colours.accent);
    fill(bodyArrows, colours.arrow);
  }
  fill(portArrows, colours.muted);
  context.restore();
}

type Point = readonly [number, number];
/** A position relative to an entity: how far to its right, and how far ahead of it. */
export type PointOf = (right: number, ahead: number) => Point;

export function pointsFrom(x: number, y: number, direction: Direction): PointOf {
  const [aheadX, aheadY] = STEP[direction];
  // Facing north (0, -1), right is east (1, 0).
  return (right, ahead) => [x + aheadX * ahead - aheadY * right, y + aheadY * ahead + aheadX * right];
}

function addLine(path: Path2D, start: Point, ...points: Point[]): void {
  path.moveTo(...start);
  for (const point of points) path.lineTo(...point);
}

function box([x1, y1]: Point, [x2, y2]: Point): Path2D {
  const path = new Path2D();
  path.roundRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1), 0.13);
  return path;
}

/** A chevron that points ahead. */
function arrow(point: PointOf, size: number): Path2D {
  const path = new Path2D();
  addLine(
    path,
    point(0, size),
    point(size, -size * 0.2),
    point(size, -size),
    point(0, size * 0.1),
    point(-size, -size),
    point(-size, -size * 0.2),
  );
  path.closePath();
  return path;
}
