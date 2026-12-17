/**
 * Measures how long a placement gets once the router has connected its rows. This is the same
 * algorithm as `ChannelRouter` in src/layout/channels.ts, which explains it and which makes the
 * final layout. Keep the two equal; the tests compare them.
 *
 * One instance of this module serves one placement size. `init` must be called once, first.
 */

const NONE: i32 = -1;
/** Everything in a placement above this is half a splitter. */
const BELT: i32 = 1;
const SURFACE: u32 = 1;
const UPPER_END: u32 = 2;

@final
class Run {
  arc: i32 = 0;
  a: i32 = 0;
  aFromAbove: bool = false;
  b: i32 = 0;
  bFromAbove: bool = false;
  waitingFor: i32 = 0;
  next: Run | null = null;
  /** The last search for a cycle that came past this run. */
  seen: i32 = 0;

  @inline get west(): i32 {
    return min(this.a, this.b);
  }
  @inline get east(): i32 {
    return max(this.a, this.b);
  }
  @inline get lowerEnd(): i32 {
    return this.aFromAbove ? this.b : this.a;
  }

  start(arc: i32, a: i32, aFromAbove: bool, b: i32, waitingFor: i32): Run {
    this.arc = arc;
    this.a = a;
    this.aFromAbove = aFromAbove;
    this.b = b;
    this.bFromAbove = false;
    this.waitingFor = waitingFor;
    this.next = null;
    this.seen = 0;
    return this;
  }
}

@final
class Checkpoint {
  arcs: StaticArray<i32>;
  states: StaticArray<u16>;
  unusedOutput: StaticArray<u8>;
  lines: i32 = 0;
  runLength: i32 = 0;

  constructor(width: i32) {
    this.arcs = new StaticArray<i32>(width);
    this.states = new StaticArray<u16>(width);
    this.unusedOutput = new StaticArray<u8>(width);
  }
}

let width: i32 = 0;
let rowCount: i32 = 0;
let undergroundBits: u32 = 0;

// The placement, which the caller writes straight into this memory.
let kind: StaticArray<i32> = [];
let north: StaticArray<i32> = [];
let south: StaticArray<i32> = [];

let arcs: StaticArray<i32> = [];
let states: StaticArray<u16> = [];
let unusedOutput: StaticArray<u8> = [];
let lineCount: i32 = 0;
let totalRunLength: i32 = 0;

let kept: StaticArray<Checkpoint> = [];
let measured: StaticArray<Checkpoint> = [];
let firstMeasured: i32 = 0;
let endMeasured: i32 = 0;

let pool: StaticArray<Run> = [];
let pooled: i32 = 0;
let runOf: StaticArray<Run | null> = [];
let runs: StaticArray<Run> = [];
let runCount: i32 = 0;
let ready: StaticArray<Run> = [];
let readyCount: i32 = 0;
let later: StaticArray<Run> = [];
let line: StaticArray<Run> = [];
let search: i32 = 0;

export function init(newWidth: i32, newRowCount: i32, arcCount: i32, tunnelGap: i32): void {
  width = newWidth;
  rowCount = newRowCount;
  undergroundBits = ((1 << (tunnelGap + 1)) - 1) << 1;
  const size = width * rowCount;
  kind = new StaticArray<i32>(size);
  north = new StaticArray<i32>(size);
  south = new StaticArray<i32>(size);
  arcs = new StaticArray<i32>(width);
  states = new StaticArray<u16>(width);
  unusedOutput = new StaticArray<u8>(width);
  kept = createCheckpoints();
  measured = createCheckpoints();
  // Every column of both rows has at most one end of a run, and every run is split at most once.
  const most = 2 * width + 2;
  pool = new StaticArray<Run>(most);
  for (let i = 0; i < most; i++) pool[i] = new Run();
  runs = new StaticArray<Run>(most);
  ready = new StaticArray<Run>(most);
  later = new StaticArray<Run>(most);
  line = new StaticArray<Run>(most);
  runOf = new StaticArray<Run | null>(arcCount);
}

