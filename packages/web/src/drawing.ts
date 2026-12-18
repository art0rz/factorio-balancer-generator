import { type Direction, type Entity, type Layout, splitterTiles } from '@factorio-balancer/core';
import type { Analysis, Highlight, Switches, Target } from './analysis.ts';

export interface Drawing {
  layout: Layout;
  /** Entities by the row they are in. */
  rows: Entity[][];
  /** The entity on every tile, by `x,y`. */
  at: Map<string, Entity>;
  /** For belts: the direction that items move in when they enter the tile. */
  entersFrom: Map<Entity, Direction>;
  /** Tiles that an entrance's tunnel covers, up to and including its exit. */
  tunnelLength: Map<Entity, number>;
  /** For splitters: which sides have a belt, as left and right input, then left and right output. */
  usedSides: Map<Entity, boolean[]>;
}

export interface Theme {
  belt: string;
  accent: string;
  arrow: string;
  muted: string;
  text: string;
  /** The background, which also outlines bodies so that they stand apart from flow bands. */
  background: string;
  font: string;
}

/** What the reader has set or points at, on top of the layout itself. */
export interface Overlay {
  analysis: Analysis;
  switches: Switches;
  /** Per arc, in full belts; null when the flow does not settle. */
  flow: Float64Array | null;
  highlight: Highlight | null;
  /** How far the belts have moved, in tiles; null keeps the arrows still. */
  travelled: number | null;
}

const STEP = [
  [0, -1],
  [1, 0],
  [0, 1],
  [-1, 0],
] as const;

/**
 * Free tiles around the layout. Above: column numbers, what each input supplies, and the arrows of
 * the inputs. Below the same, the other way round. On the left: row numbers.
 */
export const MARGIN = { top: 3, bottom: 3, left: 2, right: 1 };
/** Dimmed things keep this much of their colour. */
const DIMMED = 0.22;
/** Flow bands, in steps of a tenth of a belt, so that a few paths cover them all. */
const FLOW_STEPS = 10;
/** How wide the band of a full belt is, in tiles. The belt itself is 0.68. */
const FULL_BAND = 0.6;
const TEXT_SIZE = 11;
/** Below this many pixels per tile, the labels at the inputs and outputs do not fit. */
const LABEL_TILE = 26;

const key = (x: number, y: number) => `${x},${y}`;

/** Works out once what every redraw needs. */
export function prepareDrawing(layout: Layout): Drawing {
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
  return { layout, rows, at, entersFrom, tunnelLength, usedSides };
}

/** What is at a point, in tiles from the layout's corner. The margins above and below belong to the inputs and outputs. */
export function targetAt({ layout, at }: Drawing, x: number, y: number): Target | null {
  const column = Math.floor(x);
  if (y < 0 && y >= -MARGIN.top) {
    const index = layout.inputColumns.indexOf(column);
    return index < 0 ? null : { kind: 'input', index };
  }
  if (y >= layout.length && y < layout.length + MARGIN.bottom) {
    const index = layout.outputColumns.indexOf(column);
    return index < 0 ? null : { kind: 'output', index };
  }
  const entity = at.get(key(column, Math.floor(y)));
  return entity ? { kind: 'entity', entity } : null;
}

/** Groups of shapes that share a colour, each in a bright and a dimmed version. */
class Layer {
  readonly bright = new Path2D();
  readonly dimmed = new Path2D();
  readonly brightFills: Path2D[] = [];
  readonly dimmedFills: Path2D[] = [];

  path(dim: boolean): Path2D {
    return dim ? this.dimmed : this.bright;
  }

