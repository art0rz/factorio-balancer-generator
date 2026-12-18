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
  mainMeasure,
  NoBalancerError,
  type Tier,
} from '@factorio-balancer/core';
import { describeFlow } from './analysis.ts';
import { editorLink } from './editor.ts';
import { Explorer } from './explorer.ts';
import { Feed } from './feed.ts';
import { listMaterials } from './materials.ts';
import { NetworkView } from './network-view.ts';
import { ProgressChart } from './progress-chart.ts';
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
const explorer = new Explorer();
const viewer = new Viewer(element('viewport'), element('sheet'), element<HTMLCanvasElement>('canvas'), explorer);
const networkView = new NetworkView(element('network'), explorer);
const chart = new ProgressChart(element('progress-panel'), (index) => void showSnapshot(index));
const snapshotNotice = element('snapshot');
const moving = element<HTMLInputElement>('moving');
let showingNetwork = false;
/** Tiles per second that belts of each tier move. */
const BELT_SPEEDS: Record<Tier, number> = { yellow: 1.875, red: 3.75, blue: 5.625, green: 7.5 };
let shownTier: Tier = 'yellow';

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

/** A layout the search found, kept for each point of the progress chart. */
interface Snapshot {
  balancer: Balancer;
  /** When the chart's point began, in seconds into the search. */
  seconds: number;
}
/** The layouts of the last search, by point of the progress chart. A new search makes a new list. */
let snapshots: Snapshot[] = [];
/** The newest layout with its blueprint ready, which the page shows unless an older one is picked. */
let newest: Balancer | null = null;
/** The picked point of the progress chart, or null to follow the newest layout. */
let picked: number | null = null;
/** Blueprint strings already made, because large ones take a while. */
const blueprints = new WeakMap<Balancer, string>();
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
  chart.start(request.minimize, request.seconds);
  snapshots = [];
  newest = null;
  picked = null;
  snapshotNotice.hidden = true;
  const started = performance.now();
  const elapsed = () => (performance.now() - started) / 1000;
  const stopClock = startClock(request.seconds, (seconds) => chart.tick(seconds));
  let best: Balancer | null = null;
  const feed = new Feed(encode, (balancer: Balancer, text: string) => {
    blueprints.set(balancer, text);
    if (search !== controller) return;
    newest = balancer;
    if (picked === null) show(balancer, text);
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
        if (search !== controller) return;
        chart.setFloor(progress.minimumArea);
        if (!progress.best || progress.best === best) return;
        best = progress.best;
        const seconds = elapsed();
        const index = chart.add(seconds, mainMeasure(best.layout, request.minimize));
        snapshots[index] = { balancer: best, seconds: snapshots[index]?.seconds ?? seconds };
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
  chart.finish(elapsed());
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

/** Shows the layout of a point of the progress chart, or with null, the newest layout again. */
async function showSnapshot(index: number | null): Promise<void> {
  picked = index;
  const list = snapshots;
  const snapshot = index === null ? null : list[index];
  snapshotNotice.hidden = !snapshot;
  if (snapshot)
    snapshotNotice.querySelector('span')!.textContent = `An earlier layout, found ${snapshot.seconds.toFixed(1)} s into the search.`;
  const balancer = snapshot?.balancer ?? newest;
  // Without one, the newest layout shows as soon as its blueprint is ready.
  if (!balancer) return;
  let text = blueprints.get(balancer);
  if (text === undefined) {
    try {
      text = await encode(balancer);
    } catch (error) {
      status.textContent = explain(error);
      return;
    }
    blueprints.set(balancer, text);
  }
  // Something else was picked meanwhile, or a new search began.
  if (picked !== index || snapshots !== list) return;
  show(balancer, text);
}

function explain(error: unknown): string {
  console.error(error);
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}

/** Runs the progress bar, and returns a function that hides it. */
function startClock(limit: number, onTick: (seconds: number) => void): () => void {
  const start = performance.now();
  const tick = () => {
    const elapsed = (performance.now() - start) / 1000;
    onTick(elapsed);
    // Large sizes run over, because a first layout always gets finished.
    if (elapsed >= limit) progress.removeAttribute('value');
    else progress.value = elapsed / limit;
  };
  tick();
  running.hidden = false;
  clearInterval(clock);
  clock = setInterval(tick, 250);
  return () => {
    tick();
    clearInterval(clock);
    running.hidden = true;
  };
}

function clearResult({ inputs, outputs, tier }: Request): void {
  explorer.clear();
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
  explorer.load(layout);
  viewer.show(layout, `${balancerName(balancer)}, ${size}`);
  shownTier = tier;
  updateMotion();
}

function updateMotion(): void {
  viewer.animate(moving.checked ? BELT_SPEEDS[shownTier] : 0);
}

/** Steps that an input's supply can be set in. */
const SUPPLY_STEPS = Array.from({ length: 11 }, (_, i) => (10 - i) / 10);

/** The controls that set what every input supplies and which outputs are open, and what the flow is now. */
function showFlow(): void {
  const { analysis, switches, flow } = explorer;
  element('flow-summary').textContent = analysis ? describeFlow(analysis, switches, flow) : '';
  const inputs = element('input-switches');
  if (inputs.children.length !== switches.inputs.length)
    inputs.replaceChildren(
      ...switches.inputs.map((_, i) => {
        const label = document.createElement('label');
        const number = document.createElement('span');
        number.textContent = String(i + 1);
        const select = document.createElement('select');
        select.setAttribute('aria-label', `Input ${i + 1} supplies`);
        select.append(...SUPPLY_STEPS.map((step) => new Option(step === 0 ? 'off' : `${Math.round(step * 100)}%`, String(step))));
        select.addEventListener('change', () => explorer.supply(i, Number(select.value)));
        label.append(number, select);
        return label;
      }),
    );
  switches.inputs.forEach((supply, i) => {
    const label = inputs.children[i] as HTMLLabelElement;
    const select = label.querySelector('select')!;
    // Clicking an arrow can give back a supply that is not a step, so the nearest step shows.
    select.value = String(Math.round(supply * 10) / 10);
    label.classList.toggle('off', supply === 0);
    label.classList.toggle('partial', supply > 0 && supply < 1);
  });
  const outputs = element('output-switches');
  if (outputs.children.length !== switches.outputs.length)
    outputs.replaceChildren(
      ...switches.outputs.map((_, i) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = String(i + 1);
        button.addEventListener('click', () => explorer.toggle('output', i));
        return button;
      }),
    );
  switches.outputs.forEach((open, i) => {
    const button = outputs.children[i] as HTMLButtonElement;
    button.setAttribute('aria-pressed', String(open));
    button.title = `Output ${i + 1}: ${open ? 'open' : 'blocked'}`;
  });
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
element('show-newest').addEventListener('click', () => chart.pick(null));
const about = element<HTMLDialogElement>('about');
element('about-open').addEventListener('click', () => about.showModal());
// Clicking the dimmed page around the dialog closes it too.
about.addEventListener('click', (event) => {
  if (event.target === about) about.close();
});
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
element('zoom-in').addEventListener('click', () => (showingNetwork ? networkView : viewer).zoomBy(1.4));
element('zoom-out').addEventListener('click', () => (showingNetwork ? networkView : viewer).zoomBy(1 / 1.4));
element('zoom-fit').addEventListener('click', () => (showingNetwork ? networkView : viewer).fit());
for (const [id, network] of [
  ['show-layout', false],
  ['show-network', true],
] as const) {
  element(id).addEventListener('click', () => {
    showingNetwork = network;
    element('show-layout').setAttribute('aria-pressed', String(!network));
    element('show-network').setAttribute('aria-pressed', String(network));
    element('viewport').hidden = network;
    element('network').hidden = !network;
    moving.parentElement!.hidden = network;
    networkView.show(network);
    if (!network) viewer.redraw();
  });
}
element('all-on').addEventListener('click', () => explorer.reset());
explorer.subscribe(showFlow);
moving.checked = !matchMedia('(prefers-reduced-motion: reduce)').matches;
moving.addEventListener('change', updateMotion);

const initial = parseRequest(location.search);
fillForm(initial);
const request = readForm();
if (request) void generate(request);
