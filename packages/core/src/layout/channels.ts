/**
 * Connects the rows of a placement with belts.
 *
 * Between two rows, every belt that changes column gets one horizontal run. Runs that do not
 * overlap share a line of tiles. Vertical belts cross a line by going underground, and where they
 * need room to surface, an empty line is added. Two empty lines are always enough, and one free
 * column is enough to untangle belts that trade places, so this never gets stuck.
 */
import { NONE } from '../network.ts';
import type { Direction, Entity, Layout } from './layout.ts';
import { BELT, EMPTY, SPLITTER_EAST, type Placement } from './placement.ts';

/** A horizontal run. Each end joins a vertical belt that comes from above or goes on below. */
interface Run {
  arc: number;
  a: number;
  aFromAbove: boolean;
  b: number;
  bFromAbove: boolean;
  /** Runs that must be on an earlier line, because they end a vertical belt in the same column. */
  waitingFor: number;
  /** The other half of a run that was split to untangle a cycle. */
  next: Run | null;
}

/**
 * What a vertical belt can be doing on a tile, as a set of bits: on the surface; at the upper end
 * of a tunnel; or 1, 2, 3... tiles below that end.
 */
const SURFACE = 1;
const UPPER_END = 2;

interface Line {
  /** Row of the placement whose splitters are on this line, or NONE. */
  row: number;
  runs: Run[];
  /** Per column, after this line: the arc that continues down, and what it can be doing here. */
  arcs: Int32Array;
  states: Uint16Array;
}

/** What the router knows when it is about to connect a row, and what that row then adds. */
interface Checkpoint {
  arcs: Int32Array;
  states: Uint16Array;
  unusedOutput: Uint8Array;
  lines: number;
  runLength: number;
}

export class ChannelRouter {
  private readonly width: number;
  private readonly undergroundBits: number;
  private readonly arcs: Int32Array;
  private readonly states: Uint16Array;
  /** Columns where an unused splitter output must not touch another belt. */
  private readonly unusedOutput: Uint8Array;
  private readonly runOf: (Run | null)[];
  private lines: Line[] | null = null;
  private lineCount = 0;
  private runLength = 0;
  /** Per row, for the placement that was last kept, and for the one that was last measured. */
  private kept: Checkpoint[] = [];
  private measured: Checkpoint[] = [];
  /** The rows that were connected again for the last measurement. The others are as in `kept`. */
  private firstMeasured = 0;
  private endMeasured = 0;

  constructor(width: number, arcCount: number, tunnelGap: number) {
    this.width = width;
    this.undergroundBits = (2 ** (tunnelGap + 1) - 1) << 1;
    this.arcs = new Int32Array(width);
    this.states = new Uint16Array(width);
    this.unusedOutput = new Uint8Array(width);
    this.runOf = new Array<Run | null>(arcCount).fill(null);
  }

  /**
   * The number of lines, and the total length of all horizontal runs. Null if the layout needs more
   * than `maxLength` lines, or more width.
   */
  measure(placement: Placement, maxLength: number): { length: number; runLength: number } | null {
    return this.connect(placement, maxLength, 1, Infinity) ? { length: this.lineCount, runLength: this.runLength } : null;
  }

  /** Remembers the last measured placement, so that `measureChange` can build on it. */
  keep(): void {
    for (let row = this.firstMeasured; row < this.endMeasured; row++) [this.kept[row], this.measured[row]] = [this.measured[row], this.kept[row]];
  }

  /** Like `measure`, for a placement that differs from the kept one only in the rows it has marked as changed. */
  measureChange(placement: Placement, maxLength: number): { length: number; runLength: number } | null {
    const { firstChanged, lastChanged } = placement;
    return this.connect(placement, maxLength, Math.max(1, firstChanged), lastChanged) ? { length: this.lineCount, runLength: this.runLength } : null;
  }

  /** Null if the layout needs to be wider. */
  build(placement: Placement, tunnelGap: number): Layout | null {
    this.lines = [];
    try {
      if (!this.connect(placement, Infinity, 1, Infinity)) return null;
      return {
        width: this.width,
        length: this.lineCount,
        tunnelGap,
        inputColumns: columnsOf(placement, 0),
        outputColumns: columnsOf(placement, placement.rowCount - 1),
        entities: createEntities(placement, this.lines),
      };
    } finally {
      this.lines = null;
    }
  }

