import { expect, test } from 'vitest';
import { Feed } from '../src/feed.ts';

test('skips values that were replaced while waiting, and ends with the newest', async () => {
  const shown: string[] = [];
  const feed = new Feed(
    async (value: number) => `#${value}`,
    (_, text) => shown.push(text),
  );
  for (const value of [1, 2, 3]) feed.push(value);
  await feed.finished();
  feed.push(4);
  await feed.finished();
  expect(shown).toEqual(['#1', '#3', '#4']);
});

test('passes a failure on to whoever waits for the result', async () => {
  const feed = new Feed(
    async () => {
      throw new Error('broken');
    },
    () => {},
  );
  feed.push(1);
  await expect(feed.finished()).rejects.toThrow('broken');
});
