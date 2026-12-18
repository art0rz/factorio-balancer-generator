/**
 * Where the router puts things: the splitters in rows, with every longer belt given a column in
 * each row that it passes. Row 0 holds the inputs and the last row the outputs.
 */
import { type Network, NONE } from '../network.ts';
import type { Rng } from '../random.ts';
import { type BeltGroups, beltOffsets, spanOf } from './layout.ts';

export const EMPTY = 0;
/** A belt on its way to another row, or an input or output. */
export const BELT = 1;
/** The west and east halves of a splitter. */
export const SPLITTER_WEST = 2;
export const SPLITTER_EAST = 3;

/** Who is at each end of every arc: a splitter, or NONE for a network input or output. */
export interface Ends {
  producer: Int32Array;
  consumer: Int32Array;
}

export function findEnds(network: Network): Ends {
  const producer = new Int32Array(network.arcCount).fill(NONE);
  const consumer = new Int32Array(network.arcCount).fill(NONE);
  network.splitters.forEach((splitter, i) => {
    for (const arc of splitter.in) if (arc !== NONE) consumer[arc] = i;
    for (const arc of splitter.out) if (arc !== NONE) producer[arc] = i;
  });
  return { producer, consumer };
}

interface Tiles {
  kind: Int32Array;
  north: Int32Array;
  south: Int32Array;
}

export class Placement {
  readonly network: Network;
  readonly ends: Ends;
  readonly width: number;
  readonly rowCount: number;
  /** The first output is this many columns east of the first input, or null if it can be anywhere. */
  readonly outputOffset: number | null;
  /** The row of every splitter. */
  readonly rowOf: Int32Array;
  /** Per tile: what is there, and which arcs it has on its north and south side (or NONE). */
  readonly kind: Int32Array;
  readonly north: Int32Array;
  readonly south: Int32Array;
  /** Per tile: the splitter index, or NONE. */
  readonly splitter: Int32Array;
  /** The first and last row changed since the last `copyChanges` or `copyFrom`. None if first > last. */
  firstChanged = Infinity;
  lastChanged = -1;

  /** Pass `tiles` to choose where most of the data is stored. */
  constructor(network: Network, ends: Ends, width: number, rowCount: number, outputOffset: number | null, tiles?: Tiles) {
    const size = width * rowCount;
    this.network = network;
    this.ends = ends;
    this.width = width;
    this.rowCount = rowCount;
    this.outputOffset = outputOffset;
    this.rowOf = new Int32Array(network.splitters.length).fill(NONE);
    this.kind = tiles?.kind ?? new Int32Array(size);
    this.north = tiles?.north ?? new Int32Array(size);
    this.south = tiles?.south ?? new Int32Array(size);
    this.north.fill(NONE);
    this.south.fill(NONE);
    this.splitter = new Int32Array(size).fill(NONE);
  }

  copyFrom(other: Placement): void {
    this.rowOf.set(other.rowOf);
    this.kind.set(other.kind);
    this.north.set(other.north);
    this.south.set(other.south);
    this.splitter.set(other.splitter);
    this.firstChanged = Infinity;
    this.lastChanged = -1;
  }

  /**
   * Makes two placements equal again that only differ in the rows that one of them has changed
   * since they were equal. Much faster than copying everything.
   */
  copyChanges(other: Placement): void {
    const end = (Math.max(this.lastChanged, other.lastChanged) + 1) * this.width;
    for (let tile = Math.min(this.firstChanged, other.firstChanged) * this.width; tile < end; tile++) {
      this.kind[tile] = other.kind[tile];
      this.north[tile] = other.north[tile];
      this.south[tile] = other.south[tile];
      this.splitter[tile] = other.splitter[tile];
    }
    this.rowOf.set(other.rowOf);
    this.firstChanged = other.firstChanged = Infinity;
    this.lastChanged = other.lastChanged = -1;
  }

  clone(tiles?: Tiles): Placement {
    const copy = new Placement(this.network, this.ends, this.width, this.rowCount, this.outputOffset, tiles);
    copy.copyFrom(this);
    return copy;
  }

  set(tile: number, kind: number, north: number, south: number, splitter: number): void {
    this.kind[tile] = kind;
    this.north[tile] = north;
    this.south[tile] = south;
    this.splitter[tile] = splitter;
    this.markChanged(tile);
  }

  clear(tile: number): void {
    this.set(tile, EMPTY, NONE, NONE, NONE);
  }

  swap(a: number, b: number): void {
    swapValues(this.kind, a, b);
    swapValues(this.north, a, b);
    swapValues(this.south, a, b);
    swapValues(this.splitter, a, b);
    this.markChanged(a);
    this.markChanged(b);
  }

