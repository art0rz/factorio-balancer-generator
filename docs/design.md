# Factorio balancer generator: design

The generator makes a belt balancer for any number of inputs and outputs. It works in two separate steps:

1. **Network:** decide which splitter feeds which, without positions.
2. **Layout:** place the splitters, belts and undergrounds on a grid.

Every result is checked by code that trusts neither step: it rebuilds the network from the placed entities alone and tests it.

```
request (inputs, outputs, guarantee, belt tier, options)
  -> network: synthesis in every worker, the best one wins -> flow check
  -> layout: router (always works) and SAT solver (small networks, smaller results)
  -> tidy -> trace the entities back to a network -> flow check
  -> blueprint string / text preview / JSON
```

## What a balancer must do

Definitions follow Couëtoux, Gastaldi and Naves [1]. Flow is measured in full belts, so a belt carries between 0 and 1.

| Guarantee | Meaning |
| --- | --- |
| Even outputs only | With all outputs open, every output gets the same flow. Inputs may be held back when some are empty |
| Balanced | Also, no input is held back until the outputs are full |
| Throughput-unlimited | Also, total flow is always as high as the open inputs and outputs allow, whichever belts are blocked |

Each guarantee includes the ones above it. Options on top of a guarantee:

- **Even inputs:** also draw the same from every input when the outputs back up. A splitter takes from its inputs the way it gives to its outputs, so this is the same as being balanced with every belt turned around.
- **Belt groups:** the input and output belts come in groups with free tiles between them, as on a main bus.
- **Alignment:** the outputs line up with the inputs, by their left edges or centred.

A belt is treated as one stream: its two lanes are not balanced separately.

## Flow model and checks

The steady state of a network is found by simulation [1]. Every belt has an offer (what its producer could send) and an acceptance (what its consumer could take). A splitter splits what comes in evenly between its outputs, or sends more to one side when the other cannot take its half, and takes from its inputs the same way. Starting from empty belts, offers only rise and acceptances only fall, so the simulation settles.

A network is tested under many loads:

- every on/off combination of the input belts, and of the output belts for throughput-unlimited, when there are at most 65,536 combinations;
- random partial loads, for all sizes.

These are numerical tests, not proofs. A check can stop early by watching the flow at the outputs, which only rises: once the outputs reach their share, the answer is known. "Even outputs only" has to let each load settle completely, because equality is only known at the end.

The checks exist twice: in plain TypeScript, which judges every final layout, and in WebAssembly, which tests 8 loads at once for the many candidates during a search. Tests compare the two.

## Network synthesis

Networks are built from known constructions and then shrunk:

1. **Construct.** Round the belts up to a power of two and build a Beneš or butterfly network, with spare outputs looped back to the inputs. Merging (more inputs than outputs) and spreading use different shapes. For even inputs, either merge with a balancer run backwards and then balance, or even out the inputs first and then spread them.
2. **Check** the candidate under the loads above.
3. **Shrink.** Remove a splitter or a belt at random, and keep the change only if the network still passes. When a check finds a load that breaks the network, that load is remembered and tried first on every later step, which rules out most bad changes quickly.

Only networks whose loads can all be tested are shrunk; larger ones keep the construction as it is. If no construction passes, the fallback is the universal network from the paper, which is proven to work [1].

Every run starts with this search, in every worker at once, each from its own seed, for about a second and a half. The network with the fewest splitters wins, and the router and the solver both lay out that one. For networks of up to 40 splitters, the search also finds which belts inside are interchangeable: random rewirings among them must keep the network working. Fewer groups of interchangeable belts make the solver much faster, so among networks of the same size that decides.

## Layout

There are two ways to lay out a network. Both run at the same time in worker threads, and the better layout wins.

### Router

The router always finds a layout, for any network size.

- **Placement.** Splitters stand in rows, all facing south. A belt that passes a row gets its own column there, also when it loops back up.
- **Channels.** Between two rows, each belt that changes column gets one horizontal run. Runs that do not overlap share a line of tiles, and vertical belts cross those lines through undergrounds. Where a vertical belt has no room to surface, an empty line is added; belts that have to trade places are untangled over a free column. One column more than the rows need is always enough, so routing cannot get stuck.
- **Improvement.** Simulated annealing moves splitters and belts around at random. It keeps changes that make the layout smaller, and sometimes ones that make it slightly worse, less often as time goes on. The cost is the number of lines plus a small charge per tile of horizontal run.

Measuring a changed placement only reconnects the rows from the first change on, and stops as soon as a row starts from the same situation as before. This measurer is written in WebAssembly; the TypeScript router makes the final layout, and tests compare the two.

### SAT solver

For networks of up to 12 splitters, the layout is also solved exactly with CaDiCaL compiled to WebAssembly.

- **Encoding.** For a fixed width and length, every tile gets variables for what it holds (belt, underground entrance or exit, half a splitter), its direction, and which network connection it carries. Clauses enforce continuity, underground length and crossing, no unwanted side-loading, every splitter placed exactly once, and options such as groups, alignment or a cost limit.
- **Search.** Many widths and lengths are tried at once, each in its own worker, with a time limit that doubles on every retry of the same shape. Only shapes that could beat the best layout so far are tried. An "unsatisfiable" answer proves that no layout of that length fits at that width or any narrower one, which lets the search say when a layout is the shortest possible.

### What "better" means

The user chooses what to minimise: area, length, width, or the cost of the parts. Each goal compares layouts by its main measure first and breaks ties with the others. The router and the solver adjust how wide they search to the goal.

### Time

A first layout comes from the router within seconds and is reported at once. The rest of the time limit goes to improving it: the router keeps annealing with different seeds, and, when the network is small enough, the solver looks for something smaller. Every improvement is reported as it is found.

## Final check and tidying

Before a layout is returned:

1. Belts that carry nothing are removed, undergrounds that cross nothing become plain belts, and empty columns at the sides are trimmed.
2. The network is traced from the entities alone, by following every belt from each input through splitters and undergrounds to an output.
3. The traced network must have the right number of inputs, outputs and splitters, respect the groups and alignment, and pass the flow checks for its guarantee.

A layout that fails is rejected and never shown.

## Output

- **Blueprint string:** `0` followed by the base64 of the zlib-compressed blueprint JSON [2]. Undergrounds reach 4, 6, 8 and 10 tiles for yellow, red, blue and green belts [3][4].
- **Text preview** and **JSON** for the command line.
- **Web page:** draws the layout, and can switch inputs and outputs to show the steady-state flow on every belt, with the same flow model as the checks.

## Where the code is

- `packages/core`: the library, which runs in Node and browsers.
  - Networks and flow: `network`, `flow`, `checker`.
  - Synthesis: `synthesize`, `plan`.
  - Router: `layout/placement`, `layout/channels`, `layout/route`, `layout/measurer`.
  - Solver: `layout/encode`, `layout/solver`, `search`.
  - Checking: `layout/trace`, `layout/tidy`, `layout/job`.
  - Putting it together: `generate`, `runner`, `blueprint`.
  - The WebAssembly source is in `packages/core/assembly`.
- `packages/cli`: a command-line wrapper that uses worker threads.
- `packages/web`: a static page that runs the generator in web workers.

## References

1. Couëtoux, Gastaldi and Naves, *The steady-states of splitter networks*: https://arxiv.org/abs/2404.05472
2. https://wiki.factorio.com/Blueprint_string_format
3. https://wiki.factorio.com/Belt_transport_system
4. https://wiki.factorio.com/Turbo_underground_belt
