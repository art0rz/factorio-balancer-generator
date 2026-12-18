# Factorio balancer generator

Generates belt balancers for Factorio 2.x as blueprint strings, for any number of inputs and outputs. It is a web page, a command-line tool and a TypeScript library.

**Try it: https://art0rz.github.io/factorio-balancer-generator/**

To build and run it yourself, you need Node 22.18 or later and pnpm.

```bash
pnpm install && pnpm build
```

## What the balancers guarantee

You pick one of three guarantees. Each one includes the ones before it:

| Guarantee | Meaning |
| --- | --- |
| Even outputs only | With every output open, all outputs get the same flow. When some inputs are empty, the others may be held back. Makes merging balancers much smaller |
| Balanced (default) | Also, no input is held back until the outputs are full |
| Throughput-unlimited | Also, full throughput even when some belts are blocked. Makes larger balancers |

"Even inputs" can be added to any of them: the balancer then also draws the same from every input when the outputs back up.

Every layout is checked before it is returned: the splitter network is rebuilt from the placed entities alone, and its flow is simulated under many loads. These are numerical tests, not proofs. The two lanes of a belt are not balanced separately. Blueprints are checked in the Factorio Blueprint Editor, not in the game itself.

See [docs/design.md](docs/design.md) for how the generator works.

## Web page

The page is online at https://art0rz.github.io/factorio-balancer-generator/. To run it locally:

```bash
pnpm dev
```

Then open http://localhost:5173. Everything runs in the browser, without a server. The address holds the settings, so a link to a size can be shared.

A first layout appears within seconds; the rest of the time goes into making it smaller. Besides the layout and its blueprint string, the page can show:

- **Flow:** set what each input supplies (0 to 100% of a full belt) and block outputs, with the controls or by clicking the arrows. The belts then show how much they carry, and the ends show each share. This is the steady state of the splitter network, the same model the checks use.
- **Where items go:** pointing at a belt lights up everywhere its items can reach.
- **Network:** the splitters and the belts between them, without their places. Belts that loop back are dashed.
- **Search progress:** a chart of how the best layout got better during the search, under the layout.

"Open in editor" shows the balancer in the [Factorio Blueprint Editor](https://fbe.teoxoy.com/), another website. The button is missing for green belts, very large balancers and phones, because the editor cannot handle those.

`pnpm build` puts the finished page in `packages/web/dist`. Any static host can serve those files, also from a subfolder. Copying with the button needs https or localhost.

## Command line

```bash
node packages/cli/dist/main.js 4 4
```

The blueprint string goes to standard output, progress and a preview to standard error. Useful options:

| Option | Meaning |
| --- | --- |
| `-u`, `--throughput-unlimited` | Keep full throughput even when some belts are blocked |
| `--even-outputs-only` | Only keep the outputs even |
| `-e`, `--even-inputs` | Also take the same from every input when the outputs back up |
| `-t`, `--tier` | `yellow`, `red`, `blue` or `green` (Space Age) |
| `-m`, `--minimize` | `area` (default), `length`, `width` or `materials`: the least space, the shortest, the narrowest or the cheapest |
| `-a`, `--align` | `left` or `center`: outputs in line with the inputs. For the right edges, mirror the blueprint in the game |
| `-g`, `--groups` | Put the input and output belts in groups of this many, as on a main bus |
| `--gap` | Free tiles between two groups (default 2) |
| `-w`, `--width`, `--max-length` | Largest layout to accept. These can make a size impossible |
| `-l`, `--time-limit` | Seconds to look for a better layout, 60 by default. Very large sizes can take longer |
| `--quick` | Return after a few seconds, with a larger layout |
| `-j`, `--jobs` | Layouts to try in parallel; by default one fewer than the processor's threads |
| `--seed` | Random seed, for repeatable runs |
| `-f`, `--format` | `blueprint`, `text` or `json` |
| `-q`, `--quiet` | No progress or preview |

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

`generateBalancer` takes the same choices as the command line (`guarantee`, `evenInputs`, `tier`, `minimize`, `align`, `groups`, `width`, `maxLength`, `timeLimitMs`, `seed`), plus an `AbortSignal` and an `onProgress` callback. `onProgress` receives the best balancer so far. It is complete and checked, so a page can show it right away.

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

## Development

```bash
pnpm test        # build, then run all tests
pnpm typecheck   # build, then check the types of every package
pnpm lint        # check formatting, imports and lint rules
pnpm format      # format everything and apply safe fixes
```

[Biome](https://biomejs.dev) does the linting and formatting, also for the AssemblyScript. Its settings are in `biome.jsonc`.

`packages/core/src/catalog.generated.ts` holds the splitter networks for every size up to 8→8. Rebuild it with `pnpm --filter @factorio-balancer/core catalog`, which takes about 10 minutes.

The slowest loops are written in AssemblyScript, in `packages/core/assembly`. After changing them, run `pnpm --filter @factorio-balancer/core assembly` to compile them into `src/assembly.generated.ts`. Do not put decorators such as `@inline` on plain functions there: that is not valid TypeScript, so Biome cannot read the file. The compiler inlines small functions by itself.

## License

MIT. See [LICENSE](LICENSE).
