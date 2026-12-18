import { TUNNEL_PIECE_COST } from '../minimize.ts';
import { NONE } from '../network.ts';
import type { NetworkPlan } from '../plan.ts';
import { Cnf } from './cnf.ts';
import {
  type Align,
  type BeltGroups,
  beltOffsets,
  DIRECTIONS,
  type Direction,
  DX,
  DY,
  type Entity,
  type Layout,
  opposite,
  outputOffset,
  rightOf,
} from './layout.ts';

export interface GridSize {
  width: number;
  length: number;
  tunnelGap: number;
}

export interface Encoding {
  cnf: Cnf;
  decode(isTrue: (variable: number) => boolean): Layout;
}

/** The variables of one tile. Arrays of four are indexed by direction. */
interface Tile {
  /** A belt's contents move in this direction into / out of the tile, on the surface. */
  enters: number[];
  leaves: number[];
  belt: number;
  entrance: number[];
  exit: number[];
  splitterLeft: number[];
  splitterRight: number[];
  /** A tunnel heading this way reaches this tile, to pass below it or come up here. */
  tunnel: number[];
  /** Belt colours, as binary numbers. Tunnels have one per axis. */
  colourIn: number[];
  colourOut: number[];
  colourBelow: [number[], number[]];
  /** Set on a splitter's left tile: its kind, and whether its sides are swapped. */
  kind: number[];
  swapIn: number;
  swapOut: number;
}

/**
 * Describes every layout of the plan on a grid as a SAT problem.
 *
 * Every belt, tunnel and splitter side has exactly one feeder, so side-loading is never used.
 * First and last rows that could simply be deleted are forbidden: a problem without a solution
 * therefore says nothing about shorter grids.
 *
 * `maxBeltCost` limits what belts and tunnels together may cost, and `align` where the outputs go.
 */