  /**
   * Connects the rows from `first` on. The rows before it must be as in the kept placement, and so
   * must the rows after `lastChanged`. Once those also start from the same situation, the rest of
   * the result is known.
   */
  private connect(placement: Placement, maxLength: number, first: number, lastChanged: number): boolean {
    const { width, arcs, states, unusedOutput, kept, measured } = this;
    const { south, rowCount } = placement;
    while (measured.length < rowCount) {
      measured.push(this.createCheckpoint());
      kept.push(this.createCheckpoint());
    }
    this.firstMeasured = this.endMeasured = first;
    this.lineCount = 0;
    this.runLength = 0;
    if (first === 1) {
      unusedOutput.fill(0);
      for (let x = 0; x < width; x++) {
        arcs[x] = south[x];
        states[x] = south[x] === NONE ? 0 : SURFACE;
      }
    } else {
      const start = kept[first];
      arcs.set(start.arcs);
      states.set(start.states);
      unusedOutput.set(start.unusedOutput);
      for (let row = 1; row < first; row++) this.addKeptRow(row);
    }
    for (let row = first; row < rowCount; row++) {
      // The runs of a row depend on the row before it too.
      if (row > lastChanged + 1 && this.isSameAs(kept[row])) {
        for (let rest = row; rest < rowCount; rest++) this.addKeptRow(rest);
        return this.lineCount <= maxLength;
      }
      const checkpoint = measured[row];
      checkpoint.arcs.set(arcs);
      checkpoint.states.set(states);
      checkpoint.unusedOutput.set(unusedOutput);
      const { lineCount, runLength } = this;
      if (!this.addRow(placement, row) || this.lineCount > maxLength) return false;
      checkpoint.lines = this.lineCount - lineCount;
      checkpoint.runLength = this.runLength - runLength;
      this.endMeasured = row + 1;
    }
    return true;
  }

  private createCheckpoint(): Checkpoint {
    const { width } = this;
    return { arcs: new Int32Array(width), states: new Uint16Array(width), unusedOutput: new Uint8Array(width), lines: 0, runLength: 0 };
  }

  private addKeptRow(row: number): void {
    this.lineCount += this.kept[row].lines;
    this.runLength += this.kept[row].runLength;
  }

  private isSameAs(other: Checkpoint): boolean {
    const { width, arcs, states, unusedOutput } = this;
    for (let x = 0; x < width; x++) if (arcs[x] !== other.arcs[x] || states[x] !== other.states[x] || unusedOutput[x] !== other.unusedOutput[x]) return false;
    return true;
  }

  /** Connects a row to the previous one and places its splitters. Returns false if it needs more width. */
  private addRow(placement: Placement, row: number): boolean {
    const { width, arcs, states, unusedOutput } = this;
    const { kind, south, rowCount } = placement;
    if (!this.connectRow(placement, row)) return false;
    const start = row * width;
    const isLast = row === rowCount - 1;
    let hasSplitters = false;
    for (let x = 0; x < width && !hasSplitters; x++) hasSplitters = kind[start + x] > BELT;
    if (!hasSplitters && !isLast) return true;
    while (!this.rowFits(placement, row)) this.addLine(NONE, []);
    if (isLast) return true;
    this.addLine(row, []);
    for (let x = 0; x < width; x++) {
      if (kind[start + x] <= BELT) continue;
      arcs[x] = south[start + x];
      states[x] = arcs[x] === NONE ? 0 : SURFACE;
      unusedOutput[x] = arcs[x] === NONE ? 1 : 0;
    }
    this.recordColumns();
    return true;
  }

  /** Whether the splitters or outputs of a row can be on the next line. */
  private rowFits({ kind, north, rowCount }: Placement, row: number): boolean {
    const { width, states, unusedOutput } = this;
    const start = row * width;
    const isLast = row === rowCount - 1;
    for (let x = 0; x < width; x++) {
      if (!isLast && kind[start + x] <= BELT) continue;
      if (unusedOutput[x] || (north[start + x] !== NONE && !(states[x] & SURFACE))) return false;
    }
    return true;
  }

