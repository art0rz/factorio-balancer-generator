# Factorio balancer generator: research and proposed design

Status, 2026-12-17: the core library and CLI are built and make a balancer for any number of inputs and outputs. See [Current results](#current-results).

## Summary

Generate a balancer in two separate steps: first the splitter network (which splitter feeds which), then the layout (where everything goes on the grid). Check the result of each step with independent code.

- **Network:** construct it from Beneš networks, then shrink it. This is fast and needs no solver.
- **First layout:** a router places the splitters in rows and connects them. It always has an answer, so every size works, but the result is larger than it has to be.
- **Smaller layout:** for networks up to 17 splitters, also solve it as a SAT problem with CaDiCaL compiled to WebAssembly. That is fast up to about 12 splitters; networks of 18 to 20 were not solved in 20 minutes.

## What we are generating

Definitions follow Couëtoux, Gastaldi and Naves, *The steady-states of splitter networks* [1].

| Level | Guarantee |
| --- | --- |
| Even outputs only | With all outputs open, every output gets the same flow. With some inputs empty, the others may be held back |
| Balancer | Also, no input is held back until the outputs are full |
| Throughput-unlimited (TU) | Also, total flow is always min(available input, accepted output), even with some belts blocked |
| Universal | Also, flow stays as even as possible on both sides when belts are blocked or partly full |

Proposed default: plain balancer, with throughput-unlimited as an option. The first draft proposed TU as the default; the spike showed that its layouts cannot be solved live at 5→5 and 8→8. Every result must state which guarantee it meets. For 8→8 the networks tested had 12 splitters (plain), 20 (TU) and 128 (universal).

Version 1 balances belts, not the two lanes of each belt.

## Prior art

| Project | Approach | Relevance |
| --- | --- | --- |
| Factorio-SAT [2] | Python; fixed network, SAT for layout | Closest to our plan. Its README lists 8→7, 7→5, 5→7, 8→5, 7→8 and 5→8 as unsolved |
| Venturini [3] | OR-Tools CP-SAT | Separating the network from the layout helped at 8→8. Reported about 20 s for 4→4 and 23 min or more for 8→8 |
| VeriFactory [4] | Rust and Z3; verifies only | Reports checking a 64→64 balancer in under a second |

Factorio-SAT and VeriFactory are GPL-3.0. Unless this project is also GPL, do not port their code or copy their network files. For this research, only Factorio-SAT's README, issue list, a few network files and the start of `calculate_optimal.py` were read, not its SAT encoding.

## What the prototype showed

A throwaway TypeScript flow simulator was run on all sizes up to 8→8. Belts start empty; splitter offers only rise and acceptances only fall until they settle. It met the paper's steady-state rules in all 2,520 random checks.

1. **Rounding up to a power of two and looping spare outputs back is not safe in general.** With Beneš networks it gave TU balancers for most sizes, but no wiring tried worked for 4→3, 6→5, 7→5, 7→6, 8→3, 8→5, 8→6 or 8→7.
2. **Going up one more power of two worked for all eight.** It took 20 splitters for 4→3 and 54 to 56 for the others. That is probably far from minimal.
3. **A trimmed universal network also worked for all eight**, at 47 splitters for 4→3 and 123 to 127 for the others. The paper proves this construction, so it is the guaranteed fallback.
4. **Networks need shrinking.** The prototype used 5 splitters for 1→4, where 3 are enough.

These are numerical tests, not proofs. Findings 1 and 2 searched a limited number of random wirings. Finding 1 used every on/off belt combination plus random partial loads; findings 2 and 3 used random loads only.

## Layout spike results

Measured with `cadical-wasm` 0.1.2 on Node 26 on an AMD Ryzen AI 7 350 laptop. Each run used one thread, with up to 14 runs at once, so a single run alone may be faster. The balancer is as wide as its belts, with yellow undergrounds (gap 4).

| Network | Splitters | Shortest layout | Solve time |
| --- | --- | --- | --- |
| 2→2 | 1 | 1 | 3 ms |
| 4→4 plain | 4 | 7 (proven) | 0.03 s |
| 4→4 TU | 6 | 8 (proven) | 0.1 s |
| 5→5 plain | 11 | 17 (proven) | 105 s; 11 s at length 20 |
| 8→8 plain | 12 | 10 (proven) | 49 to 70 s; about 20 s at length 12 |
| 5→5 TU | 18 | not found; no layout of exactly 18 rows | gave up after 20 min at lengths 22, 26 and 30 |
| 8→8 TU | 20 | not found | gave up after 20 min at lengths 18 to 24 |

"Proven" means no shorter layout exists for that particular network and width under this encoding. A different network for the same size could still be shorter.

- All layouts found passed an independent checker that rebuilds the network from the placed entities and simulates it. The checker also rejected all 268 deliberately corrupted layouts.
- Luck matters: seven seeds of the same 8→8 problem took from 2.6 to 255 seconds. Racing several seeds in parallel is worthwhile.
- A compact (binary) colour encoding halved the clause count, but solve times were mixed.
- Longer undergrounds made proofs slower: 5→5 at length 14 took 395 s with gap 8, against 46 s with gap 4.
- Settings tuned for finding solutions did not solve the TU cases.
- Treating equivalent belts as interchangeable was part of the encoding from the start; its effect was not measured separately.

Not tested: sizes with different input and output counts, running in a browser, and importing the blueprints into Factorio.

## Current results

Measured on the laptop used for the spike, with yellow belts.

**Every size works.** With one thread and a limit of 3 seconds per size, the router made all 510 balancers up to 16→16 (255 sizes, both guarantees), and 10 larger ones up to 64→48. All passed a second check with other random loads, by an older and separate version of the flow check.

Sizes of some layouts, as width×length. Results vary with the seed: four runs of 9→9 gave 600 to 656 tiles.

| Balancer | Splitters | One thread, 5 s | Default: 15 threads, 60 s |
| --- | --- | --- | --- |
| 4→4 | 4 | 8×3 | 8×3 |
| 8→8 | 12 | 9×15 | 8×11 |
| 7→5 | 21 | 12×32 | 11×27 |
| 9→9 | 27 | 18×46 | 20×31 |
| 16→16 | 32 | 17×46 | 19×32 |
| 16→9 | 81, then 63 | 26×115 | 19×83 |
| 8→8 throughput-unlimited | 20 | 9×28 | 9×27 |

**Weak spot: large sizes with more inputs than outputs**, such as 16→9. Their networks first merge and then balance, which takes many splitters.

In a browser, 12→7 and throughput-unlimited 9→9 took about 5 s with 4 web workers, and the page was never blocked for more than 0.07 s. An extreme size, throughput-unlimited 64→48 with 15 workers, has its first layout after about 15 s. It ends up with over 100,000 entities and a blueprint string of 0.9 million characters, and blocks the page for up to 0.9 s at a time.

Lessons that shaped the code:

- **Only shrink networks that can be tested completely.** Above 16 belts in total there are too many on/off combinations to try for the throughput guarantee. Shrunk networks of that size passed thousands of random loads and still had faults, in 9 of 255 sizes. Those sizes now use the unshrunk construction. Nothing failed in 15,000 random load sets for each of 92 such networks.
- **Judge a network by its outputs.** Close to a critical load, belts inside a network keep adjusting for a very long time. The flow at the outputs only rises, so a test can stop once the outputs reach their target.
- **Remember faults.** When shrinking goes too far, the full check finds a load that breaks the network. Testing that load first on every later step avoids repeating slow checks, and sends the search another way. Together with the faster code below, this brought 16→9 from 24×331 to 19×83.
- **Only redo what changed.** A random change touches a few rows, so the router reconnects from the first changed row, and stops once a row starts from the same situation as before. That is 2 to 5 times faster.
- **WebAssembly for the two slowest loops.** Measuring a placement and testing a network are written in AssemblyScript, and run 2 to 4 and 3 to 6 times faster than the same code in TypeScript. The flow check gains from testing 8 loads at once. With the same time limit, layouts became 3% (16→16) to 31% (12→9) smaller, on average over 24 seeds. C was only 10 to 45% faster than AssemblyScript in an experiment, and 32-bit numbers would double the speed of the flow check but are less precise.
- **No GPU.** It would suit only the flow check, because the router and the solver work in dependent steps. It has no 64-bit numbers in browsers either.
- **Networks with fewer belt colours are much faster to solve**, even with the same number of splitters. The catalog prefers them.
- **Extra width helps the solver.** It first used one width: the number of belts, rounded up to even. Many networks fit in less space with 2 to 4 more columns, and odd widths work as well. Now it tries all of them, with every third try on the two narrowest. On 14 sizes of 4 to 8 belts, that made layouts about 8% smaller in the same 20 seconds. Trying the narrow ones last looked just as good on average, but made sizes such as 5→4 and 8→2 worse.
- **Judge search settings by averages over seeds.** A lucky layout can be half the usual size. Blue 4→5 once took 84 tiles, against 143 on average over six other seeds.
- **Without a first layout, aim past the smallest sizes.** A length limit can stop the router from making one. The solver then only tried a few of the smallest sizes, and with 4 threads it found nothing in 12 runs. Spreading the tries over lengths found 7, and made no clear difference with 12 threads.
- **Compare search settings side by side, on an idle computer.** Runs of the same rule, one after the other, once gave 0 and 5 of 6, because other work took the processor.
- **Each goal needs its own search.** Besides the area, the length, the width or the cost of the parts can be minimized.
  - Length: the solver may go 12 columns wider than the belts. 3→5 then takes 7 to 9 rows, against 11 with 8 extra columns.
  - Width: most tries go to the narrowest width that is still possible. 8→8 and 4→7 then get no wider than their belts within 20 seconds. 5→5 only did in 1 of 3 runs of a minute.
  - Materials: the solver gets a cost limit as an extra rule, 3% below the best so far. That finds cheaper layouts for small sizes, such as 2→6 (85 against 94 without), and makes no difference for larger ones.
- **Even outputs only is a weaker guarantee**, as in many book designs. The outputs must stay equal for every supply, and full with every input full, but the total may drop when some inputs are empty. Equality is only known once the flow settles, so this check runs each load to the end instead of stopping when the outputs reach their share. It mostly helps merging: 21 of the 56 sizes up to 8→8 got smaller, all with more inputs than outputs, often by 40% (5→3: 6 splitters against 11, 6→4: 6 against 12). The CLI and the web page warn about the lower speed.
- **Belts can come in groups**, such as 4 belts and then 2 free tiles, to match a main bus. Both ends get the same groups. The solver allows only these columns for the belts that enter and leave; the router places the ends at them and moves them only as a whole. The free tiles are only free where the belts enter and leave: inside, the layout may use them. It costs little, because most layouts are wider than their belts anyway: with groups of 4 and 2 free tiles, 8→8 took 90 tiles against 130 side by side, and 12→12 558 against 646 (15 seconds, one seed, so partly luck).
- **Even inputs are balance backwards.** A splitter takes from its inputs the way it gives to its outputs, so a network draws evenly from every input exactly when, with every belt turned around, it is balanced. The checks run the network backwards, and a fault found that way is marked `reversed`. Two constructions give it: merging with a balancer run backwards, then balancing (`series`), or evening out the inputs first and then spreading them (`even-first`, smaller when there are more outputs). The fallback is the same with universal networks. In a first count, 21 of the 56 balanced networks and 28 of the 56 throughput-unlimited ones in the catalog already drew evenly.
- **Outputs can be in line with the inputs**, by their left edges or centred. The solver gets it as an extra rule. The router starts with both rows lined up and only moves them together. This makes layouts 0 to 10% larger in most cases (8→8: 126 tiles either way, 7→5: 319 against 330, 4→4: 24 against 28). Right edges need no option of their own: mirror the blueprint in the game.
- **Sideways belts cost more than they seem.** Raising their price in the router from 0.05 to 0.15 lines per tile made layouts 3% smaller and 3% cheaper, on average over 168 runs.
- **The solver stops at 12 splitters.** For networks of 13 to 17, it found something in 2 of 68 tries of 100 seconds, and the router alone made slightly smaller layouts.
- **Redundant clauses matter.** Rules for unused splitter sides are only added when a network has some; always adding them halved the number of seeds that solved 5→5 within a minute.

**Compared with a popular blueprint book.** "The Complete Belt Series" (Factorio Prints, 2017) has every size up to 8→8 for each tier. Each design was traced to its network and tested like ours. Areas are without the plain belts at both ends, and ours had 20 seconds on 12 threads.

| | Yellow | Blue |
| --- | --- | --- |
| Book designs that pass our "balanced" check | 36 of 64 | 38 of 64 |
| Of those: ours smaller / same / larger | 14 / 13 / 9 | 17 / 14 / 7 |
| Typical area, ours compared with the book | 5% less | 9% less |

Where the book is larger, it usually has more splitters. Where ours is larger, such as 5→5 and 7→7, the networks have about the same number of splitters and the book packs them tighter. The other designs in the book have uneven outputs, or lose speed when some inputs are empty. Ours are usually larger there, because they must pass the check.

Known limitations:

- "Balanced" covers the outputs only. Some networks, such as 3→4, are smaller than published ones because they may draw unevenly from their inputs.
- The guarantee checks are numerical tests, not proofs. Every on/off combination is tested up to 16 inputs (balanced) or 16 belts in total (throughput-unlimited); larger sizes rely on random loads.

## Architecture

```
spec (n, m, guarantee, belt tier, size limits)
  -> network synthesis -> network check
  -> first layout (router), smaller layout (router and SAT)
                       -> layout check (re-extract the network from the tiles)
  -> blueprint string / ASCII preview / JSON
```

Workspace packages:

- `packages/core`: the library. No Node-only APIs, no file access.
- `packages/cli`: a thin wrapper for arguments, output and worker threads.
- `packages/web`: one static page, without a framework. Layouts are made in web workers.

Core modules, in `packages/core/src`:

- **`network`**, **`flow`**: network constructions, and the steady-state simulator with the checks for each guarantee. This plain code judges every final layout.
- **`checker`**: the same checks in WebAssembly, for the many candidates during a search.
- **`synthesize`**, **`plan`**, **`catalog.generated`**: search for small networks, find interchangeable belts, and the stored results up to 8→8.
- **`layout/placement`**, **`layout/channels`**, **`layout/route`**: the router. **`layout/measurer`** measures placements in WebAssembly; `channels` makes the final layout.
- **`assembly`**, **`assembly.generated`**: load the WebAssembly, which is stored in the code as text, so that there are no extra files to serve. The source is in `packages/core/assembly`. Both parts have a TypeScript twin, and tests compare the two.
- **`layout/encode`**, **`layout/solver`**, **`search`**: the SAT encoding, the solver interface, and which widths and lengths to try when.
- **`layout/tidy`**: replaces undergrounds that cross nothing with belts, and removes empty columns at the sides.
- **`layout/trace`**, **`layout/job`**: the independent check, and the jobs that workers run.
- **`minimize`**: what makes one layout better than another.
- **`generate`**, **`runner`**: divides the time between router and solver, and the worker pool.
- **`blueprint`**, **`render`**: output.

Web modules, in `packages/web/src`:

- **`main`**: the form, and the life of a search.
- **`request`**: the settings, read from and written to the address.
- **`feed`**, **`blueprint-worker`**: encode blueprints in a worker, and skip layouts that are already out of date.
- **`editor`**: the link to the Factorio Blueprint Editor.
- **`viewer`**, **`drawing`**: scrolling and zooming, and drawing only the visible part of the layout, with flow, highlights, moving belts and numbered rows and columns.
- **`analysis`**, **`explorer`**: the network of the shown layout (`traceLayout` says which belt every tile carries), the flow for the inputs and outputs the reader switched, and what to light up for what they point at.
- **`arrange`**, **`network-view`**: the network as layers from inputs to outputs, ordered to cross fewer belts.
- **`progress-chart`**: how the best layout got better over the search, and the area the solver ruled out.

Interface rules that the web page depends on:

- `generate()` is async, accepts an `AbortSignal` and reports progress.
- CaDiCaL's `solve()` blocks its thread, so it always runs in a worker (worker threads in Node, Web Workers in the browser).
- Results are plain JSON, so they can be cached and sent between workers.
- A result says whether its size is proven minimal or only the best found before the time limit.

### Router

Splitters stand in rows, all facing south. A belt that passes a row gets its own column there, also when it runs back up as a loop. Between two rows, each belt that changes column gets one horizontal run, and runs that do not overlap share a line of tiles. Vertical belts cross those lines through undergrounds.

This cannot get stuck, for two reasons:

- Where a vertical belt has no room to surface, an empty line is added. Two are always enough.
- Belts that have to trade places are untangled over a free column. One more column than the rows need is always enough.

Simulated annealing then makes the layout smaller: it moves splitters and belts around at random, and the router redoes the connections. Workers do this with different seeds, in rounds that get longer.

If no known construction passes the checks, synthesis falls back to the universal network, which the paper proves correct [1]. That has not been needed so far.

### Solver

Fix a grid size, encode it, solve it. Try several widths and lengths at once in separate workers. An "unsatisfiable" answer proves that this network does not fit that size under the encoding's assumptions. Only sizes with fewer tiles than the router's layout are tried.

Each tile has variables for direction, belt/underground/splitter type and which network connection it carries. Rules cover continuity, underground length and crossing, unwanted side-loading, and each network splitter being placed exactly once.

### Solver choice

| Option | Verdict |
| --- | --- |
| `cadical-wasm` 0.1.2 (MIT, about 1 MB) | First choice: modern solver, incremental, can be interrupted, Node and browser. Young package, so keep it behind the interface |
| `cpsat-js` 1.6.0 (Apache-2.0, about 13 MB) | Second choice. Its multithreaded browser build needs cross-origin isolation headers |
| `z3-solver` (MIT, about 41 MB) | Too large, and needs the same headers |
| `logic-solver` (MIT) | Based on the older MiniSat; last published in 2016 |

### Blueprint details

- Format: `0` + base64(zlib(JSON)) [5]. `fflate` handles the compression in both environments.
- Underground distance is 4, 6 and 8 for the base-game tiers [6], and 10 for turbo [7].
- The wiki does not say how 2.x stores directions and splitter positions [5]. The Factorio Blueprint Editor [8], which reads 2.x blueprints, does confirm our choices: a yellow, a red and a blue balancer came back from it with every entity unchanged.
- That editor has no Space Age entities, so it cannot show green belts. The Factorio Blueprint Visualizer [9] can, but without directions.
- Neither tool moves items, so a test in the game is still needed.

### Tooling

TypeScript, pnpm workspaces, Vitest, tsdown, Vite, AssemblyScript, Biome, `fflate` and `commander`.

## Next steps

1. Confirm a few blueprints in Factorio.
2. Smaller networks for large sizes with more inputs than outputs.
3. Host the web page.
4. Optionally, a guarantee that also draws evenly from the inputs.

## Sources

1. https://arxiv.org/abs/2404.05472
2. https://github.com/R-O-C-K-E-T/Factorio-SAT
3. https://gwern.net/doc/www/gianlucaventurini.com/2d487379c670fff6c166f4aca4dac8544022a2fc.html
4. https://github.com/alegnani/verifactory
5. https://wiki.factorio.com/Blueprint_string_format
6. https://wiki.factorio.com/Belt_transport_system
7. https://wiki.factorio.com/Turbo_underground_belt
8. https://fbe.teoxoy.com
9. https://github.com/piebro/factorio-blueprint-visualizer
