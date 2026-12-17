import { MEASURER } from '../assembly.generated.ts';
import { loadAssembly } from '../assembly.ts';
import type { Placement } from './placement.ts';

/** See assembly/measurer.ts. */
interface Exports {
  memory: WebAssembly.Memory;
  init(width: number, rowCount: number, arcCount: number, tunnelGap: number): void;
  kindAt(): number;
  northAt(): number;
  southAt(): number;
  measure(maxLength: number, first: number, lastChanged: number): number;
  runLength(): number;
  keep(): void;
}

const createInstance = loadAssembly<Exports>(MEASURER);

/**
 * Measures how long changed placements get, many times faster than `ChannelRouter` can. It only
 * connects the rows again that a change affects.
 */
export class Measurer {
  /** The placement to change and measure. */
  readonly placement: Placement;
  private readonly wasm: Exports;

  /** Starts with a copy of `start`, which must fit its width, as if that was the last placement kept. */
  constructor(start: Placement, tunnelGap: number) {
    const { width, rowCount, network } = start;
    const wasm = createInstance();
    this.wasm = wasm;
    wasm.init(width, rowCount, network.arcCount, tunnelGap);
    // Nothing is allocated after `init`, so these views stay valid.
    const tiles = (at: number) => new Int32Array(wasm.memory.buffer, at, width * rowCount);
    this.placement = start.clone({ kind: tiles(wasm.kindAt()), north: tiles(wasm.northAt()), south: tiles(wasm.southAt()) });
    if (wasm.measure(Infinity, 1, rowCount) < 0) throw new Error('The first placement needs more width');
    wasm.keep();
  }

  /**
   * The number of lines, and the total length of all horizontal runs. Null if the layout needs more
   * than `maxLength` lines, or more width. Apart from the rows marked as changed, the placement
   * must be equal to the one that was last kept.
   */
  measure(maxLength: number): { length: number; runLength: number } | null {
    const { firstChanged, lastChanged, rowCount } = this.placement;
    // Without changes, `firstChanged` is Infinity, which is not a valid row.
    const first = Math.min(Math.max(1, firstChanged), rowCount - 1);
    const length = this.wasm.measure(maxLength, first, lastChanged);
    return length < 0 ? null : { length, runLength: this.wasm.runLength() };
  }

  /** Makes the last measured placement the one that the next changes build on. */
  keep(): void {
    this.wasm.keep();
  }
}