  /** Crosses the two belts on one side of a splitter. */
  swapArcs(side: 'north' | 'south', west: number): void {
    swapValues(this[side], west, west + 1);
    this.markChanged(west);
  }

  private markChanged(tile: number): void {
    const row = Math.floor(tile / this.width);
    if (row < this.firstChanged) this.firstChanged = row;
    if (row > this.lastChanged) this.lastChanged = row;
  }

  /** The first and last row that this arc passes between its ends. Empty if first > last. */
  passedRows(arc: number): [number, number] {
    const from = this.producerRow(arc);
    const to = this.consumerRow(arc);
    return to > from ? [from + 1, to - 1] : [to, from];
  }

  /** Belts that run back up to an earlier row, or to their own. */
  runsUp(arc: number): boolean {
    return this.consumerRow(arc) <= this.producerRow(arc);
  }

  private producerRow(arc: number): number {
    const splitter = this.ends.producer[arc];
    return splitter === NONE ? 0 : this.rowOf[splitter];
  }

  private consumerRow(arc: number): number {
    const splitter = this.ends.consumer[arc];
    return splitter === NONE ? this.rowCount - 1 : this.rowOf[splitter];
  }
}

function swapValues(values: Int32Array, a: number, b: number): void {
  const value = values[a];
  values[a] = values[b];
  values[b] = value;
}

/**
 * Orders the splitters so that few belts run backwards, then puts each one in the row after its
 * latest supplier. Returns row numbers from 1.
 */
export function assignRows(network: Network, ends: Ends, rng: Rng): number[] {
  const count = network.splitters.length;
  const placed = new Array<boolean>(count).fill(false);
  const order: number[] = [];
  while (order.length < count) {
    let candidates: number[] = [];
    let fewest = Infinity;
    for (let i = 0; i < count; i++) {
      if (placed[i]) continue;
      // Suppliers that are still missing would have to run backwards. Prefer splitters with some supply.
      const supplies = network.splitters[i].in.filter((arc) => arc !== NONE);
      const missing = supplies.filter(
        (arc) => ends.producer[arc] !== NONE && ends.producer[arc] !== i && !placed[ends.producer[arc]],
      ).length;
      const score = missing + (missing === supplies.length ? 10 : 0);
      if (score < fewest) [fewest, candidates] = [score, []];
      if (score === fewest) candidates.push(i);
    }
    const next = candidates[rng.int(candidates.length)];
    placed[next] = true;
    order.push(next);
  }
  const rows = new Array<number>(count).fill(0);
  for (const i of order) {
    let row = 1;
    for (const arc of network.splitters[i].in) {
      const supplier = arc === NONE ? NONE : ends.producer[arc];
      if (supplier !== NONE) row = Math.max(row, rows[supplier] + 1);
    }
    rows[i] = row;
  }
  return rows;
}

/** The most tiles that any row needs. */
export function neededWidth(network: Network, ends: Ends, rows: readonly number[], groups: BeltGroups | null = null): number {
  const last = Math.max(...rows) + 1;
  const used = new Array<number>(last + 1).fill(0);
  used[0] = spanOf(network.inputs.length, groups);
  used[last] = spanOf(network.outputs.length, groups);
  for (const row of rows) used[row] += 2;
  for (let arc = 0; arc < network.arcCount; arc++) {
    const from = ends.producer[arc] === NONE ? 0 : rows[ends.producer[arc]];
    const to = ends.consumer[arc] === NONE ? last : rows[ends.consumer[arc]];
    const [first, end] = to > from ? [from + 1, to - 1] : [to, from];
    for (let row = first; row <= end; row++) used[row]++;
  }
  return Math.max(...used);
}

