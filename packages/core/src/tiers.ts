/** Belt tiers, with the most tiles their underground belts can skip. */
export const TIERS = {
  yellow: { prefix: '', tunnelGap: 4 },
  red: { prefix: 'fast-', tunnelGap: 6 },
  blue: { prefix: 'express-', tunnelGap: 8 },
  /** Needs the Space Age expansion. */
  green: { prefix: 'turbo-', tunnelGap: 10 },
} as const;

export type Tier = keyof typeof TIERS;
