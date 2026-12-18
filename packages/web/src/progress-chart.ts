import type { Minimize } from '@factorio-balancer/core';

/** A better layout, found this many seconds into the search. */
export interface Improvement {
  seconds: number;
  value: number;
}

const UNITS: Record<Minimize, [string, string]> = {
  area: ['tile', 'tiles'],
  length: ['row', 'rows'],
  width: ['column', 'columns'],
  materials: ['belt of cost', 'belts of cost'],
};
/** What the best layout is, for each goal. */
const BEST: Record<Minimize, [string, string]> = {
  area: ['smallest', 'smaller'],
  length: ['shortest', 'shorter'],
  width: ['narrowest', 'narrower'],
  materials: ['cheapest', 'cheaper'],
};
/** Below this share of the best layout, what the solver ruled out says little. */
const TELLING_FLOOR = 0.5;
const SVG = 'http://www.w3.org/2000/svg';
const HEIGHT = 76;
/** Room for the numbers on the left and the readout at the top. */
const PLOT = { left: 44, right: 12, top: 18, bottom: 18 };
/**
 * The time axis is logarithmic, because most improvements come in the first seconds. Below this
 * many seconds it is nearly even, so that 0 has a place.
 */
const EVEN_SECONDS = 0.25;

/**
 * Adds a better layout to `points`, and returns the point it belongs to. One with the same value
 * as the last point belongs to that point: it only won on a tie-break, and takes its place.
 */
export function addImprovement(points: Improvement[], seconds: number, value: number): number {
  if (points[points.length - 1]?.value !== value) points.push({ seconds, value });
  return points.length - 1;
}

/** The point to show, where null means the newest, so that the view keeps following the search. */
export const pickPoint = (index: number, count: number): number | null => (index >= count - 1 ? null : index);

export const formatValue = (value: number, minimize: Minimize) => `${value} ${UNITS[minimize][value === 1 ? 0 : 1]}`;

/**
 * The best value over time as steps: it stays level until a better layout comes, and runs on to
 * `end`. Positions come from `x` and `y`.
 */
export function stepPath(points: Improvement[], end: number, x: (seconds: number) => number, y: (value: number) => number): string {
  if (points.length === 0) return '';
  let path = `M${x(points[0].seconds)} ${y(points[0].value)}`;
  for (const { seconds, value } of points.slice(1)) path += `H${x(seconds)}V${y(value)}`;
  return `${path}H${x(Math.max(end, points[points.length - 1].seconds))}`;
}

/** Where a time goes on an axis that runs to `span` seconds, from 0 to 1. */
export const timeFraction = (seconds: number, span: number) =>
  Math.log1p(Math.max(0, seconds) / EVEN_SECONDS) / Math.log1p(span / EVEN_SECONDS);

/** Times to label: powers of ten that are not too close to the end. */
export function timeTicks(span: number): number[] {
  const ticks: number[] = [];
  for (let seconds = 1; timeFraction(seconds, span) < 0.8; seconds *= 10) ticks.push(seconds);
  return ticks;
}

/**
 * The range of values to show, with some room above and below. What was ruled out is only in it
 * when it is near the values: far below them, it would squash every step into a flat line.
 */
export function valueRange(points: Improvement[], floor: number): { low: number; high: number; showsFloor: boolean } {
  const values = points.map(({ value }) => value);
  const [least, most] = [Math.min(...values), Math.max(...values)];
  const showsFloor = floor > 0 && least - floor <= Math.max(most - least, 2);
  const low = showsFloor ? floor : least;
  const room = Math.max(1, (most - low) * 0.15);
  return { low: Math.max(0, low - room), high: most + room, showsFloor };
}

/**
 * How the best layout got better during the search, and for the smallest area, below what the
 * solver ruled out everything. Clicking a point, or its time in the table, picks the layout found
 * then.
 */
export class ProgressChart {
  /** Holds the plot, the words and the table; hidden until there is a layout. */
  private readonly panel: HTMLElement;
  private readonly svg: SVGSVGElement;
  private readonly caption: HTMLElement;
  private readonly table: HTMLTableSectionElement;
  private minimize: Minimize = 'area';
  private points: Improvement[] = [];
  private floor = 0;
  private end = 0;
  private limit = 1;
  /** The improvement the pointer is nearest to. */
  private pointed: number | null = null;
  /** The improvement whose layout is shown, or null for the newest. */
  private picked: number | null = null;
  private readonly onPick: (index: number | null) => void;