export function encodeLayout(
  plan: NetworkPlan,
  { width, length, tunnelGap }: GridSize,
  {
    maxBeltCost = Infinity,
    align = 'none',
    groups = null,
  }: { maxBeltCost?: number | undefined; align?: Align | undefined; groups?: BeltGroups | null | undefined } = {},
): Encoding {
  const cnf = new Cnf();
  const colourBits = Math.max(1, Math.ceil(Math.log2(plan.colours)));
  const tiles: Tile[] = Array.from({ length: width * length }, () => ({
    enters: cnf.variablesOf(4),
    leaves: cnf.variablesOf(4),
    belt: cnf.variable(),
    entrance: cnf.variablesOf(4),
    exit: cnf.variablesOf(4),
    splitterLeft: cnf.variablesOf(4),
    splitterRight: cnf.variablesOf(4),
    tunnel: cnf.variablesOf(4),
    colourIn: cnf.variablesOf(colourBits),
    colourOut: cnf.variablesOf(colourBits),
    colourBelow: [cnf.variablesOf(colourBits), cnf.variablesOf(colourBits)],
    kind: cnf.variablesOf(plan.kinds.length),
    swapIn: cnf.variable(),
    swapOut: cnf.variable(),
  }));
  const tileAt = (x: number, y: number): Tile | null => (x < 0 || y < 0 || x >= width || y >= length ? null : tiles[y * width + x]);

  /** Under the condition (a clause prefix of negated literals), the colour has this value. */
  const requireColour = (unless: number[], colour: number[], value: number) =>
    colour.forEach((bit, i) => cnf.add(...unless, (value >> i) & 1 ? bit : -bit));
  const requireSameColour = (unless: number[], a: number[], b: number[]) =>
    a.forEach((bit, i) => {
      cnf.add(...unless, -bit, b[i]);
      cnf.add(...unless, bit, -b[i]);
    });

  // Clauses for unused splitter sides slow the solver down, so leave them out when every side is used.
  const hasUnused = (side: 'in' | 'out') => plan.kinds.some((kind) => kind[side].includes(NONE));
  const unusedInputs = hasUnused('in');
  const unusedOutputs = hasUnused('out');

  const inputs = encodeColumns(cnf, beltOffsets(plan.inputs, groups), width);
  const outputs = encodeColumns(cnf, beltOffsets(plan.outputs, groups), width);
  const inputColumns = inputs.columns;
  const outputColumns = outputs.columns;
  const offset = outputOffset(plan.inputs, plan.outputs, align, groups);
  if (offset !== null)
    inputs.starts.forEach((start, x) => cnf.add(-start, ...(outputs.starts[x + offset] ? [outputs.starts[x + offset]] : [])));

  const encodeTile = (x: number, y: number) => {
    const tile = tileAt(x, y)!;
    cnf.atMostOne([tile.belt, ...tile.entrance, ...tile.exit, ...tile.splitterLeft, ...tile.splitterRight]);
    cnf.atMostOne(tile.enters);
    cnf.atMostOne(tile.leaves);
    cnf.add(-tile.belt, ...tile.enters);
    cnf.add(-tile.belt, ...tile.leaves);
    requireSameColour([-tile.belt], tile.colourIn, tile.colourOut);

    for (const d of DIRECTIONS) {
      const ahead = tileAt(x + DX[d], y + DY[d]);
      const behind = tileAt(x - DX[d], y - DY[d]);
      cnf.add(-tile.enters[d], -tile.leaves[opposite(d)]);
      cnf.add(-tile.entrance[d], tile.enters[d]);
      cnf.add(-tile.exit[d], tile.leaves[d]);
      cnf.add(-tile.enters[d], tile.belt, tile.entrance[d], tile.splitterLeft[d], tile.splitterRight[d]);
      cnf.add(-tile.leaves[d], tile.belt, tile.exit[d], tile.splitterLeft[d], tile.splitterRight[d]);

      if (ahead) {
        cnf.add(-tile.leaves[d], ahead.enters[d]);
        cnf.add(tile.leaves[d], -ahead.enters[d]);
        requireSameColour([-tile.leaves[d]], tile.colourOut, ahead.colourIn);
      } else if (d === 2) {
        cnf.add(-tile.leaves[d], outputColumns[x]);
        cnf.add(tile.leaves[d], -outputColumns[x]);
        requireColour([-tile.leaves[d]], tile.colourOut, plan.outputColour);
      } else cnf.add(-tile.leaves[d]);
      if (!behind) {
        if (d === 2) {
          cnf.add(-tile.enters[d], inputColumns[x]);
          cnf.add(tile.enters[d], -inputColumns[x]);
          requireColour([-tile.enters[d]], tile.colourIn, plan.inputColour);
        } else cnf.add(-tile.enters[d]);
      }
      encodeSplitter(tile, x, y, d);
      for (const half of [tile.splitterLeft[d], tile.splitterRight[d]]) {
        if (!unusedInputs) cnf.add(-half, tile.enters[d]);
        if (!unusedOutputs) cnf.add(-half, tile.leaves[d]);
      }
      if (unusedOutputs) encodeUnusedSplitterOutput(tile, ahead, d);
      encodeTunnel(tile, x, y, d);
    }
    cnf.atMostOne(tile.kind);
    for (const kind of tile.kind) cnf.add(-kind, ...tile.splitterLeft);
  };

  const encodeSplitter = (tile: Tile, x: number, y: number, d: Direction) => {
    const side = rightOf(d);
    const right = tileAt(x + DX[side], y + DY[side]);
    const left = tileAt(x - DX[side], y - DY[side]);
    cnf.add(-tile.splitterLeft[d], ...(right ? [right.splitterRight[d]] : []));
    cnf.add(-tile.splitterRight[d], ...(left ? [left.splitterLeft[d]] : []));
    if (!right) return;
    cnf.add(-tile.splitterLeft[d], ...tile.kind);
    plan.kinds.forEach((kind, i) => {
      const unless = [-tile.splitterLeft[d], -tile.kind[i]];
      const port = (mayBeUnused: boolean, unlessPort: number[], used: number, colour: number[], value: number) => {
        if (value === NONE) cnf.add(...unlessPort, -used);
        else {
          if (mayBeUnused) cnf.add(...unlessPort, used);
          requireColour(unlessPort, colour, value);
        }
      };
      const bothPorts = (
        swap: number,
        direction: 'enters' | 'leaves',
        colour: 'colourIn' | 'colourOut',
        [first, second]: readonly number[],
      ) => {
        const mayBeUnused = direction === 'enters' ? unusedInputs : unusedOutputs;
        port(mayBeUnused, [...unless, swap], tile[direction][d], tile[colour], first);
        port(mayBeUnused, [...unless, swap], right[direction][d], right[colour], second);
        if (first === second) {
          cnf.add(...unless, -swap);
          return;
        }
        port(mayBeUnused, [...unless, -swap], tile[direction][d], tile[colour], second);
        port(mayBeUnused, [...unless, -swap], right[direction][d], right[colour], first);
      };
      bothPorts(tile.swapIn, 'enters', 'colourIn', kind.in);
      bothPorts(tile.swapOut, 'leaves', 'colourOut', kind.out);
    });
  };

  /** A splitter pushes items into anything that accepts them, so an unused output must face a dead end. */
  const encodeUnusedSplitterOutput = (tile: Tile, ahead: Tile | null, d: Direction) => {
    for (const half of [tile.splitterLeft[d], tile.splitterRight[d]]) {
      const unless = [-half, tile.leaves[d]];
      if (!ahead) cnf.add(...unless);
      else
        for (const taker of [ahead.belt, ...ahead.entrance, ...ahead.exit, ahead.splitterLeft[d], ahead.splitterRight[d]])
          cnf.add(...unless, -taker);
    }
  };

  const encodeTunnel = (tile: Tile, x: number, y: number, d: Direction) => {
    const ahead = tileAt(x + DX[d], y + DY[d]);
    const behind = tileAt(x - DX[d], y - DY[d]);
    const axis = d % 2;
    if (behind) {
      cnf.add(-tile.tunnel[d], behind.entrance[d], behind.tunnel[d]);
      cnf.add(-tile.tunnel[d], -behind.exit[d]);
      cnf.add(-behind.entrance[d], tile.tunnel[d]);
      cnf.add(-behind.tunnel[d], behind.exit[d], tile.tunnel[d]);
      requireSameColour([-behind.entrance[d]], behind.colourIn, tile.colourBelow[axis]);
      requireSameColour([-behind.tunnel[d], behind.exit[d]], behind.colourBelow[axis], tile.colourBelow[axis]);
    } else cnf.add(-tile.tunnel[d]);
    if (!ahead) {
      cnf.add(-tile.entrance[d]);
      cnf.add(-tile.tunnel[d], tile.exit[d]);
    }
    cnf.add(-tile.exit[d], tile.tunnel[d]);
    requireSameColour([-tile.exit[d]], tile.colourBelow[axis], tile.colourOut);
    // Another tunnel piece on the same line would pair with the wrong end.
    const back = opposite(d);
    for (const other of [tile.entrance[d], tile.entrance[back], tile.exit[back]]) cnf.add(-tile.tunnel[d], -other);
    if (d < back) cnf.add(-tile.tunnel[d], -tile.tunnel[back]);

    const exits: number[] = [];
    for (let step = 1; step <= tunnelGap + 1; step++) {
      const end = tileAt(x + step * DX[d], y + step * DY[d]);
      if (end) exits.push(end.exit[d]);
    }
    cnf.add(-tile.entrance[d], ...exits);
  };

  for (let y = 0; y < length; y++) for (let x = 0; x < width; x++) encodeTile(x, y);
  plan.kinds.forEach((kind, i) =>
    cnf.exactly(
      kind.count,
      tiles.map((tile) => tile.kind[i]),
    ),
  );

  if (maxBeltCost < Infinity)
    cnf.atMostWeight(
      maxBeltCost,
      tiles.flatMap(({ belt, entrance }) => {
        const tunnel = cnf.variable();
        for (const literal of entrance) cnf.add(-literal, tunnel);
        return [
          { literal: belt, weight: 1 },
          { literal: tunnel, weight: 2 * TUNNEL_PIECE_COST },
        ];
      }),
    );

  for (const y of [0, length - 1]) {
    const useful = Array.from({ length: width }, (_, x) => {
      const tile = tileAt(x, y)!;
      const reason = cnf.variable();
      cnf.add(-reason, tile.belt, ...tile.entrance, ...tile.exit, ...tile.splitterLeft, ...tile.splitterRight);
      cnf.add(-reason, -tile.belt, -tile.enters[2], -tile.leaves[2]);
      return reason;
    });
    cnf.add(...useful);
  }

  return {
    cnf,
    decode(isTrue) {
      const columns = (used: number[]) => used.flatMap((variable, x) => (isTrue(variable) ? [x] : []));
      const entities: Entity[] = [];
      tiles.forEach((tile, i) => {
        const position = { x: i % width, y: Math.floor(i / width) };
        for (const direction of DIRECTIONS) {
          if (isTrue(tile.belt) && isTrue(tile.leaves[direction])) entities.push({ kind: 'belt', ...position, direction });
          if (isTrue(tile.entrance[direction])) entities.push({ kind: 'tunnel-entrance', ...position, direction });
          if (isTrue(tile.exit[direction])) entities.push({ kind: 'tunnel-exit', ...position, direction });
          if (isTrue(tile.splitterLeft[direction])) entities.push({ kind: 'splitter', ...position, direction });
        }
      });
      return { width, length, tunnelGap, inputColumns: columns(inputColumns), outputColumns: columns(outputColumns), entities };
    },
  };
}

/** One variable per column. The belts are at these offsets from the first one, which can be anywhere in the width. */
function encodeColumns(cnf: Cnf, offsets: number[], width: number): { columns: number[]; starts: number[] } {
  const columns = cnf.variablesOf(width);
  const starts = cnf.variablesOf(Math.max(0, width - offsets[offsets.length - 1]));
  cnf.exactlyOne(starts);
  starts.forEach((start, first) => columns.forEach((column, x) => cnf.add(-start, offsets.includes(x - first) ? column : -column)));
  return { columns, starts };
}
