import type { Layout, Tier } from '@factorio-balancer/core';

const PREFIX: Record<Tier, string> = { yellow: '', red: 'fast ', blue: 'express ', green: 'turbo ' };

/** What it takes to build the layout, with the names the game uses. */
export function listMaterials({ entities }: Layout, tier: Tier): { name: string; count: number }[] {
  const count = (...kinds: string[]) => entities.filter(({ kind }) => kinds.includes(kind)).length;
  return [
    { name: `${PREFIX[tier]}transport belt`, count: count('belt') },
    { name: `${PREFIX[tier]}underground belt`, count: count('tunnel-entrance', 'tunnel-exit') },
    { name: `${PREFIX[tier]}splitter`, count: count('splitter') },
  ].filter((material) => material.count > 0);
}