  fills(dim: boolean): Path2D[] {
    return dim ? this.dimmedFills : this.brightFills;
  }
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
  theme: Theme,
  overlay: Overlay | null = null,
): void {
  const { layout, rows, entersFrom, tunnelLength, usedSides } = drawing;
  const { tile } = view;
  const highlight = overlay?.highlight ?? null;
  const flow = overlay?.flow ?? null;
  const tunnels = new Layer();
  const belts = new Layer();
  const bodies = new Layer();
  const beltArrows = new Layer();
  const bodyArrows = new Layer();
  const ports = new Layer();
  /** Flow bands by dimmed or not, then by tenths of a belt. */
  const bands = new Map<string, Path2D>();
  const band = (arc: number | undefined, dim: boolean, start: Point, ...points: Point[]) => {
    if (!flow || arc === undefined || arc < 0) return;
    const step = Math.round(flow[arc] * FLOW_STEPS);
    if (step === 0) return;
    const name = `${dim} ${step}`;
    if (!bands.has(name)) bands.set(name, new Path2D());
    addLine(bands.get(name)!, start, ...points);
  };
  const arcOf = (entity: Entity) => overlay?.analysis.arcOf.get(entity);
  const isDimmed = (entity: Entity) => {
    if (!highlight || !overlay) return false;
    const splitter = overlay.analysis.splitterOf.get(entity);
    if (splitter !== undefined) return !highlight.splitters.has(splitter);
    const arc = arcOf(entity);
    return arc === undefined || !highlight.arcs.has(arc);
  };
  const isMoving = (arc: number | undefined) =>
    overlay?.travelled !== null && overlay?.travelled !== undefined && (!flow || (arc !== undefined && flow[arc] > 0.001));

  // Tunnels can start above the window, so look a little further up and down.
  const first = Math.max(0, Math.floor(view.top / tile) - MARGIN.top - layout.tunnelGap - 2);
  const last = Math.min(layout.length - 1, Math.ceil((view.top + view.height) / tile) - MARGIN.top + layout.tunnelGap + 2);
  for (const entity of rows.slice(first, last + 1).flat()) {
    const { kind, direction } = entity;
    const dim = isDimmed(entity);
    const [centreX, centreY] = [entity.x + 0.5, entity.y + 0.5];
    const point = pointsFrom(centreX, centreY, direction);
    if (kind === 'splitter') {
      const used = usedSides.get(entity)!;
      const index = overlay?.analysis.splitterOf.get(entity);
      const arcs = index === undefined ? null : overlay!.analysis.network.splitters[index];
      // The entity's own tile is the splitter's left half.
      for (const side of [0, 1]) {
        if (used[side]) {
          addLine(belts.path(dim), point(side, -0.5), point(side, 0));
          band(arcs?.in[side], dim, point(side, -0.5), point(side, 0));
        }
        if (used[side + 2]) {
          addLine(belts.path(dim), point(side, 0), point(side, 0.5));
          band(arcs?.out[side], dim, point(side, 0), point(side, 0.5));
        }
        bodyArrows.fills(dim).push(arrow(pointsFrom(...point(side, -0.02), direction), 0.17));
      }
      bodies.fills(dim).push(box(point(-0.44, -0.3), point(1.44, 0.3)));
    } else if (kind === 'belt') {
      const entry = entersFrom.get(entity) ?? direction;
      const [inX, inY] = STEP[entry];
      const start: Point = [centreX - inX * 0.5, centreY - inY * 0.5];
      addLine(belts.path(dim), start, [centreX, centreY], point(0, 0.5));
      const arc = arcOf(entity);
      band(arc, dim, start, [centreX, centreY], point(0, 0.5));
      beltArrows.fills(dim).push(arrow(isMoving(arc) ? movingPoint(entity, entry, overlay!.travelled!) : point, 0.2));
    } else {
      const inside = kind === 'tunnel-entrance' ? 1 : -1;
      addLine(belts.path(dim), point(0, -0.5 * inside), [centreX, centreY]);
      band(arcOf(entity), dim, point(0, -0.5 * inside), [centreX, centreY]);
      bodies.fills(dim).push(box(point(-0.42, -0.08 * inside), point(0.42, 0.4 * inside)));
      bodyArrows.fills(dim).push(arrow(pointsFrom(...point(0, 0.16 * inside), direction), 0.15));
      const distance = tunnelLength.get(entity);
      if (distance) addLine(tunnels.path(dim), [centreX, centreY], point(0, distance));
    }
  }
  const network = overlay?.analysis.network;
  const portDimmed = (arc: number | undefined) => highlight !== null && (arc === undefined || !highlight.arcs.has(arc));
  layout.inputColumns.forEach((x, i) => {
    const off = overlay && overlay.switches.inputs[i] === 0;
    const shape = arrow(pointsFrom(x + 0.5, -0.55, 2), 0.24);
    (off ? ports.dimmedFills : ports.fills(portDimmed(network?.inputs[i]))).push(shape);
  });
  layout.outputColumns.forEach((x, i) => {
    const blocked = overlay && !overlay.switches.outputs[i];
    // A blocked output is a bar across the belt.
    const shape = blocked
      ? box([x + 0.18, layout.length + 0.4], [x + 0.82, layout.length + 0.62])
      : arrow(pointsFrom(x + 0.5, layout.length + 0.55, 2), 0.24);
    ports.fills(Boolean(blocked) || portDimmed(network?.outputs[i])).push(shape);
  });

  context.clearRect(0, 0, view.width, view.height);
  context.save();
  context.translate(MARGIN.left * tile - view.left, MARGIN.top * tile - view.top);
  context.scale(tile, tile);
  context.lineJoin = 'round';
  const both = (paint: (layer: Layer, dim: boolean) => void, layer: Layer) => {
    for (const dim of [true, false]) {
      context.globalAlpha = dim ? DIMMED : 1;
      paint(layer, dim);
    }
    context.globalAlpha = 1;
  };
  const stroke = (colour: string, width: number) => (layer: Layer, dim: boolean) => {
    context.strokeStyle = colour;
    context.lineWidth = width;
    context.stroke(layer.path(dim));
  };
  const fill = (colour: string) => (layer: Layer, dim: boolean) => {
    context.fillStyle = colour;
    for (const path of layer.fills(dim)) context.fill(path);
  };
  context.setLineDash([0.22, 0.18]);
  for (const dim of [true, false]) {
    context.globalAlpha = 0.45 * (dim ? DIMMED : 1);
    stroke(theme.accent, 0.1)(tunnels, dim);
  }
  context.setLineDash([]);
  both(stroke(theme.belt, 0.68), belts);
  // The flow is a band in the belt, as wide as the share of a full belt it carries. It is the only
  // bright thing on belts, so that its width reads at a glance.
  context.strokeStyle = theme.accent;
  for (const [name, path] of bands) {
    const [dim, step] = name.split(' ');
    context.globalAlpha = 0.9 * (dim === 'true' ? DIMMED : 1);
    context.lineWidth = (FULL_BAND * Number(step)) / FLOW_STEPS;
    context.stroke(path);
  }
  context.globalAlpha = 1;
  if (flow) {
    context.lineWidth = 0.08;
    for (const dim of [true, false]) {
      context.globalAlpha = dim ? DIMMED : 1;
      context.strokeStyle = theme.background;
      for (const path of bodies.fills(dim)) context.stroke(path);
    }
  }
  both(fill(theme.accent), bodies);
  // Arrows on tiny tiles are only noise.
  if (tile >= 8) {
    if (flow) {
      // Dark arrows show on the band and on the bare belt alike.
      for (const dim of [true, false]) {
        context.globalAlpha = 0.55 * (dim ? DIMMED : 1);
        fill(theme.arrow)(beltArrows, dim);
      }
      context.globalAlpha = 1;
    } else both(fill(theme.accent), beltArrows);
    both(fill(theme.arrow), bodyArrows);
  }
  both(fill(theme.muted), ports);
  context.restore();
  drawLabels(context, drawing, view, theme, overlay);
}