  constructor(panel: HTMLElement, onPick: (index: number | null) => void) {
    this.panel = panel;
    this.onPick = onPick;
    this.svg = panel.querySelector('svg')!;
    this.caption = panel.querySelector('.story')!;
    this.table = panel.querySelector('tbody')!;
    new ResizeObserver(() => this.render()).observe(this.svg);
    this.svg.addEventListener('pointermove', (event) => this.point(event.offsetX));
    this.svg.addEventListener('pointerleave', () => {
      this.pointed = null;
      this.render();
    });
    this.svg.addEventListener('click', (event) => {
      this.point(event.offsetX);
      if (this.pointed !== null) this.pick(this.pointed);
    });
  }

  /** Shows the layout of an improvement; the newest one follows the search again. */
  pick(index: number | null): void {
    const picked = index === null ? null : pickPoint(index, this.points.length);
    if (picked === this.picked) return;
    this.picked = picked;
    this.render();
    this.onPick(picked);
  }

  start(minimize: Minimize, limitSeconds: number): void {
    this.minimize = minimize;
    this.points = [];
    this.floor = 0;
    this.end = 0;
    this.limit = limitSeconds;
    this.pointed = null;
    this.picked = null;
    this.panel.hidden = true;
    this.table.replaceChildren();
  }

  /** Adds a better layout, and returns which point it belongs to. */
  add(seconds: number, value: number): number {
    const count = this.points.length;
    const index = addImprovement(this.points, seconds, value);
    if (this.points.length > count) {
      const row = this.table.insertRow();
      const time = document.createElement('button');
      time.type = 'button';
      time.className = 'link';
      time.textContent = `${seconds.toFixed(1)} s`;
      time.addEventListener('click', () => this.pick(index));
      row.insertCell().append(time);
      row.insertCell().textContent = formatValue(value, this.minimize);
      this.panel.hidden = false;
    }
    this.tick(seconds);
    return index;
  }

  /** Only the smallest-area goal has one: no layout of these splitters has fewer tiles. */
  setFloor(area: number): void {
    if (this.minimize !== 'area' || area === this.floor) return;
    this.floor = area;
    this.render();
  }

  /** The search is over: the time axis now runs to when it ended, not to the time limit. */
  finish(seconds: number): void {
    this.limit = seconds;
    this.tick(seconds);
  }

  tick(seconds: number): void {
    this.end = seconds;
    this.render();
  }

  private get scales() {
    const width = this.svg.clientWidth;
    const span = Math.max(this.limit, this.end, 0.1);
    const { low, high, showsFloor } = valueRange(this.points, this.floor);
    return {
      width,
      x: (seconds: number) => PLOT.left + timeFraction(seconds, span) * (width - PLOT.left - PLOT.right),
      y: (value: number) => PLOT.top + ((high - value) / (high - low)) * (HEIGHT - PLOT.top - PLOT.bottom),
      span,
      showsFloor,
    };
  }

  private point(offsetX: number): void {
    if (this.points.length === 0) return;
    const { x } = this.scales;
    // Snap to the step under the pointer: the last improvement before it.
    let index = 0;
    while (index + 1 < this.points.length && x(this.points[index + 1].seconds) <= offsetX) index++;
    if (index === this.pointed) return;
    this.pointed = index;
    this.render();
  }

  /** In words, which also says what the plot shows. */
  private describe(): void {
    const { points, minimize, floor } = this;
    if (points.length === 0) return;
    const first = points[0];
    const last = points[points.length - 1];
    const story =
      points.length === 1
        ? `The first layout has ${formatValue(first.value, minimize)}. No ${BEST[minimize][1]} one found yet.`
        : `The ${BEST[minimize][0]} layout found, over the time searched: from ${formatValue(first.value, minimize)} down to ${last.value}.`;
    this.caption.textContent =
      floor >= last.value * TELLING_FLOOR
        ? `${story} So far the solver has ruled out anything under ${formatValue(floor, minimize)}.`
        : story;
  }