function createCheckpoints(): StaticArray<Checkpoint> {
  const result = new StaticArray<Checkpoint>(rowCount);
  for (let row = 0; row < rowCount; row++) result[row] = new Checkpoint(width);
  return result;
}

export function kindAt(): usize {
  return changetype<usize>(kind);
}
export function northAt(): usize {
  return changetype<usize>(north);
}
export function southAt(): usize {
  return changetype<usize>(south);
}

/** Total length of all runs in the last measurement. */
export function runLength(): i32 {
  return totalRunLength;
}

/** Remembers the last measured placement, so that `measure` can build on it. */
export function keep(): void {
  for (let row = firstMeasured; row < endMeasured; row++) {
    const checkpoint = kept[row];
    kept[row] = measured[row];
    measured[row] = checkpoint;
  }
}

/**
 * The number of lines, or -1 if that is more than `maxLength` or the placement needs more width.
 * Connects the rows from `first` (at least 1) on. The rows before it must be as in the kept
 * placement, and so must the rows after `lastChanged`. Once those also start from the same
 * situation, the rest of the result is known.
 */
export function measure(maxLength: f64, first: i32, lastChanged: i32): i32 {
  firstMeasured = endMeasured = first;
  lineCount = 0;
  totalRunLength = 0;
  if (first === 1) {
    memory.fill(changetype<usize>(unusedOutput), 0, width);
    for (let x = 0; x < width; x++) startBelow(x, south[x]);
  } else {
    const start = kept[first];
    copyColumns(arcs, start.arcs, states, start.states, unusedOutput, start.unusedOutput);
    for (let row = 1; row < first; row++) addKeptRow(row);
  }
  for (let row = first; row < rowCount; row++) {
    // The runs of a row depend on the row before it too.
    if (row > lastChanged + 1 && isSameAs(kept[row])) {
      for (let rest = row; rest < rowCount; rest++) addKeptRow(rest);
      return <f64>lineCount <= maxLength ? lineCount : -1;
    }
    const checkpoint = measured[row];
    copyColumns(checkpoint.arcs, arcs, checkpoint.states, states, checkpoint.unusedOutput, unusedOutput);
    const linesBefore = lineCount;
    const runLengthBefore = totalRunLength;
    if (!addRow(row) || <f64>lineCount > maxLength) return -1;
    checkpoint.lines = lineCount - linesBefore;
    checkpoint.runLength = totalRunLength - runLengthBefore;
    endMeasured = row + 1;
  }
  return lineCount;
}

function copyColumns(
  toArcs: StaticArray<i32>,
  fromArcs: StaticArray<i32>,
  toStates: StaticArray<u16>,
  fromStates: StaticArray<u16>,
  toUnused: StaticArray<u8>,
  fromUnused: StaticArray<u8>,
): void {
  memory.copy(changetype<usize>(toArcs), changetype<usize>(fromArcs), (<usize>width) << 2);
  memory.copy(changetype<usize>(toStates), changetype<usize>(fromStates), (<usize>width) << 1);
  memory.copy(changetype<usize>(toUnused), changetype<usize>(fromUnused), width);
}

function addKeptRow(row: i32): void {
  lineCount += kept[row].lines;
  totalRunLength += kept[row].runLength;
}

function isSameAs(other: Checkpoint): bool {
  const otherArcs = other.arcs;
  const otherStates = other.states;
  const otherUnused = other.unusedOutput;
  for (let x = 0; x < width; x++)
    if (arcs[x] !== otherArcs[x] || states[x] !== otherStates[x] || unusedOutput[x] !== otherUnused[x]) return false;
  return true;
}

function startBelow(x: i32, arc: i32): void {
  arcs[x] = arc;
  states[x] = <u16>(arc === NONE ? 0 : SURFACE);
}

