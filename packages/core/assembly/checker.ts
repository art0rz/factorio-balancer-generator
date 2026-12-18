/**
 * Tests a splitter network under many loads at once. This is the same calculation as `Simulation`
 * in src/flow.ts, which explains it and which judges the final result. Keep the two equal; the
 * tests compare them.
 *
 * Call `init` for every network, then fill in the arrays.
 */

const SETTLED: f64 = 1e-12;
const TOLERANCE: f64 = 1e-6;
const MAX_ROUNDS: i32 = 20_000;

/** What `testLoads` and `testSwitches` test, besides balance (0): as `MODES` in src/checker.ts. */
const THROUGHPUT: i32 = 1;
const EVEN_OUTPUTS: i32 = 2;

/** Loads tested side by side. As soon as one is done, the next one takes its place. */
const LANES: i32 = 8;
/** Bytes for one number per lane, and per pair of lanes, which one instruction handles. */
const ROW: usize = LANES * sizeof<f64>();
const PAIR: usize = 16;
/** Most loads that fit in `loads`. */
const MAX_LOADS: i32 = 64;

let inputCount: i32 = 0;
let outputCount: i32 = 0;
let arcCount: i32 = 0;
let portsEnd: usize = 0;

/** Arcs, as int32: four per splitter (both inputs, then both outputs), and the belts outside. */
let ports: usize = 0;
let inputs: usize = 0;
let outputs: usize = 0;
/** Belt capacities, as float64: per load the supply of every input, then the demand of every output. */
let loads: usize = 0;

/**
 * Per arc, one number per lane. Unconnected ports read the row after the last arc, which stays 0,
 * and write to the one after that.
 */
let offer: usize = 0;
let accept: usize = 0;
let demand: usize = 0;
let change: usize = 0;
let total: usize = 0;
let least: usize = 0;
let most: usize = 0;
let expected: usize = 0;
const loadOf = new StaticArray<i32>(LANES);
const rounds = new StaticArray<i32>(LANES);
const FREE: i32 = -1;

/** The stub runtime never frees memory by itself, so every network starts from the same address. */
const start: usize = heap.alloc(0);

let next: usize = 0;
function allocate(bytes: usize): usize {
  const at = next;
  next = (next + bytes + 15) & ~15;
  return at;
}

export function init(arcs: i32, splitters: i32, newInputs: i32, newOutputs: i32): void {
  arcCount = arcs;
  inputCount = newInputs;
  outputCount = newOutputs;
  next = (start + 15) & ~15;
  ports = allocate(<usize>splitters * 16);
  portsEnd = ports + <usize>splitters * 16;
  inputs = allocate(<usize>inputCount * 4);
  outputs = allocate(<usize>outputCount * 4);
  loads = allocate(<usize>MAX_LOADS * (inputCount + outputCount) * 8);
  offer = allocate(<usize>(arcCount + 2) * ROW);
  accept = allocate(<usize>(arcCount + 2) * ROW);
  demand = allocate(<usize>outputCount * ROW);
  change = allocate(ROW);
  total = allocate(ROW);
  least = allocate(ROW);
  most = allocate(ROW);
  expected = allocate(ROW);
  const missing = <i32>((next + 0xffff) >> 16) - memory.size();
  if (missing > 0 && memory.grow(missing) < 0) unreachable();
}

export function portsAt(): usize {
  return ports;
}
export function inputsAt(): usize {
  return inputs;
}
export function outputsAt(): usize {
  return outputs;
}
export function loadsAt(): usize {
  return loads;
}

/**
 * Tests the first `count` loads of the list. Returns the index of one that goes wrong, or -1.
 * - `THROUGHPUT`: the total flow must be as high as possible.
 * - balance (0): all outputs, which must be fully open, get the same, and no input is held back.
 * - `EVEN_OUTPUTS`: all outputs, which must be fully open, get the same once the flow settles.
 */
export function testLoads(count: i32, mode: i32): i32 {
  return test(0, count, mode, false);
}

/**
 * The same for every on/off combination of belts. The bits of the index say which inputs are on,
 * then which outputs. Except for `THROUGHPUT`, only the inputs are switched.
 */
export function testSwitches(mode: i32): i32 {
  return test(1, 1 << (mode === THROUGHPUT ? inputCount + outputCount : inputCount), mode, true);
}

function test(first: i32, end: i32, mode: i32, switches: bool): i32 {
  const throughput = mode === THROUGHPUT;
  memory.fill(offer, 0, <usize>(arcCount + 2) * ROW);
  memory.fill(accept, 0, <usize>(arcCount + 2) * ROW);
  memory.fill(demand, 0, <usize>outputCount * ROW);
  memory.fill(expected, 0, ROW);
  let running = 0;
  for (let lane = 0; lane < LANES; lane++) {
    loadOf[lane] = FREE;
    if (first < end) {
      fillLane(lane, first++, throughput, switches);
      running++;
    }
  }
  while (running > 0) {
    step();
    if (throughput) addOutputs();
    else compareOutputs();
    for (let lane = 0; lane < LANES; lane++) {
      const load = loadOf[lane];
      if (load === FREE) continue;
      let isReached: bool;
      if (throughput) isReached = abs(at(total, lane) - at(expected, lane)) < TOLERANCE;
      // Offers rise while the flow settles, so evenness is only known at the end.
      else if (mode === EVEN_OUTPUTS) isReached = at(change, lane) <= SETTLED && at(most, lane) - at(least, lane) < TOLERANCE;
      else {
        if (at(expected, lane) - at(most, lane) < -TOLERANCE) return load;
        isReached = at(expected, lane) - at(least, lane) < TOLERANCE;
      }
      if (isReached) {
        if (first < end) fillLane(lane, first++, throughput, switches);
        else {
          loadOf[lane] = FREE;
          running--;
        }
      } else if (at(change, lane) <= SETTLED || ++rounds[lane] > MAX_ROUNDS) return load;
    }
  }
  return -1;
}