  /** Places every run between this row and the previous one. */
  private connectRow({ north, south }: Placement, row: number): boolean {
    const { width, runOf, arcs } = this;
    const above = (row - 1) * width;
    const below = row * width;
    const runs: Run[] = [];
    const addEnd = (arc: number, x: number, fromAbove: boolean) => {
      const run = runOf[arc];
      if (run) {
        run.b = x;
        run.bFromAbove = fromAbove;
        runs.push(run);
      } else runOf[arc] = { arc, a: x, aFromAbove: fromAbove, b: NONE, bFromAbove: false, waitingFor: 0, next: null };
    };
    for (let x = 0; x < width; x++) {
      const upper = south[above + x];
      const lower = north[below + x];
      if (upper === lower) continue;
      if (upper !== NONE) addEnd(upper, x, true);
      if (lower !== NONE) addEnd(lower, x, false);
    }
    if (runs.length === 0) return true;

    for (let x = 0; x < width; x++) {
      const upper = south[above + x];
      const lower = north[below + x];
      if (upper !== lower && upper !== NONE && lower !== NONE) runOf[lower]!.waitingFor++;
    }
    const releasedBy = (x: number, fromAbove: boolean) => {
      const lower = fromAbove ? north[below + x] : NONE;
      return lower === NONE ? null : runOf[lower];
    };
    const free = (x: number) => north[below + x] === NONE && arcs[x] === NONE;

    let ready = runs.filter((run) => run.waitingFor === 0);
    let remaining = runs.length;
    while (remaining > 0) {
      if (ready.length === 0) {
        const split = this.splitCycle(runs, south, above, free);
        if (!split) {
          for (const run of runs) runOf[run.arc] = null;
          return false;
        }
        runs.push(split.next!);
        remaining++;
        ready.push(split);
      }
      ready.sort((p, q) => Math.min(p.a, p.b) - Math.min(q.a, q.b));
      const line: Run[] = [];
      const later: Run[] = [];
      let edge = -1;
      for (const run of ready) {
        if (Math.min(run.a, run.b) > edge) {
          line.push(run);
          edge = Math.max(run.a, run.b);
        } else later.push(run);
      }
      for (let tries = 0; !this.lineFits(line); tries++) {
        if (tries > 2) throw new Error('Two empty lines did not make room for a run');
        this.addLine(NONE, []);
      }
      this.addLine(NONE, line);
      ready = later;
      for (const run of line) {
        run.waitingFor = -1;
        remaining--;
        this.runLength += Math.abs(run.a - run.b);
        for (const released of [releasedBy(run.a, run.aFromAbove), releasedBy(run.b, run.bFromAbove), run.next]) {
          if (released && --released.waitingFor === 0) ready.push(released);
        }
      }
    }
    for (const run of runs) runOf[run.arc] = null;
    return true;
  }

  /**
   * The remaining runs wait for each other in circles: each must end a vertical belt where the next
   * begins one. Splits the cheapest one over a free column and returns its first half.
   */
  private splitCycle(runs: Run[], south: Int32Array, above: number, free: (x: number) => boolean): Run | null {
    const { width, runOf } = this;
    const lowerEnd = (run: Run) => (run.aFromAbove ? run.b : run.a);
    const previous = (run: Run) => runOf[south[above + lowerEnd(run)]]!;
    let member = runs.find((run) => run.waitingFor > 0)!;
    for (const seen = new Set<Run>(); !seen.has(member); member = previous(member)) seen.add(member);

    let best: { run: Run; column: number } | null = null;
    let cost = Infinity;
    let run = member;
    do {
      for (let x = 0; x < width; x++) {
        const detour = Math.abs(run.a - x) + Math.abs(run.b - x) - Math.abs(run.a - run.b);
        if (detour < cost && free(x)) [best, cost] = [{ run, column: x }, detour];
      }
      run = previous(run);
    } while (run !== member);
    if (!best) return null;

    const { run: split, column } = best;
    const upper = split.aFromAbove ? split.a : split.b;
    const second: Run = { arc: split.arc, a: column, aFromAbove: true, b: lowerEnd(split), bFromAbove: false, waitingFor: split.waitingFor + 1, next: null };
    Object.assign(split, { a: upper, aFromAbove: true, b: column, bFromAbove: false, waitingFor: 0, next: second });
    // The run that used to come before this one must now release the second half.
    runOf[split.arc] = second;
    return split;
  }

  private lineFits(runs: readonly Run[]): boolean {
    const { arcs, states, unusedOutput, undergroundBits } = this;
    for (const run of runs) {
      if ((run.aFromAbove && !(states[run.a] & SURFACE)) || (run.bFromAbove && !(states[run.b] & SURFACE))) return false;
      const last = Math.max(run.a, run.b);
      for (let x = Math.min(run.a, run.b); x <= last; x++) {
        if (unusedOutput[x]) return false;
        if (x !== run.a && x !== run.b && arcs[x] !== NONE && !(((states[x] & ~SURFACE) << 1) & undergroundBits)) return false;
      }
    }
    return true;
  }