/** Connects a row to the previous one and places its splitters. Returns false if it needs more width. */
function addRow(row: i32): bool {
  const start = row * width;
  if (!connectRow(start - width, start)) return false;
  const isLast = row === rowCount - 1;
  let hasSplitters = false;
  for (let x = 0; x < width && !hasSplitters; x++) hasSplitters = kind[start + x] > BELT;
  if (!hasSplitters && !isLast) return true;
  while (!rowFits(start, isLast)) addLine(0);
  if (isLast) return true;
  addLine(0);
  for (let x = 0; x < width; x++) {
    if (kind[start + x] <= BELT) continue;
    const arc = south[start + x];
    startBelow(x, arc);
    unusedOutput[x] = <u8>(arc === NONE);
  }
  return true;
}

/** Whether the splitters or outputs of a row can be on the next line. */
function rowFits(start: i32, isLast: bool): bool {
  for (let x = 0; x < width; x++) {
    if (!isLast && kind[start + x] <= BELT) continue;
    if (unusedOutput[x] || (north[start + x] !== NONE && !(states[x] & SURFACE))) return false;
  }
  return true;
}

function addEnd(arc: i32, x: i32, fromAbove: bool): void {
  const run = runOf[arc];
  if (run) {
    run.b = x;
    run.bFromAbove = fromAbove;
    runs[runCount++] = run;
  } else runOf[arc] = pool[pooled++].start(arc, x, fromAbove, NONE, 0);
}

/** Places every run between two rows, given by the first tile of each. */
function connectRow(above: i32, below: i32): bool {
  runCount = 0;
  pooled = 0;
  readyCount = 0;
  for (let x = 0; x < width; x++) {
    const upper = south[above + x];
    const lower = north[below + x];
    if (upper === lower) continue;
    if (upper !== NONE) addEnd(upper, x, true);
    if (lower !== NONE) addEnd(lower, x, false);
  }
  if (runCount === 0) return true;

  for (let x = 0; x < width; x++) {
    const upper = south[above + x];
    const lower = north[below + x];
    if (upper !== lower && upper !== NONE && lower !== NONE) runOf[lower]!.waitingFor++;
  }
  for (let i = 0; i < runCount; i++) if (runs[i].waitingFor === 0) ready[readyCount++] = runs[i];
  let remaining = runCount;
  let fits = true;
  while (remaining > 0) {
    if (readyCount === 0) {
      const split = splitCycle(above, below);
      if (!split) {
        fits = false;
        break;
      }
      runs[runCount++] = split.next!;
      remaining++;
      ready[readyCount++] = split;
    }
    sortReady();
    let onLine = 0;
    let left = 0;
    let edge = -1;
    for (let i = 0; i < readyCount; i++) {
      const run = ready[i];
      if (run.west > edge) {
        line[onLine++] = run;
        edge = run.east;
      } else later[left++] = run;
    }
    while (!lineFits(onLine)) addLine(0);
    addLine(onLine);
    const free = ready;
    ready = later;
    later = free;
    readyCount = left;
    for (let i = 0; i < onLine; i++) {
      const run = line[i];
      run.waitingFor = -1;
      remaining--;
      totalRunLength += run.east - run.west;
      if (run.aFromAbove) releaseBelow(below + run.a);
      if (run.bFromAbove) releaseBelow(below + run.b);
      release(run.next);
    }
  }
  for (let i = 0; i < runCount; i++) runOf[runs[i].arc] = null;
  return fits;
}

function releaseBelow(tile: i32): void {
  const lower = north[tile];
  if (lower !== NONE) release(runOf[lower]);
}

function release(run: Run | null): void {
  if (run && --run.waitingFor === 0) ready[readyCount++] = run;
}

