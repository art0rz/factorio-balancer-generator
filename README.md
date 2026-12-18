# Factorio balancer generator

Generates belt balancers for Factorio 2.x as blueprint strings, for any number of inputs and outputs. It is a web page, a command-line tool and a TypeScript library.

Needs Node 22.18 or later and pnpm.

```bash
pnpm install && pnpm build
```

## Web page

```bash
pnpm dev
```

Then open http://localhost:5173. Everything runs in the browser, without a server. The address holds the settings, so a link to a size can be shared.

To see how a balancer behaves, set what each input supplies (0 to 100% of a full belt) and block outputs, or click their arrows to switch them: the belts then show how much they carry, and the ends show each share. The flow is the steady state of the splitter network, the same model the generator checks balancers with; it does not model belt lanes. Pointing at a belt lights up everywhere its items can go. "Network" shows the splitters and the belts between them without their places, with belts that loop back dashed. "Search progress", under the layout, opens a chart of how the best layout got better during the search.

`pnpm build` puts the finished page in `packages/web/dist`. Any static host can serve those files, also from a subfolder. Copying with the button needs https or localhost.

"Open in editor" shows the balancer in the [Factorio Blueprint Editor](https://fbe.teoxoy.com/), another website. The button is missing for green belts, very large balancers and phones, because the editor cannot handle those.

## Command line

```bash
node packages/cli/dist/main.js 4 4
```

The blueprint string goes to standard output, progress and a preview to standard error. A first layout is ready within seconds for most sizes; the rest of the time goes into making it better. Useful options:

| Option | Meaning |
| --- | --- |
| `-u`, `--throughput-unlimited` | Keep full throughput even when some belts are blocked. Makes larger balancers |
| `--even-outputs-only` | Only keep the outputs even: when some inputs are empty, the others may not run at full speed. Makes merging balancers much smaller |
| `-e`, `--even-inputs` | Also take the same from every input when the outputs back up. Makes larger balancers |
| `-t`, `--tier` | `yellow`, `red`, `blue` or `green` (Space Age) |
| `-m`, `--minimize` | `area` (default), `length`, `width` or `materials`: the least space, the shortest, the narrowest or the cheapest |
| `-a`, `--align` | `left` or `center`: outputs in line with the inputs. For the right edges, mirror the blueprint in the game |
| `-g`, `--groups` | Put the input and output belts in groups of this many, as on a main bus |
| `--gap` | Free tiles between two groups (default 2) |
| `--quick` | Return after a few seconds, with a larger layout |
| `-l`, `--time-limit` | Seconds to look for a better layout, 60 by default. Very large sizes can take longer |
| `-w`, `--width`, `--max-length` | Largest layout to accept. These can make a size impossible |
| `-f`, `--format` | `blueprint`, `text` or `json` |

## Library

```ts
import { encodeBlueprint, generateBalancer, toBlueprint } from '@factorio-balancer/core';
import { createNodeRunner } from '@factorio-balancer/core/node';

const runner = createNodeRunner();
try {
  const balancer = await generateBalancer({ inputs: 4, outputs: 3, runner });
  console.log(encodeBlueprint(toBlueprint(balancer.layout, balancer.tier, '4 to 3')));
} finally {
  runner.dispose();
}
```

In a browser, solve in web workers so the page stays responsive:

```ts
import { browserWorker, createWorkerRunner } from '@factorio-balancer/core';

// worker.js contains only: import '@factorio-balancer/core/web-worker';
const runner = createWorkerRunner(
  () => browserWorker(new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })),
  navigator.hardwareConcurrency,
);
```

With Vite, add `cadical-wasm` to `optimizeDeps.exclude` so its `.wasm` file is found.

`onProgress` receives the best balancer so far. It is complete and checked, so a page can show it right away.

## What the balancers guarantee

With every output open, all outputs get the same flow, and no input is held back until the outputs are full. They do not promise to draw evenly from the inputs, or to balance the two lanes of a belt.

Every layout is checked before it is returned: the splitter network is rebuilt from the placed entities and its flow is simulated. Blueprints load correctly in the Factorio Blueprint Editor, but have not been tried in the game yet.

## Development

```bash
pnpm test     # build, then run all tests
pnpm lint     # check formatting, imports and lint rules
pnpm format   # format everything and apply safe fixes
```

[Biome](https://biomejs.dev) does the linting and formatting, also for the AssemblyScript. Its settings are in `biome.jsonc`.

`packages/core/src/catalog.generated.ts` holds the splitter networks for every size up to 8→8. Rebuild it with `pnpm --filter @factorio-balancer/core catalog`, which takes about 10 minutes.

The slowest loops are written in AssemblyScript, in `packages/core/assembly`. After changing them, run `pnpm --filter @factorio-balancer/core assembly` to compile them into `src/assembly.generated.ts`. Do not put decorators such as `@inline` on plain functions there: that is not valid TypeScript, so Biome cannot read the file. The compiler inlines small functions by itself.

See [docs/design.md](docs/design.md) for the research and design.
