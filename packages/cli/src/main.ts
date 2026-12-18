#!/usr/bin/env node
import { availableParallelism } from 'node:os';
import {
  ALIGNMENTS,
  type Align,
  type Balancer,
  balancerName,
  encodeBlueprint,
  type GenerateProgress,
  generateBalancer,
  MINIMIZE,
  type Minimize,
  NoBalancerError,
  renderLayout,
  TIERS,
  type Tier,
  toBlueprint,
} from '@factorio-balancer/core';
import { createNodeRunner } from '@factorio-balancer/core/node';
import { Command, InvalidArgumentError, Option } from 'commander';

interface CliOptions {
  throughputUnlimited?: true;
  evenOutputsOnly?: true;
  evenInputs?: true;
  tier: Tier;
  minimize: Minimize;
  align: Align;
  groups?: number;
  gap: number;
  width?: number;
  maxLength?: number;
  timeLimit: number;
  quick?: true;
  jobs: number;
  seed: number;
  format: 'blueprint' | 'text' | 'json';
  quiet?: true;
}

const wholeNumber = (text: string) => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new InvalidArgumentError('It must be a whole number of at least 1.');
  return value;
};
const positive = (text: string) => {
  const value = Number(text);
  if (!(value > 0) || !Number.isFinite(value)) throw new InvalidArgumentError('It must be a number above 0.');
  return value;
};

new Command('factorio-balancer')
  .description('Generates Factorio belt balancers. The result goes to standard output, progress to standard error.')
  .argument('<inputs>', 'number of input belts', wholeNumber)
  .argument('<outputs>', 'number of output belts', wholeNumber)
  .addOption(
    new Option('-u, --throughput-unlimited', 'keep full throughput even when some belts are blocked (makes larger balancers)').conflicts(
      'evenOutputsOnly',
    ),
  )
  .option('--even-outputs-only', 'only keep the outputs even: slower when some inputs are empty (makes smaller merging balancers)')
  .option('-e, --even-inputs', 'also take the same from every input when the outputs back up (makes larger balancers)')
  .addOption(new Option('-t, --tier <tier>', 'belt tier').choices(Object.keys(TIERS)).default('yellow'))
  .addOption(new Option('-m, --minimize <what>', 'what to make as small as possible').choices(MINIMIZE).default('area'))
  .addOption(
    new Option('-a, --align <where>', 'put the outputs in line with the inputs: left edges, or centred')
      .choices(ALIGNMENTS)
      .default('none'),
  )
  .option('-g, --groups <belts>', 'put the input and output belts in groups of this many, as on a main bus', wholeNumber)
  .option('--gap <tiles>', 'free tiles between two groups', wholeNumber, 2)
  .option('-w, --width <tiles>', 'widest layout to accept; a tight limit can make a size impossible', wholeNumber)
  .option('--max-length <tiles>', 'longest layout to accept', wholeNumber)
  .option('-l, --time-limit <seconds>', 'how long to look for a better layout', positive, 60)
  .option('--quick', 'return a larger layout after a few seconds')
  .option('-j, --jobs <count>', 'layouts to try in parallel', wholeNumber, Math.max(1, availableParallelism() - 1))
  .option('--seed <number>', 'random seed', wholeNumber, 1)
  .addOption(new Option('-f, --format <format>', 'output format').choices(['blueprint', 'text', 'json']).default('blueprint'))
  .option('-q, --quiet', 'no progress or preview')
  .action(run)
  .parseAsync()
  .catch((error: unknown) => {
    if (!(error instanceof NoBalancerError || error instanceof RangeError)) throw error;
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  });

async function run(inputs: number, outputs: number, options: CliOptions): Promise<void> {
  const runner = createNodeRunner(options.jobs);
  try {
    const balancer = await generateBalancer({
      inputs,
      outputs,
      runner,
      guarantee: options.throughputUnlimited ? 'throughput-unlimited' : options.evenOutputsOnly ? 'even-outputs' : 'balanced',
      evenInputs: options.evenInputs ?? false,
      tier: options.tier,
      minimize: options.minimize,
      align: options.align,
      groups: options.groups ? { size: options.groups, gap: options.gap } : null,
      ...(options.width && { width: options.width }),
      ...(options.maxLength && { maxLength: options.maxLength }),
      timeLimitMs: options.timeLimit * 1000,
      goal: options.quick ? 'quick' : 'smallest',
      seed: options.seed,
      ...(!options.quiet && { onProgress: createProgressPrinter() }),
    });
    if (!options.quiet) console.error(summarize(balancer, options.format !== 'text'));
    if (!options.quiet && balancer.guarantee === 'even-outputs') console.error(EVEN_OUTPUTS_WARNING);
    console.log(format(balancer, options.format));
  } finally {
    runner.dispose();
  }
}

const EVEN_OUTPUTS_WARNING =
  'Warning: this balancer only keeps the outputs even. When some inputs are empty, the others may not run at full speed.';

function createProgressPrinter(): (progress: GenerateProgress) => void {
  let last = '';
  return ({ best, minimumArea }) => {
    const found = best ? `Best so far: ${best.layout.width}×${best.layout.length}` : 'Making a first layout';
    const line = minimumArea > 1 ? `${found} (nothing below ${minimumArea} tiles for these splitters)` : found;
    if (line !== last) console.error(line);
    last = line;
  };
}

function summarize(balancer: Balancer, preview: boolean): string {
  const { width, length } = balancer.layout;
  const size = `${width}×${length} tiles, ${balancer.splitters} splitters, ${balancer.provenShortest ? 'shortest possible for this splitter network and width' : 'a better one may exist'}`;
  return `${balancerName(balancer)}: ${size}${preview ? `\n\n${renderLayout(balancer.layout)}\n` : ''}`;
}

function format(balancer: Balancer, kind: CliOptions['format']): string {
  if (kind === 'json') return JSON.stringify(balancer);
  if (kind === 'text') return renderLayout(balancer.layout);
  return encodeBlueprint(toBlueprint(balancer.layout, balancer.tier, balancerName(balancer)));
}
