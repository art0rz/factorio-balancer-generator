import type { Analysis, Target } from './analysis.ts';
import { type Arrangement, arrange } from './arrange.ts';
import type { Explorer } from './explorer.ts';

const SVG = 'http://www.w3.org/2000/svg';
/** Pixels between columns and between layers, before zooming. */
const COLUMN = 56;
const ROW = 64;
const PADDING = 40;
const SPLITTER_WIDTH = 36;
const SPLITTER_HEIGHT = 12;
const PORT_RADIUS = 9;
/** Larger networks take too long to arrange and are a tangle anyway. */
const MOST_SPLITTERS = 800;
const LARGEST_FITTED_SCALE = 1.5;

/**
 * Shows the network of the shown layout: splitters and the belts between them, without where they
 * are. It follows the same switches and highlight as the layout.
 */
export class NetworkView {
  private readonly container: HTMLElement;
  private readonly explorer: Explorer;
  private analysis: Analysis | null = null;
  private svg: SVGSVGElement | null = null;
  private size = { width: 0, height: 0 };
  private edges: { arc: number; path: SVGPathElement }[] = [];
  private nodes: { target: Target; element: SVGGElement; label: SVGTextElement | null }[] = [];
  /** Zoom, or null to fit the width. */
  private scale: number | null = null;
  private visible = false;

  constructor(container: HTMLElement, explorer: Explorer) {
    this.container = container;
    this.explorer = explorer;
    explorer.subscribe(() => this.render());
    new ResizeObserver(() => this.resize()).observe(container);
    container.addEventListener('pointerover', (event) => explorer.point(targetOf(event.target)));
    container.addEventListener('pointerleave', () => explorer.point(null));
    container.addEventListener('click', (event) => {
      const target = targetOf(event.target);
      if (target?.kind === 'input' || target?.kind === 'output') explorer.toggle(target.kind, target.index);
    });
  }

  show(visible: boolean): void {
    this.visible = visible;
    this.render();
  }

  fit(): void {
    this.scale = null;
    this.resize();
  }

  zoomBy(factor: number): void {
    this.scale = Math.min(4, Math.max(0.1, this.currentScale * factor));
    this.resize();
  }

  private get currentScale(): number {
    if (this.scale !== null) return this.scale;
    const room = this.container.clientWidth - 2;
    return Math.min(LARGEST_FITTED_SCALE, room / Math.max(1, this.size.width));
  }

  private resize(): void {
    // A hidden view has no width to fit; it is sized again when it shows.
    if (!this.svg || this.container.clientWidth === 0) return;
    const scale = this.currentScale;
    this.svg.setAttribute('width', String(Math.round(this.size.width * scale)));
    this.svg.setAttribute('height', String(Math.round(this.size.height * scale)));
  }

  private render(): void {
    if (!this.visible) return;
    const { analysis } = this.explorer;
    if (analysis !== this.analysis) this.build(analysis);
    this.update();
  }