/** A first arrangement: every row sorted by where its belts come from. */
export function createPlacement(
  network: Network,
  ends: Ends,
  rows: readonly number[],
  width: number,
  outputOffset: number | null = null,
  groups: BeltGroups | null = null,
): Placement {
  const placement = new Placement(network, ends, width, Math.max(...rows) + 2, outputOffset);
  rows.forEach((row, i) => (placement.rowOf[i] = row));
  const passing = Array.from({ length: placement.rowCount }, (): number[] => []);
  for (let arc = 0; arc < network.arcCount; arc++) {
    const [first, last] = placement.passedRows(arc);
    for (let row = first; row <= last; row++) passing[row].push(arc);
  }

  const column = new Float64Array(network.arcCount).fill(width / 2);
  const average = (arcs: number[]) => arcs.reduce((total, arc) => total + column[arc], 0) / Math.max(1, arcs.length);
  const fill = (row: number, items: { size: number; target: number; put: (tile: number) => void }[]) => {
    items.sort((a, b) => a.target - b.target);
    let room = width - items.reduce((total, item) => total + item.size, 0);
    let x = 0;
    for (const item of items) {
      const skip = Math.min(room, Math.max(0, Math.round(item.target - (item.size - 1) / 2) - x));
      room -= skip;
      x += skip;
      item.put(row * width + x);
      x += item.size;
    }
  };
  const belt = (arc: number, north: number, south: number, target: number) => ({
    size: 1,
    target,
    put: (tile: number) => {
      placement.set(tile, BELT, north, south, NONE);
      column[arc] = tile % width;
    },
  });

  const inputOffsets = beltOffsets(network.inputs.length, groups);
  const outputOffsets = beltOffsets(network.outputs.length, groups);
  const inputSpan = spanOf(network.inputs.length, groups);
  const outputSpan = spanOf(network.outputs.length, groups);
  // Both ends in the middle, keeping their distance if they must be in line.
  const offset = outputOffset ?? Math.floor((inputSpan - outputSpan) / 2);
  const span = Math.max(inputSpan, offset + outputSpan) - Math.min(0, offset);
  const start = Math.floor((width - span) / 2) - Math.min(0, offset);
  fill(
    0,
    network.inputs.map((arc, i) => belt(arc, NONE, arc, start + inputOffsets[i])),
  );
  for (let row = 1; row < placement.rowCount - 1; row++) {
    const items = passing[row].map((arc) => belt(arc, arc, arc, column[arc]));
    rows.forEach((splitterRow, i) => {
      if (splitterRow !== row) return;
      const { in: from, out } = network.splitters[i];
      const known = from.filter((arc) => arc !== NONE);
      items.push({
        size: 2,
        target: average(known),
        put(tile) {
          const [west, east] = from[0] !== NONE && from[1] !== NONE && column[from[0]] > column[from[1]] ? [from[1], from[0]] : from;
          placement.set(tile, SPLITTER_WEST, west, out[0], i);
          placement.set(tile + 1, SPLITTER_EAST, east, out[1], i);
          out.forEach((arc, side) => {
            if (arc !== NONE) column[arc] = (tile % width) + side;
          });
        },
      });
    });
    fill(row, items);
  }
  const end = outputOffset === null ? Math.floor((width - outputSpan) / 2) : start + outputOffset;
  const outputs = [...network.outputs].sort((a, b) => column[a] - column[b]);
  fill(
    placement.rowCount - 1,
    outputs.map((arc, i) => belt(arc, arc, NONE, end + outputOffsets[i])),
  );
  return placement;
}

/** Makes one random change. Returns false, possibly leaving a mess, if the change did not fit. */
export function mutate(placement: Placement, rng: Rng): boolean {
  const { width, rowCount, kind } = placement;
  const choice = rng.next();
  if (choice < 0.12) return moveToOtherRow(placement, rng);
  const row = rng.int(rowCount);
  const at = (x: number) => row * width + x;
  if (row === 0 || row === rowCount - 1) {
    if (choice < 0.4) {
      const west = rng.int(2) === 0;
      // Ends that must stay in line move together.
      if (placement.outputOffset === null) return shiftRow(placement, row, west);
      const edge = west ? 0 : width - 1;
      if (kind[edge] !== EMPTY || kind[(rowCount - 1) * width + edge] !== EMPTY) return false;
      return shiftRow(placement, 0, west) && shiftRow(placement, rowCount - 1, west);
    }
    const used = Array.from({ length: width }, (_, x) => at(x)).filter((tile) => kind[tile] !== EMPTY);
    placement.swap(used[rng.int(used.length)], used[rng.int(used.length)]);
    return true;
  }
  const x = rng.int(width);
  if (choice < 0.3) {
    const tile = kind[at(x)] === SPLITTER_EAST ? at(x) - 1 : at(x);
    if (kind[tile] !== SPLITTER_WEST) return false;
    placement.swapArcs(rng.int(2) === 0 ? 'north' : 'south', tile);
    return true;
  }
  // Most changes are local, because distant swaps rarely help once the layout has taken shape.
  const other = rng.next() < 0.6 ? x + rng.int(7) - 3 : rng.int(width);
  if (choice < 0.6) {
    const isSingle = (column: number) => column >= 0 && column < width && kind[at(column)] <= BELT;
    if (x === other || !isSingle(x) || !isSingle(other) || (kind[at(x)] === EMPTY && kind[at(other)] === EMPTY)) return false;
    placement.swap(at(x), at(other));
    return true;
  }
  if (choice < 0.7) return shiftPart(placement, row, x, rng.int(2) === 0);
  const isPair = (column: number) =>
    column >= 0 && column + 1 < width && kind[at(column)] !== SPLITTER_EAST && kind[at(column + 1)] !== SPLITTER_WEST;
  if (Math.abs(x - other) < 2) return Math.abs(x - other) === 1 && slideSplitter(placement, row, Math.min(x, other));
  if (!isPair(x) || !isPair(other)) return false;
  placement.swap(at(x), at(other));
  placement.swap(at(x + 1), at(other + 1));
  return true;
}