  private addLine(row: number, runs: Run[]): void {
    const { width, arcs, states, unusedOutput, undergroundBits } = this;
    let x = 0;
    const passFreely = (end: number) => {
      for (; x < end; x++) {
        const state = states[x];
        const below = state & ~SURFACE;
        states[x] = (state & SURFACE ? SURFACE | UPPER_END : 0) | (below ? SURFACE | ((below << 1) & undergroundBits) : 0);
      }
    };
    for (const run of runs) {
      const west = Math.min(run.a, run.b);
      const east = Math.max(run.a, run.b);
      passFreely(west);
      for (x = west + 1; x < east; x++) states[x] = ((states[x] & ~SURFACE) << 1) & undergroundBits;
      for (const [column, fromAbove] of [[run.a, run.aFromAbove], [run.b, run.bFromAbove]] as const) {
        arcs[column] = fromAbove ? NONE : run.arc;
        states[column] = fromAbove ? 0 : SURFACE;
      }
      x = east + 1;
    }
    passFreely(width);
    unusedOutput.fill(0);
    this.lineCount++;
    if (!this.lines) return;
    this.lines.push({ row, runs: runs.map((run) => ({ ...run })), arcs: new Int32Array(width), states: new Uint16Array(width) });
    this.recordColumns();
  }

  private recordColumns(): void {
    const line = this.lines?.at(-1);
    line?.arcs.set(this.arcs);
    line?.states.set(this.states);
  }
}

function columnsOf({ kind, width }: Placement, row: number): number[] {
  return Array.from({ length: width }, (_, x) => x).filter((x) => kind[row * width + x] !== EMPTY);
}

function createEntities(placement: Placement, lines: readonly Line[]): Entity[] {
  const { width, kind } = placement;
  const entities: Entity[] = [];
  /** Per tile: the direction of the vertical belt there, or NONE. */
  const vertical = new Int8Array(width * lines.length).fill(NONE);
  const current = new Array<Direction>(width).fill(2);
  lines.forEach(({ row, runs, arcs }, y) => {
    const isSplitter = (x: number) => row !== NONE && kind[row * width + x] > BELT;
    for (let x = 0; x < width; x++) if (arcs[x] !== NONE && !isSplitter(x)) vertical[y * width + x] = current[x];
    for (let x = 0; x < width; x++) {
      if (!isSplitter(x)) continue;
      // Facing south, a splitter's left tile is the eastern one.
      if (kind[row * width + x] === SPLITTER_EAST) entities.push({ kind: 'splitter', x, y, direction: 2 });
      current[x] = 2;
    }
    for (const run of runs) {
      const ends = [{ x: run.a, fromAbove: run.aFromAbove }, { x: run.b, fromAbove: run.bFromAbove }];
      const [from, to] = startsAtA(placement, run) ? ends : ends.reverse();
      const step = Math.sign(to.x - from.x);
      for (let x = from.x; x !== to.x; x += step) entities.push({ kind: 'belt', x, y, direction: step > 0 ? 1 : 3 });
      entities.push({ kind: 'belt', x: to.x, y, direction: to.fromAbove ? 0 : 2 });
      for (const end of ends) vertical[y * width + end.x] = NONE;
      if (!from.fromAbove) current[from.x] = 0;
      if (!to.fromAbove) current[to.x] = 2;
    }
  });
  for (let x = 0; x < width; x++) entities.push(...createVerticalBelts(lines, x, (y) => vertical[y * width + x]));
  return entities;
}

/** Whether items move from end `a` of the run to end `b`. */
function startsAtA(placement: Placement, run: Run): boolean {
  if (run.aFromAbove !== run.bFromAbove) return run.aFromAbove !== placement.runsUp(run.arc);
  // Both ends on one side: one is the splitter that this belt leaves or enters.
  const { kind, north, south, rowOf, ends, width } = placement;
  const [side, row] = run.aFromAbove ? [south, rowOf[ends.producer[run.arc]]] : [north, rowOf[ends.consumer[run.arc]]];
  const tile = row * width + run.a;
  const splitterAtA = kind[tile] > BELT && side[tile] === run.arc;
  return splitterAtA === run.aFromAbove;
}

/** Walks up one column and picks what the belts do on every tile, on the surface where possible. */
function createVerticalBelts(lines: readonly Line[], x: number, directionAt: (y: number) => number): Entity[] {
  const entities: Entity[] = [];
  /** The state needed on the tile being looked at. */
  let state = SURFACE;
  for (let y = lines.length - 1; y >= 0; y--) {
    const direction = directionAt(y) as Direction | typeof NONE;
    if (direction === NONE) {
      state = SURFACE;
      continue;
    }
    const above = y === 0 ? SURFACE : lines[y - 1].states[x];
    if (state === SURFACE) {
      if (above & SURFACE) entities.push({ kind: 'belt', x, y, direction });
      else {
        entities.push({ kind: direction === 0 ? 'tunnel-entrance' : 'tunnel-exit', x, y, direction });
        state = above & -above;
      }
    } else if (state === UPPER_END) {
      entities.push({ kind: direction === 0 ? 'tunnel-exit' : 'tunnel-entrance', x, y, direction });
      state = SURFACE;
    } else state >>= 1;
  }
  return entities;
}