  private render(): void {
    const { svg, points, minimize } = this;
    this.describe();
    // One layout makes a flat line, which says nothing the words do not.
    const plotted = points.length >= 2;
    svg.style.display = plotted ? '' : 'none';
    this.table.closest('details')!.hidden = !plotted;
    if (!plotted || svg.clientWidth === 0) return;
    const { width, x, y, span, showsFloor } = this.scales;
    svg.setAttribute('viewBox', `0 0 ${width} ${HEIGHT}`);
    svg.setAttribute('height', String(HEIGHT));
    const first = points[0];
    const last = points[points.length - 1];
    const parts: SVGElement[] = [];
    const add = (name: string, attributes: Record<string, string | number>, text?: string) => {
      const element = document.createElementNS(SVG, name);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
      if (text !== undefined) element.textContent = text;
      parts.push(element);
      return element;
    };
    const bottom = HEIGHT - PLOT.bottom;
    add('line', { class: 'axis', x1: PLOT.left, x2: width - PLOT.right, y1: bottom, y2: bottom });
    add('text', { class: 'tick', x: PLOT.left, y: HEIGHT - 4, 'text-anchor': 'start' }, '0 s');
    for (const seconds of timeTicks(span)) {
      add('line', { class: 'axis', x1: x(seconds), x2: x(seconds), y1: bottom, y2: bottom + 3 });
      add('text', { class: 'tick', x: x(seconds), y: HEIGHT - 4, 'text-anchor': 'middle' }, `${seconds} s`);
    }
    add(
      'text',
      { class: 'tick', x: width - PLOT.right, y: HEIGHT - 4, 'text-anchor': 'end' },
      `${span < 10 ? span.toFixed(1) : Math.round(span)} s`,
    );
    // Labels closer than a line of text would overlap; the newest one matters most.
    const values = Math.abs(y(first.value) - y(last.value)) < 12 ? [last.value] : [first.value, last.value];
    for (const value of values) add('text', { class: 'tick', x: PLOT.left - 6, y: y(value), 'text-anchor': 'end' }, String(value));
    if (showsFloor) {
      const level = y(this.floor);
      add('line', { class: 'floor', x1: PLOT.left, x2: width - PLOT.right, y1: level, y2: level });
      // At the start, where the line has not begun yet.
      add('text', { class: 'tick', x: PLOT.left + 4, y: level - 6, 'text-anchor': 'start' }, `Ruled out below ${this.floor}`);
    }
    add('path', { class: 'area', d: `${stepPath(points, this.end, x, y)}V${bottom}H${x(first.seconds)}Z` });
    add('path', { class: 'line', d: stepPath(points, this.end, x, y) });
    const shown = this.picked ?? points.length - 1;
    if (this.picked !== null) {
      // The layout on show, while a newer one exists.
      const point = points[shown];
      add('line', { class: 'picked', x1: x(point.seconds), x2: x(point.seconds), y1: PLOT.top, y2: bottom });
      add('circle', { class: 'dot', cx: x(point.seconds), cy: y(point.value), r: 4 });
    }
    const marked = this.pointed ?? shown;
    const { seconds, value } = points[marked];
    if (this.pointed !== null) add('line', { class: 'crosshair', x1: x(seconds), x2: x(seconds), y1: PLOT.top, y2: bottom });
    add('circle', { class: this.pointed !== null && this.pointed !== shown ? 'dot hover' : 'dot', cx: x(seconds), cy: y(value), r: 4 });
    const readout = add('text', { class: 'readout', x: width - PLOT.right, y: 6, 'text-anchor': 'end' });
    const strong = document.createElementNS(SVG, 'tspan');
    strong.textContent = formatValue(value, minimize);
    const when = marked === points.length - 1 && this.picked === null && this.pointed === null ? 'now' : `at ${seconds.toFixed(1)} s`;
    const action =
      this.pointed === null || this.pointed === shown
        ? ''
        : this.pointed === points.length - 1
          ? ', click for the newest'
          : ', click to show';
    readout.append(strong, ` ${when}${action}`);
    svg.replaceChildren(...parts);
    for (const [i, row] of [...this.table.rows].entries()) row.toggleAttribute('aria-current', i === shown);
  }
}
