import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { compileAssembly } from '../scripts/build-assembly.ts';

test('the compiled WebAssembly is up to date (if not, run the `assembly` script)', async () => {
  const current = readFileSync(new URL('../src/assembly.generated.ts', import.meta.url), 'utf8');
  expect(await compileAssembly()).toBe(current);
}, 60_000);
