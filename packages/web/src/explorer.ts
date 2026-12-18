import type { Layout } from '@factorio-balancer/core';
import { type Analysis, allOn, analyse, flowOf, type Highlight, highlightOf, type Switches, type Target } from './analysis.ts';

/**
 * What the reader explores in the shown layout: the belts they switched off or blocked, the flow
 * that gives, and what they point at. The drawing and the network view both show it.
 */
export class Explorer {
  analysis: Analysis | null = null;
  switches: Switches = { inputs: [], outputs: [] };
  flow: Float64Array | null = null;
  highlight: Highlight | null = null;
  private target: Target | null = null;
  /** What an input supplied before it was switched off, to give back when it is switched on. */
  private remembered = new Map<number, number>();
  private readonly listeners = new Set<() => void>();

  /** Keeps the switches while the search replaces the layout by a better one of the same size. */
  load(layout: Layout): void {
    try {
      this.analysis = analyse(layout);
    } catch (error) {
      // Only the extras are lost: the layout itself was checked before it got here.
      console.error(error);
      this.analysis = null;
    }
    const fresh = this.analysis ? allOn(this.analysis) : { inputs: [], outputs: [] };
    const same = fresh.inputs.length === this.switches.inputs.length && fresh.outputs.length === this.switches.outputs.length;
    if (!same) {
      this.switches = fresh;
      this.remembered.clear();
    }
    this.target = null;
    this.update();
  }

  clear(): void {
    this.analysis = null;
    this.switches = { inputs: [], outputs: [] };
    this.remembered.clear();
    this.target = null;
    this.update();
  }

  /** Switches an input off, or back on to what it supplied before; opens or blocks an output. */
  toggle(kind: 'input' | 'output', index: number): void {
    if (kind === 'output') {
      this.switches.outputs[index] = !this.switches.outputs[index];
      this.update();
      return;
    }
    const supply = this.switches.inputs[index];
    if (supply > 0) this.remembered.set(index, supply);
    this.supply(index, supply > 0 ? 0 : (this.remembered.get(index) ?? 1));
  }

  /** Sets what an input supplies, in full belts. */
  supply(index: number, amount: number): void {
    this.switches.inputs[index] = Math.min(1, Math.max(0, amount));
    this.update();
  }

  reset(): void {
    if (this.analysis) this.switches = allOn(this.analysis);
    this.remembered.clear();
    this.update();
  }

  point(target: Target | null): void {
    if (keyOf(target) === keyOf(this.target)) return;
    this.target = target;
    this.highlight = this.analysis && target ? highlightOf(this.analysis, target) : null;
    this.notify();
  }

  subscribe(listener: () => void): void {
    this.listeners.add(listener);
  }

  private update(): void {
    this.flow = this.analysis ? flowOf(this.analysis, this.switches) : null;
    this.highlight = this.analysis && this.target ? highlightOf(this.analysis, this.target) : null;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** The same thing pointed at gives the same key. */
const keyOf = (target: Target | null) => (target?.kind === 'entity' ? target.entity : target ? `${target.kind} ${target.index}` : null);
