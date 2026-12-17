import { splitterTiles, type Layout } from './layout/layout.ts';

const ARROWS = '↑→↓←';

/** Draws a layout as text: `[↓][↓]` is a splitter, `(↓` and `↓)` are tunnel entrance and exit. */
export function renderLayout(layout: Layout): string {
  const rows = Array.from({ length: layout.length }, () => Array<string>(layout.width).fill(' · '));
  for (const entity of layout.entities) {
    const arrow = ARROWS[entity.direction];
    if (entity.kind === 'splitter') for (const [x, y] of splitterTiles(entity)) rows[y][x] = `[${arrow}]`;
    else rows[entity.y][entity.x] = { belt: ` ${arrow} `, 'tunnel-entrance': `(${arrow} `, 'tunnel-exit': ` ${arrow})` }[entity.kind];
  }
  return rows.map((row) => row.join('').trimEnd()).join('\n');
}
