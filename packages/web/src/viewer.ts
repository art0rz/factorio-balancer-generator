import type { Layout } from '@factorio-balancer/core';
import { type Colours, type Drawing, draw, MARGIN, prepareDrawing } from './drawing.ts';

const SMALLEST_TILE = 4;
const LARGEST_TILE = 64;
/** Fitting a small layout should not blow it up further than this. */
const LARGEST_FITTED_TILE = 40;

/**
 * Shows a layout with normal scrolling. The canvas only covers what is in view and is redrawn while
 * scrolling, because layouts can be longer than the largest canvas a browser allows.
 */
export class Viewer {
  private readonly viewport: HTMLElement;
  private readonly sheet: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private drawing: Drawing | null = null;
  /** Pixels per tile, or null to fit the width. */
  private zoom: number | null = null;
  private frame = 0;

  constructor(viewport: HTMLElement, sheet: HTMLElement, canvas: HTMLCanvasElement) {
    this.viewport = viewport;
    this.sheet = sheet;
    this.canvas = canvas;
    viewport.addEventListener('scroll', () => this.redraw(), { passive: true });
    new ResizeObserver(() => this.redraw()).observe(viewport);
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
    const before = this.tile;
    this.zoom = Math.min(LARGEST_TILE, Math.max(SMALLEST_TILE, before * factor));
    const scale = this.zoom / before;
    const middle = [viewport.scrollLeft + viewport.clientWidth / 2, viewport.scrollTop + viewport.clientHeight / 2];
    this.resizeSheet();
    viewport.scrollTo(middle[0] * scale - viewport.clientWidth / 2, middle[1] * scale - viewport.clientHeight / 2);
    this.redraw();
  }

  /** Draws before the next frame. Also picks up changed colours. */
  redraw(): void {
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.paint());
  }

  private get tile(): number {
    if (this.zoom !== null || !this.drawing) return this.zoom ?? LARGEST_FITTED_TILE;
    const columns = this.drawing.layout.width + 2 * MARGIN;
    return Math.min(LARGEST_FITTED_TILE, Math.max(SMALLEST_TILE, this.viewport.clientWidth / columns));
  }

  private resizeSheet(): { width: number; height: number } {
    const { width, length } = this.drawing!.layout;
    const size = { width: (width + 2 * MARGIN) * this.tile, height: (length + 2 * MARGIN) * this.tile };
    this.sheet.style.width = `${size.width}px`;
    this.sheet.style.height = `${size.height}px`;
    return size;
  }

  private paint(): void {
    const { viewport, canvas, drawing } = this;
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
    draw(context, drawing, { left: viewport.scrollLeft, top: viewport.scrollTop, width, height, tile: this.tile }, readColours());
  }
}

function readColours(): Colours {
  const style = getComputedStyle(document.documentElement);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return { belt: read('--belt'), accent: read('--accent'), arrow: read('--on-accent'), muted: read('--muted') };
}