/** Swaps a splitter with the single tile next to it. `x` is the westmost of the three tiles. */
function slideSplitter(placement: Placement, row: number, x: number): boolean {
  const { kind, width } = placement;
  if (x < 0 || x + 2 >= width) return false;
  const tile = row * width + x;
  if (kind[tile] === SPLITTER_WEST && kind[tile + 2] <= BELT) {
    placement.swap(tile + 1, tile + 2);
    placement.swap(tile, tile + 1);
    return true;
  }
  if (kind[tile] <= BELT && kind[tile + 1] === SPLITTER_WEST) {
    placement.swap(tile, tile + 1);
    placement.swap(tile + 1, tile + 2);
    return true;
  }
  return false;
}

/** Moves everything in a row by one column. */
function shiftRow(placement: Placement, row: number, west: boolean): boolean {
  const { width, kind } = placement;
  const first = row * width;
  const last = first + width - 1;
  if (kind[west ? first : last] !== EMPTY) return false;
  if (west) for (let tile = first; tile < last; tile++) placement.swap(tile, tile + 1);
  else for (let tile = last; tile > first; tile--) placement.swap(tile, tile - 1);
  return true;
}

/** Moves everything between `x` and the nearest empty tile by one column, towards that tile. */
function shiftPart(placement: Placement, row: number, x: number, west: boolean): boolean {
  const { width, kind } = placement;
  const step = west ? -1 : 1;
  const start = row * width;
  if (kind[start + x] === EMPTY || kind[start + x] === (west ? SPLITTER_WEST : SPLITTER_EAST)) return false;
  let hole = x;
  while (hole >= 0 && hole < width && kind[start + hole] !== EMPTY) hole += step;
  if (hole < 0 || hole >= width) return false;
  for (; hole !== x; hole -= step) placement.swap(start + hole, start + hole - step);
  return true;
}

/** Moves a splitter to a neighbouring row, adding and removing the belts that pass other rows. */
function moveToOtherRow(placement: Placement, rng: Rng): boolean {
  const { network, width, rowCount, kind, north, south, rowOf } = placement;
  const moving = rng.int(network.splitters.length);
  const from = rowOf[moving];
  const to = from + (rng.int(2) === 0 ? -1 : 1);
  if (to < 1 || to > rowCount - 2) return false;
  const arcs = [...new Set([...network.splitters[moving].in, ...network.splitters[moving].out])].filter((arc) => arc !== NONE);
  const before = arcs.map((arc) => placement.passedRows(arc));
  rowOf[moving] = to;
  const after = arcs.map((arc) => placement.passedRows(arc));

  let home = from * width;
  while (placement.splitter[home] !== moving) home++;
  const column = home % width;
  const sides = [north[home], south[home], north[home + 1], south[home + 1]];
  placement.clear(home);
  placement.clear(home + 1);
  const contains = ([first, last]: [number, number], row: number) => row >= first && row <= last;
  arcs.forEach((arc, i) => {
    for (let row = before[i][0]; row <= before[i][1]; row++) {
      if (contains(after[i], row)) continue;
      for (let tile = row * width; tile < (row + 1) * width; tile++)
        if (kind[tile] === BELT && north[tile] === arc && south[tile] === arc) placement.clear(tile);
    }
  });

  const nearest = (row: number, fits: (tile: number) => boolean) => {
    for (let distance = 0; distance < width; distance++) {
      for (const x of [column - distance, column + distance]) if (x >= 0 && x < width && fits(row * width + x)) return row * width + x;
    }
    return NONE;
  };
  const target = nearest(to, (tile) => (tile + 1) % width !== 0 && kind[tile] === EMPTY && kind[tile + 1] === EMPTY);
  if (target === NONE) return false;
  placement.set(target, SPLITTER_WEST, sides[0], sides[1], moving);
  placement.set(target + 1, SPLITTER_EAST, sides[2], sides[3], moving);
  for (let i = 0; i < arcs.length; i++) {
    for (let row = after[i][0]; row <= after[i][1]; row++) {
      if (contains(before[i], row)) continue;
      const tile = nearest(row, (t) => kind[t] === EMPTY);
      if (tile === NONE) return false;
      placement.set(tile, BELT, arcs[i], arcs[i], NONE);
    }
  }
  return true;
}