/** Column and row numbers, and what every input and output carries. */
function drawLabels(
  context: CanvasRenderingContext2D,
  { layout }: Drawing,
  view: { left: number; top: number; width: number; height: number; tile: number },
  theme: Theme,
  overlay: Overlay | null,
): void {
  const { tile } = view;
  const toX = (x: number) => (x + MARGIN.left) * tile - view.left;
  const toY = (y: number) => (y + MARGIN.top) * tile - view.top;
  context.font = `${TEXT_SIZE}px ${theme.font}`;
  context.textBaseline = 'middle';
  const write = (text: string, x: number, y: number, colour: string, align: CanvasTextAlign = 'center') => {
    const [px, py] = [toX(x), toY(y)];
    if (px < -40 || px > view.width + 40 || py < -20 || py > view.height + 20) return;
    context.fillStyle = colour;
    context.textAlign = align;
    context.fillText(text, px, py);
  };

  const columnStep = rulerStep(tile, String(layout.width).length);
  for (let x = 0; x < layout.width; x++) {
    if ((x + 1) % columnStep !== 0 && x !== 0) continue;
    const isInput = layout.inputColumns.includes(x);
    const isOutput = layout.outputColumns.includes(x);
    write(String(x + 1), x + 0.5, -2.5, isInput ? theme.text : theme.muted);
    write(String(x + 1), x + 0.5, layout.length + 2.5, isOutput ? theme.text : theme.muted);
  }
  const rowStep = rulerStep(tile, 1, true);
  for (let y = 0; y < layout.length; y++)
    if ((y + 1) % rowStep === 0 || y === 0) write(String(y + 1), -0.35, y + 0.5, theme.muted, 'right');

  if (!overlay || tile < LABEL_TILE) return;
  const { analysis, switches, flow } = overlay;
  const share = (arc: number) => (flow ? `${Math.round(flow[arc] * 100)}%` : '?');
  layout.inputColumns.forEach((x, i) =>
    write(switches.inputs[i] > 0 ? share(analysis.network.inputs[i]) : 'off', x + 0.5, -1.5, theme.text),
  );
  layout.outputColumns.forEach((x, i) =>
    write(switches.outputs[i] ? share(analysis.network.outputs[i]) : 'shut', x + 0.5, layout.length + 1.5, theme.text),
  );
}

