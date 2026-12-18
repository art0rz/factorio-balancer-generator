import { type Network, NONE } from '../network.ts';
import { DIRECTIONS, type Direction, DX, DY, type Entity, type EntityKind, type Layout, splitterTiles } from './layout.ts';

export class LayoutError extends Error {
  override name = 'LayoutError';
}

interface Piece {
  entity: Entity;
  /** 0 for the left half of a splitter and every other entity, 1 for a splitter's right half. */
  side: 0 | 1;
}

export interface Trace {
  network: Network;
  /** Entities that no items pass. */
  unused: Entity[];
  /** The arc that every used belt and tunnel piece carries. */
  arcOf: Map<Entity, number>;
  /** The index in `network.splitters` of every splitter. */
  splitterOf: Map<Entity, number>;
}

/**
 * Rebuilds the splitter network from placed entities alone, following belt rules. It shares no
 * logic with the encoder, so it catches encoder mistakes. Throws LayoutError on anything the
 * generator should never place, such as side-loading, spills or unpaired tunnels.
 */
export function traceLayout(layout: Layout): Trace {
  const { width, length, tunnelGap } = layout;
  const key = (x: number, y: number) => y * width + x;
  const pieces = new Map<number, Piece & { x: number; y: number }>();
  const pieceAt = (x: number, y: number) => (x < 0 || x >= width ? undefined : pieces.get(key(x, y)));
  for (const entity of layout.entities) {
    const tiles = entity.kind === 'splitter' ? splitterTiles(entity) : [[entity.x, entity.y]];
    tiles.forEach(([x, y], side) => {
      if (x < 0 || y < 0 || x >= width || y >= length) throw new LayoutError(`${entity.kind} at ${x},${y} is out of bounds`);
      if (pieces.has(key(x, y))) throw new LayoutError(`Overlap at ${x},${y}`);
      pieces.set(key(x, y), { entity, side: side as 0 | 1, x, y });
    });
  }

  const pushesInto = (x: number, y: number): Direction[] => {
    const feeders = DIRECTIONS.filter((d) => {
      const source = pieceAt(x - DX[d], y - DY[d])?.entity;
      return source?.direction === d && source.kind !== 'tunnel-entrance';
    });
    return y === 0 && layout.inputColumns.includes(x) ? [...feeders, 2] : feeders;
  };
  for (const { entity, x, y } of pieces.values()) {
    const { kind, direction } = entity;
    const feeders = pushesInto(x, y);
    const where = `${kind} at ${x},${y}`;
    if (kind === 'splitter') {
      // Splitters only accept belts from behind; anything else facing them is a dead end.
      const stuck = feeders.find((d) => d !== direction && pieceAt(x - DX[d], y - DY[d])?.entity.kind !== 'splitter');
      if (stuck !== undefined) throw new LayoutError(`A belt runs into the side of the ${where}`);
    } else if (kind === 'tunnel-exit') {
      if (feeders.length > 0) throw new LayoutError(`Side-loading onto the ${where}`);
    } else {
      if (feeders.length !== 1) throw new LayoutError(`The ${where} has ${feeders.length} feeders`);
      const [feeder] = feeders;
      if (kind === 'belt' ? feeder === (direction + 2) % 4 : feeder !== direction)
        throw new LayoutError(`The ${where} is fed from the wrong side`);
    }
    if (kind === 'belt' || kind === 'tunnel-exit') {
      const atOutput = y === length - 1 && direction === 2 && layout.outputColumns.includes(x);
      if (!pieceAt(x + DX[direction], y + DY[direction]) && !atOutput) throw new LayoutError(`The ${where} spills`);
    }
  }

  const tunnelEnd = (x: number, y: number, d: Direction): [number, number] => {
    for (let step = 1; step <= tunnelGap + 1; step++) {
      const end = pieceAt(x + step * DX[d], y + step * DY[d]);
      if (!end || (end.entity.kind !== 'tunnel-entrance' && end.entity.kind !== 'tunnel-exit')) continue;
      if (end.entity.direction % 2 !== d % 2) continue;
      if (end.entity.kind === 'tunnel-exit' && end.entity.direction === d) return [end.x, end.y];
      break;
    }
    throw new LayoutError(`The tunnel at ${x},${y} has no matching exit`);
  };

  const splitters = layout.entities.filter((entity) => entity.kind === 'splitter');
  const network: Network = {
    arcCount: 0,
    splitters: splitters.map(() => ({ in: [NONE, NONE], out: [NONE, NONE] })),
    inputs: [],
    outputs: [],
  };
  const visited = new Set<Entity>(splitters);
  const outputsByColumn = new Map<number, number>();
  const arcOf = new Map<Entity, number>();

  /** Follows a belt to its consumer. Returns false if nothing accepts the items. */
  const follow = (startX: number, startY: number, from: Direction, arc: number): boolean => {
    let [x, y, d] = [startX, startY, from];
    const passed: Entity[] = [];
    // A dead end gives its arc number to the next belt, so only belts that arrive somewhere keep theirs.
    const arrive = () => {
      for (const entity of passed) arcOf.set(entity, arc);
      return true;
    };
    for (;;) {
      if (y === length && d === 2 && layout.outputColumns.includes(x)) {
        outputsByColumn.set(x, arc);
        return arrive();
      }
      const piece = pieceAt(x, y);
      if (!piece) {
        if (y >= length || y < 0 || x < 0 || x >= width) throw new LayoutError(`Items leave the layout at ${x},${y}`);
        return false;
      }
      const { entity, side } = piece;
      if (entity.kind === 'splitter') {
        if (entity.direction !== d) return false;
        network.splitters[splitters.indexOf(entity)].in[side] = arc;
        return arrive();
      }
      if (visited.has(entity)) throw new LayoutError(`Two belts meet at ${x},${y}`);
      visited.add(entity);
      passed.push(entity);
      d = entity.direction;
      if (entity.kind === 'tunnel-entrance') {
        [x, y] = tunnelEnd(x, y, d);
        visited.add(pieceAt(x, y)!.entity);
        passed.push(pieceAt(x, y)!.entity);
      }
      x += DX[d];
      y += DY[d];
    }
  };

  for (const x of layout.inputColumns) {
    const arc = network.arcCount++;
    network.inputs.push(arc);
    if (!follow(x, 0, 2, arc)) throw new LayoutError(`The input at column ${x} is a dead end`);
  }
  splitters.forEach((splitter, i) => {
    splitterTiles(splitter).forEach(([x, y], side) => {
      const arc = network.arcCount;
      if (!follow(x + DX[splitter.direction], y + DY[splitter.direction], splitter.direction, arc)) return;
      network.arcCount++;
      network.splitters[i].out[side] = arc;
    });
  });
  for (const x of layout.outputColumns) {
    const arc = outputsByColumn.get(x);
    if (arc === undefined) throw new LayoutError(`Nothing reaches the output at column ${x}`);
    network.outputs.push(arc);
  }

  const unused = layout.entities.filter((entity) => !visited.has(entity));
  const countUnused = (kind: EntityKind) => unused.filter((entity) => entity.kind === kind).length;
  if (countUnused('tunnel-entrance') !== countUnused('tunnel-exit')) throw new LayoutError('A tunnel piece has no partner');
  return { network, unused, arcOf, splitterOf: new Map(splitters.map((splitter, i) => [splitter, i])) };
}
