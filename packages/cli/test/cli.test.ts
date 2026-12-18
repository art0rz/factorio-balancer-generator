import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decodeBlueprint } from '@factorio-balancer/core';
import { expect, test } from 'vitest';

const main = fileURLToPath(new URL('../dist/main.js', import.meta.url));
const run = (...args: string[]) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(process.execPath, [main, ...args], (error, stdout, stderr) =>
      resolve({ code: error ? Number(error.code) : 0, stdout, stderr }),
    );
  });

test('prints only a blueprint string on standard output', async () => {
  const { code, stdout, stderr } = await run('4', '4', '--width', '4');
  expect(code).toBe(0);
  expect(decodeBlueprint(stdout.trim()).entities.filter((entity) => entity.name === 'splitter')).toHaveLength(4);
  expect(stderr).toContain('4×7 tiles, 4 splitters, shortest possible');
}, 60_000);

test('prints JSON and can be quiet', async () => {
  const { stdout, stderr } = await run('2', '2', '--format', 'json', '--tier', 'blue', '--quiet');
  expect(JSON.parse(stdout)).toMatchObject({ inputs: 2, outputs: 2, tier: 'blue', splitters: 1 });
  expect(stderr).toBe('');
});

test('minimizes what is asked for', async () => {
  const { stdout } = await run('4', '4', '--minimize', 'width', '--format', 'json', '--quiet');
  expect(JSON.parse(stdout).layout).toMatchObject({ width: 4, length: 7 });
  expect((await run('4', '4', '--minimize', 'height')).stderr).toContain('Allowed choices are area, length, width, materials');
}, 60_000);

test('lines up the outputs with the inputs', async () => {
  const { stdout } = await run('2', '4', '--align', 'center', '--format', 'json', '--quiet', '-l', '3');
  const { layout } = JSON.parse(stdout);
  expect(layout.outputColumns[0] - layout.inputColumns[0]).toBe(-1);
}, 60_000);

test('draws evenly from every input', async () => {
  const { stderr } = await run('3', '2', '--even-inputs', '-l', '3');
  expect(stderr).toContain('3→2 balancer (even inputs)');
}, 60_000);

test('puts the belts in groups', async () => {
  const { stdout } = await run('4', '4', '--groups', '2', '--gap', '1', '--format', 'json', '--quiet', '-l', '3');
  const { layout } = JSON.parse(stdout);
  for (const columns of [layout.inputColumns, layout.outputColumns])
    expect(columns.map((column: number) => column - columns[0])).toEqual([0, 1, 3, 4]);
}, 60_000);

test('warns that even outputs only can be slower', async () => {
  const { stderr } = await run('5', '3', '--even-outputs-only', '-l', '3');
  expect(stderr).toContain('5→3 balancer (even outputs only)');
  expect(stderr).toContain('Warning');
  expect((await run('5', '3', '--even-outputs-only', '-u')).stderr).toContain('cannot be used with');
}, 60_000);

test('explains bad input', async () => {
  expect(await run('1', '1')).toMatchObject({ code: 1, stdout: '', stderr: 'error: A single belt needs no balancer\n' });
  expect((await run('4', 'x')).stderr).toContain('whole number');
  expect((await run('4', '4', '--width', '4', '--max-length', '3')).stderr).toContain(
    'No 4→4 layout found that is at most 4 wide and 3 long',
  );
}, 60_000);

test('makes sizes that the solver cannot handle', async () => {
  const { code, stdout, stderr } = await run('11', '9', '--quick', '--format', 'json');
  expect(code).toBe(0);
  expect(JSON.parse(stdout).layout.inputColumns).toHaveLength(11);
  expect(stderr).toContain('Best so far');
}, 60_000);