function at(row: usize, lane: i32): f64 {
  return load<f64>(row + ((<usize>lane) << 3));
}
function arcAt(list: usize, i: i32): usize {
  return <usize>load<i32>(list + ((<usize>i) << 2)) * ROW;
}

/** Starts a load from empty belts. */
function fillLane(lane: i32, index: i32, throughput: bool, switches: bool): void {
  const column = (<usize>lane) << 3;
  for (let arc: usize = 0, last = <usize>arcCount * ROW; arc < last; arc += ROW) {
    store<f64>(offer + arc + column, 0);
    store<f64>(accept + arc + column, 1);
  }
  const listed = loads + <usize>index * (inputCount + outputCount) * 8;
  let supplied: f64 = 0;
  for (let i = 0; i < inputCount; i++) {
    const supply = switches ? <f64>((index >> i) & 1) : at(listed, i);
    store<f64>(offer + arcAt(inputs, i) + column, supply);
    supplied += supply;
  }
  let demanded: f64 = 0;
  for (let i = 0; i < outputCount; i++) {
    const wanted = !switches ? at(listed, inputCount + i) : throughput ? <f64>((index >> (inputCount + i)) & 1) : 1;
    store<f64>(accept + arcAt(outputs, i) + column, wanted);
    store<f64>(demand + <usize>i * ROW + column, wanted);
    demanded += wanted;
  }
  store<f64>(expected + column, throughput ? min(supplied, demanded) : min(supplied, <f64>outputCount) / <f64>outputCount);
  loadOf[lane] = index;
  rounds[lane] = 0;
}

/** An even split, or more to one side if the other cannot take its half. */
function share(sum: v128, other: v128): v128 {
  return f64x2.pmin(f64x2.splat(1), f64x2.pmax(f64x2.mul(sum, f64x2.splat(0.5)), f64x2.sub(sum, other)));
}

/** Updates every splitter once, in every lane, and sets `change` to the largest change. */
function step(): void {
  memory.fill(change, 0, ROW);
  const unused = <usize>arcCount * ROW;
  for (let port = ports; port < portsEnd; port += 16) {
    const a = <usize>load<i32>(port) * ROW;
    const b = <usize>load<i32>(port, 4) * ROW;
    const c = <usize>load<i32>(port, 8) * ROW;
    const d = <usize>load<i32>(port, 12) * ROW;
    const toA = a === unused ? unused + ROW : a;
    const toB = b === unused ? unused + ROW : b;
    const toC = c === unused ? unused + ROW : c;
    const toD = d === unused ? unused + ROW : d;
    for (let pair: usize = 0; pair < ROW; pair += PAIR) {
      const offerA = v128.load(offer + a + pair);
      const offerB = v128.load(offer + b + pair);
      const acceptC = v128.load(accept + c + pair);
      const acceptD = v128.load(accept + d + pair);
      const offered = f64x2.add(offerA, offerB);
      const accepted = f64x2.add(acceptC, acceptD);
      let largest = v128.load(change + pair);
      const nextC = share(offered, acceptD);
      const nextD = share(offered, acceptC);
      const nextA = share(accepted, offerB);
      const nextB = share(accepted, offerA);
      if (c !== unused) largest = f64x2.pmax(largest, f64x2.sub(nextC, v128.load(offer + c + pair)));
      if (d !== unused) largest = f64x2.pmax(largest, f64x2.sub(nextD, v128.load(offer + d + pair)));
      if (a !== unused) largest = f64x2.pmax(largest, f64x2.sub(v128.load(accept + a + pair), nextA));
      if (b !== unused) largest = f64x2.pmax(largest, f64x2.sub(v128.load(accept + b + pair), nextB));
      v128.store(change + pair, largest);
      v128.store(offer + toC + pair, nextC);
      v128.store(offer + toD + pair, nextD);
      v128.store(accept + toA + pair, nextA);
      v128.store(accept + toB + pair, nextB);
    }
  }
}

/** Sets `least` and `most` to the lowest and highest offer at any output. */
function compareOutputs(): void {
  for (let pair: usize = 0; pair < ROW; pair += PAIR) {
    let low = f64x2.splat(2);
    let high = f64x2.splat(0);
    for (let i = 0; i < outputCount; i++) {
      const offered = v128.load(offer + arcAt(outputs, i) + pair);
      low = f64x2.pmin(low, offered);
      high = f64x2.pmax(high, offered);
    }
    v128.store(least + pair, low);
    v128.store(most + pair, high);
  }
}

/** Sets `total` to what all outputs together can take. */
function addOutputs(): void {
  for (let pair: usize = 0; pair < ROW; pair += PAIR) {
    let sum = f64x2.splat(0);
    for (let i = 0; i < outputCount; i++)
      sum = f64x2.add(sum, f64x2.pmin(v128.load(offer + arcAt(outputs, i) + pair), v128.load(demand + <usize>i * ROW + pair)));
    v128.store(total + pair, sum);
  }
}
