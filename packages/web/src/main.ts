import '@fontsource/titillium-web/400.css';
import '@fontsource/titillium-web/600.css';
import './style.css';
import {
  type Align,
  type Balancer,
  balancerName,
  browserWorker,
  createWorkerRunner,
  type Guarantee,
  generateBalancer,
  type Minimize,
  NoBalancerError,
  type Tier,
} from '@factorio-balancer/core';
import { editorLink } from './editor.ts';
import { Feed } from './feed.ts';
import { listMaterials } from './materials.ts';
import { formatRequest, parseRequest, type Request, readNumbers } from './request.ts';
import { Viewer } from './viewer.ts';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const form = element<HTMLFormElement>('form');
const fields = {
  inputs: element<HTMLInputElement>('inputs'),
  outputs: element<HTMLInputElement>('outputs'),
  width: element<HTMLInputElement>('width'),
  length: element<HTMLInputElement>('length'),
  groups: element<HTMLInputElement>('groups'),
  gap: element<HTMLInputElement>('gap'),
};
const evenInputs = element<HTMLInputElement>('even-inputs');
const minimize = element<HTMLSelectElement>('minimize');
const align = element<HTMLSelectElement>('align');
const seconds = element<HTMLSelectElement>('seconds');
const problem = element('problem');
const status = element('status');
const running = element('running');
const progress = element<HTMLProgressElement>('progress');
const blueprint = element<HTMLInputElement>('blueprint');
const copy = element<HTMLButtonElement>('copy');
const editor = element<HTMLAnchorElement>('editor');
const viewer = new Viewer(element('viewport'), element('sheet'), element<HTMLCanvasElement>('canvas'));

// One core stays free, so the page and the rest of the computer keep responding.
const runner = createWorkerRunner(
  () => browserWorker(new Worker(new URL('./solver-worker.ts', import.meta.url), { type: 'module' })),
  Math.max(1, navigator.hardwareConcurrency - 1),
);

/** Encoding a very large blueprint takes seconds, so that also happens in a worker. */
const encoder = new Worker(new URL('./blueprint-worker.ts', import.meta.url), { type: 'module' });

function encode(balancer: Balancer): Promise<string> {
  // Its own channel, because a search that was replaced can still be waiting for an answer too.
  const { port1, port2 } = new MessageChannel();
  const done = new AbortController();
  return new Promise<string>((resolve, reject) => {
    port1.onmessage = ({ data }: MessageEvent<string>) => resolve(data);
    encoder.addEventListener('error', ({ message }) => reject(new Error(message || 'The blueprint worker failed')), {
      signal: done.signal,
    });
    encoder.postMessage(balancer, [port2]);
  }).finally(() => {
    done.abort();
    port1.close();
  });
}

/** The search that is going on, if any. */
let search: AbortController | null = null;
let clock: ReturnType<typeof setInterval> | undefined;

function fillForm(request: Request): void {
  for (const [name, input] of Object.entries(fields)) input.value = String(request[name as keyof typeof fields] ?? '');
  evenInputs.checked = request.evenInputs;
  minimize.value = request.minimize;
  align.value = request.align;
  seconds.value = String(request.seconds);
  for (const name of ['tier', 'guarantee'] as const)
    form.querySelector<HTMLInputElement>(`[name=${name}][value=${request[name]}]`)!.checked = true;
  element<HTMLDetailsElement>('limits').open = request.width !== null || request.length !== null;
  element<HTMLDetailsElement>('bus').open = request.groups !== null;
}

/** Null if something is wrong; the page then says what. */
function readForm(): Request | null {
  const numbers = readNumbers({
    inputs: fields.inputs.value,
    outputs: fields.outputs.value,
    width: fields.width.value,
    length: fields.length.value,
    groups: fields.groups.value,
    gap: fields.gap.value,
  });
  const wrong = 'field' in numbers ? numbers : null;
  for (const [name, input] of Object.entries(fields)) input.toggleAttribute('aria-invalid', name === wrong?.field);
  problem.hidden = !wrong;
  problem.textContent = wrong?.message ?? '';
  if (wrong) fields[wrong.field].focus();
  if ('field' in numbers) return null;
  const data = new FormData(form);
  return {
    ...numbers,
    tier: data.get('tier') as Tier,
    guarantee: data.get('guarantee') as Guarantee,
    evenInputs: evenInputs.checked,
    minimize: minimize.value as Minimize,
    align: align.value as Align,
    seconds: Number(seconds.value),
  };
}

