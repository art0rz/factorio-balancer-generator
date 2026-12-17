import type { Tier } from '@factorio-balancer/core';

/** The editor's server accepts links of this length, but not of 90,000. */
const MAX_TEXT = 60_000;

/** A link that opens the blueprint in the Factorio Blueprint Editor, or null if the editor cannot show it. */
export function editorLink(text: string, tier: Tier): string | null {
  // The editor has no Space Age entities.
  if (tier === 'green' || text.length > MAX_TEXT) return null;
  // Not escaped, because the editor does not decode its address.
  return `https://fbe.teoxoy.com/?source=${text}`;
}
