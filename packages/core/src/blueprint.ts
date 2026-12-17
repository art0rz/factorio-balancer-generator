import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate';
import { type Layout, splitterTiles } from './layout/layout.ts';
import { TIERS, type Tier } from './tiers.ts';

export interface BlueprintEntity {
  entity_number: number;
  name: string;
  position: { x: number; y: number };
  direction: number;
  type?: 'input' | 'output';
}

export interface Blueprint {
  item: 'blueprint';
  label: string;
  icons: { index: number; signal: { name: string } }[];
  entities: BlueprintEntity[];
  version: number;
}

/** Game version 2.0.0.0, packed as four 16-bit numbers. */
const VERSION = 2 * 2 ** 48;

/** Converts a layout for Factorio 2.x, which counts 16 directions clockwise from north. */
export function toBlueprint(layout: Layout, tier: Tier, label: string): Blueprint {
  const { prefix } = TIERS[tier];
  const entities = layout.entities.map((entity, i): BlueprintEntity => {
    const common = { entity_number: i + 1, direction: entity.direction * 4 };
    const position = { x: entity.x + 0.5, y: entity.y + 0.5 };
    if (entity.kind === 'belt') return { ...common, name: `${prefix}transport-belt`, position };
    if (entity.kind !== 'splitter')
      return { ...common, name: `${prefix}underground-belt`, position, type: entity.kind === 'tunnel-entrance' ? 'input' : 'output' };
    const [[x1, y1], [x2, y2]] = splitterTiles(entity);
    return { ...common, name: `${prefix}splitter`, position: { x: (x1 + x2 + 1) / 2, y: (y1 + y2 + 1) / 2 } };
  });
  return { item: 'blueprint', label, icons: [{ index: 1, signal: { name: `${prefix}splitter` } }], entities, version: VERSION };
}

/** Packs a blueprint into the string that Factorio imports. */
export function encodeBlueprint(blueprint: Blueprint): string {
  const bytes = zlibSync(strToU8(JSON.stringify({ blueprint })), { level: 9 });
  return `0${btoa(strFromU8(bytes, true))}`;
}

export function decodeBlueprint(text: string): Blueprint {
  if (!text.startsWith('0')) throw new Error('Unsupported blueprint string version');
  return JSON.parse(strFromU8(unzlibSync(strToU8(atob(text.slice(1)), true)))).blueprint;
}