  private build(analysis: Analysis | null): void {
    this.analysis = analysis;
    this.edges = [];
    this.nodes = [];
    this.svg = null;
    if (!analysis) {
      this.container.replaceChildren();
      return;
    }
    const { network } = analysis;
    if (network.splitters.length > MOST_SPLITTERS) {
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = `${network.splitters.length} splitters are too many to draw as a network.`;
      this.container.replaceChildren(note);
      return;
    }
    const arrangement = arrange(network);
    const svg = document.createElementNS(SVG, 'svg');
    const width = Math.max(...arrangement.layers.map((nodes) => nodes.length));
    this.size = { width: 2 * PADDING + width * COLUMN, height: 2 * PADDING + (arrangement.layers.length - 1) * ROW };
    svg.setAttribute('viewBox', `0 0 ${this.size.width} ${this.size.height}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Network of ${network.splitters.length} splitters`);
    const { x, y } = placement(arrangement, width);

    const edgeGroup = add(svg, 'g', { class: 'edges' });
    const hitGroup = add(svg, 'g', { class: 'hits' });
    for (const edge of arrangement.edges) {
      const from = arrangement.nodes[edge.from];
      const to = arrangement.nodes[edge.to];
      const side = (kind: string, value: number) => (kind === 'splitter' ? (value === 0 ? -1 : 1) * SPLITTER_WIDTH * 0.25 : 0);
      const x1 = x[edge.from] + side(from.kind, edge.fromSide);
      const y1 = y[edge.from] + (from.kind === 'splitter' ? SPLITTER_HEIGHT / 2 : PORT_RADIUS);
      const x2 = x[edge.to] + side(to.kind, edge.toSide);
      const y2 = y[edge.to] - (to.kind === 'splitter' ? SPLITTER_HEIGHT / 2 : PORT_RADIUS);
      let d: string;
      if (edge.back) {
        // Out to the side and back up, on the side nearer to the edge of the diagram.
        const out = (x1 + x2 < this.size.width ? -1 : 1) * COLUMN * 0.9;
        d = `M${x1} ${y1}C${x1 + out} ${y1 + ROW * 0.9} ${x2 + out} ${y2 - ROW * 0.9} ${x2} ${y2}`;
      } else {
        const bend = Math.min((y2 - y1) / 2, ROW * 0.8);
        d = `M${x1} ${y1}C${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
      }
      const path = add(edgeGroup, 'path', { d, class: edge.back ? 'back' : '' });
      add(hitGroup, 'path', { d, 'data-kind': 'arc', 'data-index': String(edge.arc) });
      this.edges.push({ arc: edge.arc, path });
    }

    const nodeGroup = add(svg, 'g', { class: 'nodes' });
    arrangement.nodes.forEach((node, i) => {
      const element = add(nodeGroup, 'g', { class: node.kind, 'data-kind': node.kind, 'data-index': String(node.index) });
      let label: SVGTextElement | null = null;
      if (node.kind === 'splitter') {
        add(element, 'rect', {
          x: String(x[i] - SPLITTER_WIDTH / 2),
          y: String(y[i] - SPLITTER_HEIGHT / 2),
          width: String(SPLITTER_WIDTH),
          height: String(SPLITTER_HEIGHT),
          rx: '3',
        });
      } else {
        add(element, 'circle', { cx: String(x[i]), cy: String(y[i]), r: String(PORT_RADIUS) });
        add(element, 'text', { x: String(x[i]), y: String(y[i]), class: 'number' }).textContent = String(node.index + 1);
        const offset = (node.kind === 'input' ? -1 : 1) * (PORT_RADIUS + 12);
        label = add(element, 'text', { x: String(x[i]), y: String(y[i] + offset), class: 'share' });
      }
      const title = add(element, 'title', {});
      title.textContent =
        node.kind === 'splitter' ? `Splitter ${node.index + 1}` : `${node.kind === 'input' ? 'Input' : 'Output'} ${node.index + 1}`;
      this.nodes.push({ target: node, element, label });
    });
    this.svg = svg;
    this.container.replaceChildren(svg);
    this.resize();
  }

  private update(): void {
    const { analysis, flow, highlight, switches } = this.explorer;
    if (!analysis || !this.svg) return;
    const { network } = analysis;
    for (const { arc, path } of this.edges) {
      const amount = flow ? flow[arc] : 0;
      path.style.strokeWidth = String(1.5 + 5 * amount);
      path.classList.toggle('carrying', amount > 0.001);
      path.classList.toggle('dimmed', highlight !== null && !highlight.arcs.has(arc));
    }
    for (const { target, element, label } of this.nodes) {
      if (target.kind === 'splitter') {
        element.classList.toggle('dimmed', highlight !== null && !highlight.splitters.has(target.index));
        continue;
      }
      if (target.kind !== 'input' && target.kind !== 'output') continue;
      const isInput = target.kind === 'input';
      const arc = (isInput ? network.inputs : network.outputs)[target.index];
      const on = isInput ? switches.inputs[target.index] > 0 : switches.outputs[target.index];
      element.classList.toggle('off', !on);
      element.classList.toggle('dimmed', highlight !== null && !highlight.arcs.has(arc));
      if (label) label.textContent = !on ? (isInput ? 'off' : 'shut') : flow ? `${Math.round(flow[arc] * 100)}%` : '?';
    }
  }
}

/** The centre of every node, in pixels before zooming. */
function placement({ nodes, layer, slot, layers }: Arrangement, width: number): { x: number[]; y: number[] } {
  return {
    x: nodes.map((_, i) => PADDING + ((slot[i] + 0.5) * width * COLUMN) / layers[layer[i]].length),
    y: nodes.map((_, i) => PADDING + layer[i] * ROW),
  };
}

function targetOf(element: EventTarget | null): Target | null {
  const found = element instanceof Element ? element.closest<SVGElement>('[data-kind]') : null;
  if (!found) return null;
  const index = Number(found.dataset.index);
  const kind = found.dataset.kind as 'input' | 'output' | 'splitter' | 'arc';
  return { kind, index };
}

function add<K extends keyof SVGElementTagNameMap>(parent: Element, name: K, attributes: Record<string, string>): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) if (value) element.setAttribute(key, value);
  parent.append(element);
  return element;
}