/** From west to east. Runs that start in the same column keep their order. */
function sortReady(): void {
  for (let i = 1; i < readyCount; i++) {
    const run = ready[i];
    const west = run.west;
    let j = i - 1;
    for (; j >= 0 && ready[j].west > west; j--) ready[j + 1] = ready[j];
    ready[j + 1] = run;
  }
}

/** Splits the cheapest run of a cycle over a free column and returns its first half. */
function splitCycle(above: i32, below: i32): Run | null {
  let member = runs[0];
  for (let i = 0; i < runCount; i++) {
    if (runs[i].waitingFor <= 0) continue;
    member = runs[i];
    break;
  }
  search++;
  while (member.seen !== search) {
    member.seen = search;
    member = runOf[south[above + member.lowerEnd]]!;
  }
  let best: Run | null = null;
  let column = 0;
  let cost = i32.MAX_VALUE;
  let run = member;
  do {
    for (let x = 0; x < width; x++) {
      const detour = abs(run.a - x) + abs(run.b - x) - abs(run.a - run.b);
      if (detour >= cost || north[below + x] !== NONE || arcs[x] !== NONE) continue;
      best = run;
      column = x;
      cost = detour;
    }
    run = runOf[south[above + run.lowerEnd]]!;
  } while (run !== member);
  if (!best) return null;

  const upper = best.aFromAbove ? best.a : best.b;
  const second = pool[pooled++].start(best.arc, column, true, best.lowerEnd, best.waitingFor + 1);
  best.start(best.arc, upper, true, column, 0);
  best.next = second;
  runOf[best.arc] = second;
  return best;
}

function lineFits(count: i32): bool {
  for (let i = 0; i < count; i++) {
    const run = line[i];
    const a = run.a;
    const b = run.b;
    if ((run.aFromAbove && !(states[a] & SURFACE)) || (run.bFromAbove && !(states[b] & SURFACE))) return false;
    const last = run.east;
    for (let x = run.west; x <= last; x++) {
      if (unusedOutput[x]) return false;
      if (x !== a && x !== b && arcs[x] !== NONE && !(((<u32>states[x] & ~SURFACE) << 1) & undergroundBits)) return false;
    }
  }
  return true;
}

/** Adds a line with the first `count` runs of `line`. */
function addLine(count: i32): void {
  let x = 0;
  for (let i = 0; i < count; i++) {
    const run = line[i];
    const west = run.west;
    const east = run.east;
    passFreely(x, west);
    for (x = west + 1; x < east; x++) states[x] = <u16>(((<u32>states[x] & ~SURFACE) << 1) & undergroundBits);
    startBelow(run.a, run.aFromAbove ? NONE : run.arc);
    startBelow(run.b, run.bFromAbove ? NONE : run.arc);
    x = east + 1;
  }
  passFreely(x, width);
  memory.fill(changetype<usize>(unusedOutput), 0, width);
  lineCount++;
}

/** Lets the vertical belts in these columns go one tile further, eight columns at a time. */
function passFreely(x: i32, end: i32): void {
  const surface = i16x8.splat(<i16>SURFACE);
  for (; x + 8 <= end; x += 8) {
    const at = changetype<usize>(states) + ((<usize>x) << 1);
    const state = v128.load(at);
    const below = v128.andnot(state, surface);
    const none = i16x8.splat(0);
    const fromSurface = v128.and(i16x8.ne(v128.and(state, surface), none), i16x8.splat(<i16>(SURFACE | UPPER_END)));
    const fromBelow = v128.and(i16x8.ne(below, none), v128.or(surface, v128.and(i16x8.shl(below, 1), i16x8.splat(<i16>undergroundBits))));
    v128.store(at, v128.or(fromSurface, fromBelow));
  }
  for (; x < end; x++) {
    const state: u32 = states[x];
    const below = state & ~SURFACE;
    states[x] = <u16>((state & SURFACE ? SURFACE | UPPER_END : 0) | (below ? SURFACE | ((below << 1) & undergroundBits) : 0));
  }
}