async function generate(request: Request): Promise<void> {
  search?.abort();
  const controller = new AbortController();
  search = controller;
  history.replaceState(null, '', formatRequest(request));
  clearResult(request);
  status.textContent = 'Making a first layout';
  const stopClock = startClock(request.seconds);
  let best: Balancer | null = null;
  const feed = new Feed(encode, (balancer: Balancer, text: string) => {
    if (search === controller) show(balancer, text);
  });
  let outcome: string;
  try {
    const balancer = await generateBalancer({
      inputs: request.inputs,
      outputs: request.outputs,
      tier: request.tier,
      guarantee: request.guarantee,
      evenInputs: request.evenInputs,
      minimize: request.minimize,
      align: request.align,
      groups: request.groups === null ? null : { size: request.groups, gap: request.gap },
      ...(request.width !== null && { width: request.width }),
      ...(request.length !== null && { maxLength: request.length }),
      timeLimitMs: request.seconds * 1000,
      runner,
      signal: controller.signal,
      onProgress(progress) {
        if (search !== controller || !progress.best || progress.best === best) return;
        best = progress.best;
        status.textContent = 'Looking for a better layout';
        feed.push(best);
      },
    });
    outcome = balancer.provenShortest ? 'Done. No shorter layout exists for these splitters at this width.' : 'Done';
  } catch (error) {
    if (controller.signal.aborted) outcome = best ? 'Stopped. This is the best layout so far.' : 'Stopped before there was a layout';
    else if (error instanceof NoBalancerError) outcome = `${error.message}. Allow more space, or search for longer.`;
    else outcome = explain(error);
  }
  // A newer search can have taken over the page.
  if (search !== controller) return;
  stopClock();
  status.textContent = 'Preparing the blueprint';
  try {
    await feed.finished();
  } catch (error) {
    outcome = explain(error);
  }
  if (search !== controller) return;
  search = null;
  status.textContent = outcome;
}

function explain(error: unknown): string {
  console.error(error);
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}

/** Runs the progress bar, and returns a function that hides it. */
function startClock(limit: number): () => void {
  const start = performance.now();
  const tick = () => {
    const elapsed = (performance.now() - start) / 1000;
    // Large sizes run over, because a first layout always gets finished.
    if (elapsed >= limit) progress.removeAttribute('value');
    else progress.value = elapsed / limit;
  };
  tick();
  running.hidden = false;
  clearInterval(clock);
  clock = setInterval(tick, 250);
  return () => {
    clearInterval(clock);
    running.hidden = true;
  };
}

function clearResult({ inputs, outputs, tier }: Request): void {
  document.documentElement.dataset.tier = tier;
  element('name').textContent = `${inputs}→${outputs} balancer`;
  element('size').textContent = '';
  element('result').hidden = true;
  element('preview').hidden = true;
}

function show(balancer: Balancer, text: string): void {
  const { layout, tier } = balancer;
  const size = `${layout.width} wide × ${layout.length} long`;
  const warning = balancer.guarantee === 'even-outputs' ? '. Even outputs only: slower when some inputs are empty' : '';
  element('size').textContent = size + warning;
  blueprint.value = text;
  const link = editorLink(text, tier);
  editor.hidden = !link;
  if (link) editor.href = link;
  element('materials').replaceChildren(
    ...listMaterials(layout, tier).map(({ name, count }) => {
      const item = document.createElement('li');
      const amount = document.createElement('b');
      amount.textContent = String(count);
      item.append(amount, ` ${name}${count === 1 ? '' : 's'}`);
      return item;
    }),
  );
  element('result').hidden = false;
  element('preview').hidden = false;
  viewer.show(layout, `${balancerName(balancer)}, ${size}`);
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const request = readForm();
  if (!request) return;
  void generate(request);
  // On a phone, the result is below the form.
  document.querySelector('main')!.scrollIntoView();
});
for (const button of form.querySelectorAll<HTMLButtonElement>('[data-step]')) {
  button.addEventListener('click', () => {
    const input = element<HTMLInputElement>(button.dataset.for!);
    input.value = String(Math.max(1, (Number(input.value) || 0) + Number(button.dataset.step)));
  });
}
element('stop').addEventListener('click', () => search?.abort());
blueprint.addEventListener('focus', () => blueprint.select());
copy.addEventListener('click', async () => {
  let message = 'Copied';
  try {
    await navigator.clipboard.writeText(blueprint.value);
  } catch {
    // Without clipboard access, for example on a page without https, the reader can still copy by hand.
    blueprint.focus();
    message = 'Press Ctrl+C to copy';
  }
  copy.textContent = message;
  setTimeout(() => (copy.textContent = 'Copy blueprint'), 2000);
});
element('zoom-in').addEventListener('click', () => viewer.zoomBy(1.4));
element('zoom-out').addEventListener('click', () => viewer.zoomBy(1 / 1.4));
element('zoom-fit').addEventListener('click', () => viewer.fit());

const initial = parseRequest(location.search);
fillForm(initial);
const request = readForm();
if (request) void generate(request);
