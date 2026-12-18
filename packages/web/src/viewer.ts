import type { Layout } from '@factorio-balancer/core';
import { type Drawing, draw, MARGIN, type Overlay, prepareDrawing, type Theme, targetAt } from './drawing.ts';
import type { Explorer } from './explorer.ts';

const SMALLEST_TILE = 4;
const LARGEST_TILE = 64;
/** Fitting a small layout should not blow it up further than this. */
const LARGEST_FITTED_TILE = 40;

/**
 * Shows a layout with normal scrolling. The canvas only covers what is in view and is redrawn while
 * scrolling, because layouts can be longer than the largest canvas a browser allows.
 *
 * Pointing at something lights up where its items go, and clicking an input or output switches it.
 */
export class Viewer {
  private readonly viewport: HTMLElement;
  private readonly sheet: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly explorer: Explorer;
  private drawing: Drawing | null = null;
  /** Pixels per tile, or null to fit the width. */
  private zoom: number | null = null;
  private frame = 0;
  /** Tiles per second that the belts move, or 0 to keep them still. */
  private speed = 0;

  constructor(viewport: HTMLElement, sheet: HTMLElement, canvas: HTMLCanvasElement, explorer: Explorer) {
    this.viewport = viewport;
    this.sheet = sheet;
    this.canvas = canvas;
    this.explorer = explorer;
    viewport.addEventListener('scroll', () => this.redraw(), { passive: true });
    new ResizeObserver(() => this.redraw()).observe(viewport);
    explorer.subscribe(() => this.redraw());
    canvas.addEventListener('pointermove', (event) => {
      const target = this.targetAt(event);
      canvas.style.cursor = target && target.kind !== 'entity' ? 'pointer' : '';
      explorer.point(target);
    });
    canvas.addEventListener('pointerleave', () => explorer.point(null));
    canvas.addEventListener('click', (event) => {
      const target = this.targetAt(event);
      if (target?.kind === 'input' || target?.kind === 'output') explorer.toggle(target.kind, target.index);
    });
  }

  show(layout: Layout, description: string): void {
    this.drawing = prepareDrawing(layout);
    this.canvas.setAttribute('aria-label', description);
    this.redraw();
  }

  fit(): void {
    this.zoom = null;
    this.redraw();
  }

  /** Keeps the middle of the view in place. */
  zoomBy(factor: number): void {
    const { viewport } = this;
    // Hidden, there is no width to fit, so nothing to zoom from.
    if (viewport.clientWidth === 0) return;
    const before = this.tile;
    this.zoom = Math.min(LARGEST_TILE, Math.max(SMALLEST_TILE, before * factor));
    const scale = this.zoom / before;
    const middle = [viewport.scrollLeft + viewport.clientWidth / 2, viewport.scrollTop + viewport.clientHeight / 2];
    this.resizeSheet();
    viewport.scrollTo(middle[0] * scale - viewport.clientWidth / 2, middle[1] * scale - viewport.clientHeight / 2);
    this.redraw();
  }

  /** Moves the arrows on belts that carry items, at this many tiles per second; 0 stops them. */
  animate(speed: number): void {
    this.speed = speed;
    this.redraw();
  }

  /** Draws before the next frame. Also picks up changed colours. */
  redraw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame((time) => this.paint(time));
  }

  private get tile(): number {
    if (this.zoom !== null || !this.drawing) return this.zoom ?? LARGEST_FITTED_TILE;
    const columns = this.drawing.layout.width + MARGIN.left + MARGIN.right;
    return Math.min(LARGEST_FITTED_TILE, Math.max(SMALLEST_TILE, this.viewport.clientWidth / columns));
  }

  private targetAt(event: MouseEvent) {
    if (!this.drawing) return null;
    const { tile } = this;
    return targetAt(
      this.drawing,
      event.offsetX / tile - MARGIN.left + this.viewport.scrollLeft / tile,
      event.offsetY / tile - MARGIN.top + this.viewport.scrollTop / tile,
    );
  }

  private resizeSheet(): { width: number; height: number } {
    const { width, length } = this.drawing!.layout;
    const size = {
      width: (width + MARGIN.left + MARGIN.right) * this.tile,
      height: (length + MARGIN.top + MARGIN.bottom) * this.tile,
    };
    this.sheet.style.width = `${size.width}px`;
    this.sheet.style.height = `${size.height}px`;
    return size;
  }

  private paint(time: number): void {
    const { viewport, canvas, drawing, explorer } = this;
    if (!drawing || viewport.clientWidth === 0) return;
    const size = this.resizeSheet();
    const width = Math.min(viewport.clientWidth, Math.ceil(size.width));
    const height = Math.min(viewport.clientHeight, Math.ceil(size.height));
    const density = window.devicePixelRatio;
    const [pixelWidth, pixelHeight] = [Math.round(width * density), Math.round(height * density)];
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) [canvas.width, canvas.height] = [pixelWidth, pixelHeight];
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const context = canvas.getContext('2d')!;
    context.setTransform(density, 0, 0, density, 0, 0);
    const overlay: Overlay | null = explorer.analysis && {
      analysis: explorer.analysis,
      switches: explorer.switches,
      flow: explorer.flow,
      highlight: explorer.highlight,
      travelled: this.speed > 0 ? (time / 1000) * this.speed : null,
    };
    draw(context, drawing, { left: viewport.scrollLeft, top: viewport.scrollTop, width, height, tile: this.tile }, readTheme(), overlay);
    if (this.speed > 0) this.frame = requestAnimationFrame((next) => this.paint(next));
  }
}

function readTheme(): Theme {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    belt: read('--belt'),
    accent: read('--accent'),
    arrow: read('--on-accent'),
    muted: read('--muted'),
    text: read('--text'),
    background: read('--well'),
    font: style.fontFamily,
  };
}