/** Numbers every this many columns or rows, so that they do not overlap. */
function rulerStep(tile: number, digits: number, vertical = false): number {
  const needed = vertical ? TEXT_SIZE * 1.4 : digits * TEXT_SIZE * 0.6 + 6;
  return [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((step) => step * tile >= needed) ?? 1000;
}

type Point = readonly [number, number];
/** A position relative to an entity: how far to its right, and how far ahead of it. */
export type PointOf = (right: number, ahead: number) => Point;

export function pointsFrom(x: number, y: number, direction: Direction): PointOf {
  const [aheadX, aheadY] = STEP[direction];
  // Facing north (0, -1), right is east (1, 0).
  return (right, ahead) => [x + aheadX * ahead - aheadY * right, y + aheadY * ahead + aheadX * right];
}

/**
 * Where an arrow is once the belt has moved: it runs from the edge it enters at, through the middle,
 * to the edge it leaves at, turning in the middle.
 */
export function movingPoint(belt: Entity, entry: Direction, travelled: number): PointOf {
  const along = travelled - Math.floor(travelled);
  const [centreX, centreY] = [belt.x + 0.5, belt.y + 0.5];
  if (along < 0.5) {
    const [dx, dy] = STEP[entry];
    return pointsFrom(centreX - dx * (0.5 - along), centreY - dy * (0.5 - along), entry);
  }
  const [dx, dy] = STEP[belt.direction];
  return pointsFrom(centreX + dx * (along - 0.5), centreY + dy * (along - 0.5), belt.direction);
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
